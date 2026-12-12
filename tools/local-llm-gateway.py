#!/usr/bin/python3
"""Rewise's local report model: a narrow, authenticated door to an OpenAI-compatible server on your own machine.

The Rewise Worker POSTs OpenAI-style chat completions to LOCAL_LLM_URL + /chat/completions
(src/server/llm/select.ts) with `Authorization: Bearer <LOCAL_LLM_TOKEN>`. Put this script
between that and the model server, and a Cloudflare Tunnel in front of it:

    Worker -> https://<your hostname>/v1/chat/completions -> cloudflared -> 127.0.0.1:8792 (this)
           -> 127.0.0.1:8000 (the model server, e.g. MTPLX serving Qwen 4 35B-A3B)

The secret is the first line of $REWISE_LLM_HOME/secret (default ~/rewise-llm/secret); set the
same value with `npx wrangler secret put LOCAL_LLM_TOKEN`, and the tunnel's URL ending in /v1
with `npx wrangler secret put LOCAL_LLM_URL`.

What it allows: POST /v1/chat/completions with messages, max_tokens, reasoning_effort,
response_format (JSON only; the model server must enforce it, as MTPLX does token by token),
temperature (0 to 2) and seed (an integer), which Rewise sends on structured calls so the same
session is marked the same way twice, stream and stream_options only. The model is always REWISE_LLM_MODEL, whatever the request
names. GET /health answers without the secret and says nothing but ok.

Load: at most REWISE_LLM_MAX_CONCURRENT calls reach the model at once; a call that cannot
get a slot within REWISE_LLM_QUEUE_WAIT_S gets 503, and the Worker sends it to Workers AI
instead. A busy or switched-off machine slows nothing down; it only spends Neurons.

Standard library only, for macOS's /usr/bin/python3 (3.9).
"""
import hmac
import http.client
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOME = os.path.expanduser("~")
BASE = os.environ.get("REWISE_LLM_HOME", os.path.join(HOME, "rewise-llm"))
PORT = int(os.environ.get("REWISE_LLM_PORT", "8792"))
UPSTREAM_HOST = "127.0.0.1"
UPSTREAM_PORT = int(os.environ.get("REWISE_LLM_UPSTREAM_PORT", "8000"))
MODEL = os.environ.get("REWISE_LLM_MODEL", "youssofal-qwen4-35b-a3b-mtplx-optimized-speed")
MAX_CONCURRENT = int(os.environ.get("REWISE_LLM_MAX_CONCURRENT", "6"))
QUEUE_WAIT_S = float(os.environ.get("REWISE_LLM_QUEUE_WAIT_S", "20"))
UPSTREAM_TIMEOUT_S = float(os.environ.get("REWISE_LLM_UPSTREAM_TIMEOUT_S", "300"))
# A photo of notes is at most 4 MB (base64 about 5.4 MB); a 12,000-word transcript is far smaller.
MAX_BODY_BYTES = 8 * 1024 * 1024
MAX_TOKENS_CAP = 16_000
ALLOWED_KEYS = ("messages", "max_tokens", "reasoning_effort", "response_format", "temperature", "seed", "stream", "stream_options")
EFFORTS = ("low", "medium", "high")

SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT)


def log(msg):
    sys.stderr.write("%s %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg))
    sys.stderr.flush()


def read_secret():
    with open(os.path.join(BASE, "secret"), "rb") as f:
        return f.read().strip()


SECRET = read_secret()


def clean_body(raw):
    """The request body the model sees, or None when it is not one Rewise would send."""
    try:
        body = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(body, dict) or not isinstance(body.get("messages"), list) or not body["messages"]:
        return None
    out = {k: body[k] for k in ALLOWED_KEYS if k in body}
    out["model"] = MODEL
    tokens = out.get("max_tokens")
    out["max_tokens"] = min(tokens, MAX_TOKENS_CAP) if isinstance(tokens, int) and tokens > 0 else 4000
    if out.get("reasoning_effort") not in EFFORTS:
        out["reasoning_effort"] = "low"
    temp = out.get("temperature")
    if temp is not None and not (isinstance(temp, (int, float)) and not isinstance(temp, bool) and 0 <= temp <= 2):
        out.pop("temperature")
    seed = out.get("seed")
    if seed is not None and not (isinstance(seed, int) and not isinstance(seed, bool) and 0 <= seed < 2**31):
        out.pop("seed")
    rf = out.get("response_format")
    if rf is not None and not (isinstance(rf, dict) and rf.get("type") in ("json_schema", "json_object")):
        return None
    if out.get("stream") is not True:
        out.pop("stream", None)
        out.pop("stream_options", None)
    return out


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "rewise-llm"
    sys_version = ""

    def log_message(self, fmt, *args):
        pass

    def send_json(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            return self.send_json(200, {"ok": True})
        self.send_json(404, {"error": "not found"})

    def do_POST(self):
        given = self.headers.get("authorization", "").encode("utf-8")
        if not hmac.compare_digest(given, b"Bearer " + SECRET):
            return self.send_json(401, {"error": "unauthorized"})
        if self.path != "/v1/chat/completions":
            return self.send_json(404, {"error": "not found"})
        try:
            length = int(self.headers.get("content-length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY_BYTES:
            return self.send_json(413, {"error": "body too large or empty"})
        body = clean_body(self.rfile.read(length))
        if body is None:
            return self.send_json(400, {"error": "not a chat completion"})
        if not SLOTS.acquire(timeout=QUEUE_WAIT_S):
            log("busy: %d calls running, sent one back" % MAX_CONCURRENT)
            return self.send_json(503, {"error": "busy"})
        started = time.time()
        try:
            self.forward(body)
        finally:
            SLOTS.release()
            log("%s effort=%s max_tokens=%d %.1fs" % ("stream" if body.get("stream") else "complete", body["reasoning_effort"], body["max_tokens"], time.time() - started))

    def forward(self, body):
        data = json.dumps(body).encode("utf-8")
        conn = http.client.HTTPConnection(UPSTREAM_HOST, UPSTREAM_PORT, timeout=UPSTREAM_TIMEOUT_S)
        try:
            conn.request("POST", "/v1/chat/completions", body=data, headers={"content-type": "application/json"})
            up = conn.getresponse()
        except OSError as error:
            conn.close()
            log("model unreachable: %s" % type(error).__name__)
            return self.send_json(502, {"error": "model unreachable"})
        try:
            if up.status != 200:
                up.read()
                log("model answered HTTP %d" % up.status)
                return self.send_json(502 if up.status >= 500 else up.status, {"error": "model error"})
            if not body.get("stream"):
                payload = up.read()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            # Server-sent events, passed through as they arrive (chunked, so the tunnel does not buffer them).
            self.send_response(200)
            self.send_header("content-type", "text/event-stream")
            self.send_header("cache-control", "no-cache")
            self.send_header("transfer-encoding", "chunked")
            self.end_headers()
            while True:
                chunk = up.read1(65536)
                if not chunk:
                    break
                self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                self.wfile.flush()
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            log("caller went away")
        except OSError as error:
            log("stream broke: %s" % type(error).__name__)
            self.close_connection = True
        finally:
            conn.close()


def main():
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.daemon_threads = True
    log("rewise-llm on 127.0.0.1:%d -> %s:%d (%s), %d at once" % (PORT, UPSTREAM_HOST, UPSTREAM_PORT, MODEL, MAX_CONCURRENT))
    server.serve_forever()


if __name__ == "__main__":
    main()
