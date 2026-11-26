/**
 * Node-only LlmClient backed by Claude Code's own CLI (`claude -p`), so calls draw on the
 * owner's subscription instead of an API key. Used by the eval runner and the local bridge.
 *
 * Interface notes for callers:
 *  - Every call spawns one process in an empty temp dir with no tools, MCP servers, skills,
 *    user/project settings or session persistence, so nothing from the machine leaks into the prompt.
 *  - At most `concurrency` processes run at once (default 3); extra calls queue.
 *  - Failures are LlmError; `retryable` is true for timeouts, rate limits, overload and network trouble.
 *  - Nothing is logged except timings (through `log`, if given).
 */
import { spawn as nodeSpawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANALYSIS_MODEL } from "../shared/config";
import {
  LlmError,
  type LlmClient,
  type LlmContent,
  type LlmEffort,
  type LlmStructuredRequest,
  type LlmTextRequest,
} from "../shared/llm";

/** The slice of ChildProcess the adapter uses; lets tests inject a fake. */
export interface CliChild {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "close", listener: (code: number | null) => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
}
export type CliSpawn = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => CliChild;

export interface ClaudeCliOptions {
  /** Executable name or path. Default "claude". */
  bin?: string;
  model?: string;
  /** Simultaneous CLI processes. Default 3. */
  concurrency?: number;
  /** Per-call timeout. Default 240 000 ms. */
  timeoutMs?: number;
  /** Test seam. */
  spawn?: CliSpawn;
  /** Timing log only: (event, ms). */
  log?: (event: string, ms: number) => void;
}

const DEFAULT_TIMEOUT_MS = 240_000;
const RETRYABLE_RE = /rate.?limit|overload|too many requests|\b429\b|\b52[0-9]\b|\b50[0-4]\b|econn|etimedout|enotfound|network|fetch failed|socket hang|temporarily|usage limit|try again/i;

/** Argument list shared by every call (exported for tests). */
export function baseArgs(model: string, system: string, effort: LlmEffort): string[] {
  return [
    "-p",
    "--model", model,
    "--effort", effort,
    "--system-prompt", system,
    "--no-session-persistence",
    "--tools", "",
    "--disable-slash-commands",
    "--strict-mcp-config",
    '--mcp-config={"mcpServers":{}}',
    "--setting-sources", "",
  ];
}

function userBlocks(content: LlmContent[]): unknown[] {
  return content.map((c) => {
    if (c.type === "text") return { type: "text", text: c.text };
    if (c.type === "image") return { type: "image", source: { type: "base64", media_type: c.mediaType, data: c.base64 } };
    return { type: "document", source: { type: "base64", media_type: "application/pdf", data: c.base64 } };
  });
}

/** Text-only prompts go to stdin as plain text; anything with media goes as one stream-json user message. */
function stdinPayload(content: LlmContent[]): { streamJson: boolean; data: string } {
  if (content.every((c) => c.type === "text")) {
    return { streamJson: false, data: content.map((c) => (c.type === "text" ? c.text : "")).join("\n\n") };
  }
  const msg = { type: "user", message: { role: "user", content: userBlocks(content) } };
  return { streamJson: true, data: JSON.stringify(msg) + "\n" };
}

/** The CLI's validator has no meta-schema for $schema URIs, so drop that key. */
export function cliJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = schema;
  void _ignored;
  return rest;
}

/** `--output-format json` prints one object; stream-json prints lines, the last typed "result". */
function parseEnvelope(stdout: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    /* fall through to line scan */
  }
  const lines = stdout.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const ev = JSON.parse(lines[i]!) as Record<string, unknown>;
      if (ev && ev.type === "result") return ev;
    } catch {
      /* not a JSON line */
    }
  }
  return undefined;
}

function stripFences(s: string): string {
  const m = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/.exec(s);
  return m ? m[1]! : s;
}

class Semaphore {
  private active = 0;
  private waiters: Array<() => void> = [];
  constructor(private readonly max: number) {}
  async acquire(signal?: AbortSignal): Promise<void> {
    while (this.active >= this.max) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          this.waiters = this.waiters.filter((w) => w !== wake);
          reject(new LlmError("aborted", false));
        };
        const wake = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        if (signal?.aborted) return onAbort();
        signal?.addEventListener("abort", onAbort, { once: true });
        this.waiters.push(wake);
      });
    }
    this.active++;
  }
  release(): void {
    this.active--;
    this.waiters.shift()?.();
  }
}

interface Running {
  child: CliChild;
  /** Resolves on exit; never rejects. */
  exit: Promise<{ code: number | null; spawnError?: Error }>;
  stderr: () => string;
  dispose: () => void;
}

export function createClaudeCliLlm(options: ClaudeCliOptions = {}): LlmClient {
  const bin = options.bin ?? "claude";
  const model = options.model ?? ANALYSIS_MODEL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const spawnFn: CliSpawn = options.spawn ?? ((c, a, o) => nodeSpawn(c, a, { ...o, stdio: ["pipe", "pipe", "pipe"] }) as unknown as CliChild);
  const sem = new Semaphore(Math.max(1, options.concurrency ?? 3));
  const log = options.log;

  function launch(args: string[], stdin: string, maxTokens: number, signal: AbortSignal | undefined, state: { timedOut: boolean }): Running {
    const cwd = mkdtempSync(join(tmpdir(), "rewise-cli-"));
    const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxTokens) };
    const child = spawnFn(bin, args, { cwd, env });
    let stderr = "";
    child.stderr.on("data", (d: Buffer | string) => {
      if (stderr.length < 20_000) stderr += d.toString();
    });
    const exit = new Promise<{ code: number | null; spawnError?: Error }>((resolve) => {
      child.on("error", (spawnError) => resolve({ code: null, spawnError }));
      child.on("close", (code) => resolve({ code }));
    });
    const timer = setTimeout(() => {
      state.timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    const onAbort = () => child.kill("SIGKILL");
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    child.stdin.on("error", () => undefined);
    child.stdin.end(stdin);
    return {
      child,
      exit,
      stderr: () => stderr,
      dispose: () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (child.kill) child.kill("SIGKILL");
        try {
          rmSync(cwd, { recursive: true, force: true });
        } catch {
          /* best effort */
        }
      },
    };
  }

  function failure(state: { timedOut: boolean }, signal: AbortSignal | undefined, detail: string, spawnError?: Error): LlmError {
    if (signal?.aborted) return new LlmError("aborted", false);
    if (state.timedOut) return new LlmError(`claude CLI timed out after ${timeoutMs} ms`, true);
    if (spawnError) return new LlmError(`could not start claude CLI: ${spawnError.message}`, false, spawnError);
    return new LlmError(`claude CLI failed: ${detail.slice(0, 300)}`, RETRYABLE_RE.test(detail));
  }

  async function readAll(stream: Readable): Promise<string> {
    let out = "";
    for await (const chunk of stream) out += chunk.toString();
    return out;
  }

  async function structuredOnce<T>(req: LlmStructuredRequest<T>, signal?: AbortSignal): Promise<{ ok: true; value: T } | { ok: false; why: string }> {
    const payload = stdinPayload(req.content);
    const args = [
      ...baseArgs(model, req.system, req.effort),
      // The CLI only accepts stream-json input together with stream-json output.
      ...(payload.streamJson ? ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"] : ["--output-format", "json"]),
      "--json-schema", JSON.stringify(cliJsonSchema(req.jsonSchema)),
    ];
    const state = { timedOut: false };
    const started = Date.now();
    const run = launch(args, payload.data, req.maxTokens, signal, state);
    try {
      const [stdout, exit] = await Promise.all([readAll(run.child.stdout), run.exit]);
      log?.(`cli.${req.purpose}`, Date.now() - started);
      const envelope = parseEnvelope(stdout);
      if (exit.spawnError || state.timedOut || signal?.aborted) throw failure(state, signal, "", exit.spawnError);
      if (exit.code !== 0 || envelope?.is_error === true) {
        const detail = `${typeof envelope?.result === "string" ? envelope.result : ""} ${run.stderr()} ${exit.code === 0 ? "" : `exit ${exit.code}`}`.trim();
        throw failure(state, signal, detail);
      }
      if (!envelope) return { ok: false, why: "CLI output was not JSON" };
      let raw: unknown = envelope.structured_output;
      if (raw === undefined || raw === null) {
        if (typeof envelope.result !== "string") return { ok: false, why: "no structured output in envelope" };
        try {
          raw = JSON.parse(stripFences(envelope.result));
        } catch {
          return { ok: false, why: "result text was not JSON" };
        }
      }
      const checked = req.schema.safeParse(raw);
      return checked.success ? { ok: true, value: checked.data } : { ok: false, why: `schema: ${checked.error.issues[0]?.message ?? "invalid"}` };
    } finally {
      run.dispose();
    }
  }

  return {
    kind: "cli",

    async structured<T>(req: LlmStructuredRequest<T>, signal?: AbortSignal): Promise<T> {
      await sem.acquire(signal);
      try {
        let last = "";
        for (let attempt = 0; attempt < 2; attempt++) {
          const r = await structuredOnce(req, signal);
          if (r.ok) return r.value;
          last = r.why;
        }
        throw new LlmError(`claude CLI returned invalid structured output (${last})`, false);
      } finally {
        sem.release();
      }
    },

    async *streamText(req: LlmTextRequest, signal?: AbortSignal): AsyncGenerator<string> {
      await sem.acquire(signal);
      const payload = stdinPayload(req.content);
      const args = [
        ...baseArgs(model, req.system, req.effort),
        "--output-format", "stream-json", "--include-partial-messages", "--verbose",
        ...(payload.streamJson ? ["--input-format", "stream-json"] : []),
      ];
      const state = { timedOut: false };
      const started = Date.now();
      const run = launch(args, payload.data, req.maxTokens, signal, state);
      try {
        let buf = "";
        let sawDelta = false;
        let finalResult: string | undefined;
        let errorText: string | undefined;
        const handle = (line: string): string | undefined => {
          if (!line.trim()) return undefined;
          let ev: Record<string, unknown>;
          try {
            ev = JSON.parse(line) as Record<string, unknown>;
          } catch {
            return undefined;
          }
          if (ev.type === "stream_event") {
            const inner = ev.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
            if (inner?.type === "content_block_delta" && inner.delta?.type === "text_delta" && inner.delta.text) {
              sawDelta = true;
              return inner.delta.text;
            }
          } else if (ev.type === "result") {
            if (ev.is_error === true) errorText = typeof ev.result === "string" ? ev.result : "error";
            else if (typeof ev.result === "string") finalResult = ev.result;
          }
          return undefined;
        };
        for await (const chunk of run.child.stdout) {
          buf += chunk.toString();
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const delta = handle(buf.slice(0, nl));
            buf = buf.slice(nl + 1);
            if (delta) yield delta;
          }
        }
        const tail = handle(buf);
        if (tail) yield tail;
        const exit = await run.exit;
        log?.(`cli.${req.purpose}`, Date.now() - started);
        if (exit.spawnError || state.timedOut || signal?.aborted) throw failure(state, signal, "", exit.spawnError);
        if (exit.code !== 0 || errorText !== undefined) {
          throw failure(state, signal, `${errorText ?? ""} ${run.stderr()} ${exit.code === 0 ? "" : `exit ${exit.code}`}`.trim());
        }
        if (!sawDelta && finalResult) yield finalResult;
      } finally {
        run.dispose();
        sem.release();
      }
    },
  };
}
