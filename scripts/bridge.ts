/**
 * Local bridge: exposes Claude Code's CLI (the owner's subscription) to the Worker over HTTP.
 * Protocol (127.0.0.1 only):
 *   GET  /health      -> { ok: true, via: "claude-cli" }
 *   POST /structured  { purpose, system, content, jsonSchema, effort, maxTokens } -> 200 { output } | non-2xx { error, retryable }
 *   POST /text        { purpose, system, content, effort, maxTokens } -> 200 text/plain chunked deltas
 * Never logs prompt or transcript text.
 */
import http from "node:http";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { createClaudeCliLlm } from "../src/node/claude-cli";
import { LlmError, type LlmClient } from "../src/shared/llm";

const BODY_LIMIT = 25 * 1024 * 1024;

const ContentSchema = z.array(
  z.union([
    z.object({ type: z.literal("text"), text: z.string() }),
    z.object({ type: z.literal("image"), mediaType: z.enum(["image/jpeg", "image/png", "image/webp"]), base64: z.string() }),
    z.object({ type: z.literal("pdf"), base64: z.string() }),
  ]),
);
const Base = {
  purpose: z.string().default("bridge"),
  system: z.string(),
  content: ContentSchema,
  effort: z.enum(["low", "medium", "high"]),
  maxTokens: z.number().int().positive(),
};
const StructuredBody = z.object({ ...Base, jsonSchema: z.record(z.string(), z.unknown()) });
const TextBody = z.object(Base);

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > BODY_LIMIT) throw new HttpError(413, "body too large");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export function createBridgeServer(llm: LlmClient): http.Server {
  return http.createServer(async (req, res) => {
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) abort.abort();
    });
    try {
      const path = (req.url ?? "").split("?")[0];
      if (req.method === "GET" && path === "/health") return sendJson(res, 200, { ok: true, via: "claude-cli" });

      if (req.method === "POST" && path === "/structured") {
        const parsed = StructuredBody.safeParse(await readJson(req));
        if (!parsed.success) throw new HttpError(400, "bad request body");
        const b = parsed.data;
        // The bridge has no caller schema; the caller validates. Accept any JSON value.
        const output = await llm.structured(
          { purpose: b.purpose, system: b.system, content: b.content, schema: z.unknown(), jsonSchema: b.jsonSchema, effort: b.effort, maxTokens: b.maxTokens },
          abort.signal,
        );
        return sendJson(res, 200, { output });
      }

      if (req.method === "POST" && path === "/text") {
        const parsed = TextBody.safeParse(await readJson(req));
        if (!parsed.success) throw new HttpError(400, "bad request body");
        const iter = llm.streamText(parsed.data, abort.signal)[Symbol.asyncIterator]();
        // Pull the first delta before committing to 200, so early failures get a proper status.
        const first = await iter.next();
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        if (!first.done) {
          res.write(first.value);
          for (let n = await iter.next(); !n.done; n = await iter.next()) res.write(n.value);
        }
        return void res.end();
      }
      throw new HttpError(404, "not found");
    } catch (err) {
      if (res.headersSent) return void res.destroy();
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message, retryable: false });
      if (err instanceof LlmError) return sendJson(res, err.retryable ? 503 : 502, { error: err.message, retryable: err.retryable });
      return sendJson(res, 500, { error: "internal error", retryable: false });
    }
  });
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const port = Number(process.env.BRIDGE_PORT ?? 8790);
  const llm = createClaudeCliLlm();
  createBridgeServer(llm).listen(port, "127.0.0.1", () => {
    console.log(`Rewise bridge listening on http://127.0.0.1:${port} (uses your Claude subscription quota through the claude CLI)`);
  });
}
