import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { LlmError } from "../shared/llm";
import { createClaudeCliLlm, type CliChild, type CliSpawn } from "./claude-cli";

interface Script {
  stdout?: string;
  stderr?: string;
  code?: number;
  /** Never exit (for timeout / abort). */
  hang?: boolean;
}

function fakeSpawn(scripts: Script[]) {
  const calls: { args: string[]; stdin: string; cwd: string }[] = [];
  let active = 0;
  let maxActive = 0;
  const spawn: CliSpawn = (_cmd, args, opts) => {
    const script = scripts[Math.min(calls.length, scripts.length - 1)]!;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const call = { args, stdin: "", cwd: opts.cwd };
    calls.push(call);
    stdin.on("data", (d) => (call.stdin += d.toString()));
    const listeners: Record<string, (x: never) => void> = {};
    let closed = false;
    const finish = (code: number | null) => {
      if (closed) return;
      closed = true;
      active--;
      stdout.end();
      stderr.end();
      setImmediate(() => listeners.close?.(code as never));
    };
    active++;
    maxActive = Math.max(maxActive, active);
    if (!script.hang) {
      stdin.on("finish", () =>
        setTimeout(() => {
          if (script.stderr) stderr.write(script.stderr);
          if (script.stdout) stdout.write(script.stdout);
          finish(script.code ?? 0);
        }, 5),
      );
    }
    const child: CliChild = {
      stdin,
      stdout,
      stderr,
      kill: () => (finish(null), true),
      on: ((ev: string, fn: (x: never) => void) => {
        listeners[ev] = fn;
      }) as CliChild["on"],
    };
    return child;
  };
  return { spawn, calls, maxActive: () => maxActive };
}

const schema = z.object({ answer: z.number() });
const req = (over: Record<string, unknown> = {}) => ({
  purpose: "t",
  system: "SYS",
  content: [{ type: "text" as const, text: "hello" }],
  schema,
  jsonSchema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object" },
  effort: "medium" as const,
  maxTokens: 100,
  ...over,
});
const envelope = (o: object) => JSON.stringify({ type: "result", is_error: false, result: "", ...o });

describe("createClaudeCliLlm structured", () => {
  it("passes the isolation flags and reads structured_output", async () => {
    const f = fakeSpawn([{ stdout: envelope({ structured_output: { answer: 5 } }) }]);
    const llm = createClaudeCliLlm({ spawn: f.spawn });
    expect(await llm.structured(req())).toEqual({ answer: 5 });
    const { args, stdin } = f.calls[0]!;
    expect(args).toEqual(expect.arrayContaining(["-p", "--no-session-persistence", "--disable-slash-commands", "--strict-mcp-config", "--output-format", "json"]));
    expect(args[args.indexOf("--effort") + 1]).toBe("medium");
    expect(args[args.indexOf("--system-prompt") + 1]).toBe("SYS");
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
    expect(args).not.toContain("--bare");
    expect(JSON.parse(args[args.indexOf("--json-schema") + 1]!)).not.toHaveProperty("$schema");
    expect(stdin).toBe("hello");
  });

  it("falls back to JSON in the result text, including fenced", async () => {
    const f = fakeSpawn([{ stdout: envelope({ result: '```json\n{"answer":7}\n```' }) }]);
    expect(await createClaudeCliLlm({ spawn: f.spawn }).structured(req())).toEqual({ answer: 7 });
  });

  it("retries once on invalid output, then fails", async () => {
    const bad = { stdout: envelope({ structured_output: { answer: "x" } }) };
    const good = { stdout: envelope({ structured_output: { answer: 1 } }) };
    const f1 = fakeSpawn([bad, good]);
    expect(await createClaudeCliLlm({ spawn: f1.spawn }).structured(req())).toEqual({ answer: 1 });
    expect(f1.calls).toHaveLength(2);
    const f2 = fakeSpawn([bad]);
    await expect(createClaudeCliLlm({ spawn: f2.spawn }).structured(req())).rejects.toBeInstanceOf(LlmError);
    expect(f2.calls).toHaveLength(2);
  });

  it("uses stream-json in and out for images and parses the result line", async () => {
    const lines = [JSON.stringify({ type: "system" }), envelope({ structured_output: { answer: 2 } })].join("\n") + "\n";
    const f = fakeSpawn([{ stdout: lines }]);
    const content = [{ type: "image" as const, mediaType: "image/png" as const, base64: "AAAA" }, { type: "text" as const, text: "what?" }];
    expect(await createClaudeCliLlm({ spawn: f.spawn }).structured(req({ content }))).toEqual({ answer: 2 });
    const { args, stdin } = f.calls[0]!;
    expect(args).toEqual(expect.arrayContaining(["--input-format", "stream-json", "--verbose"]));
    const msg = JSON.parse(stdin);
    expect(msg.message.content[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } });
    expect(msg.message.content[1]).toEqual({ type: "text", text: "what?" });
  });

  it("maps non-zero exit to LlmError, retryable only for rate limit style text", async () => {
    const rl = fakeSpawn([{ code: 1, stdout: envelope({ is_error: true, result: "API Error: 429 rate limit" }) }]);
    await expect(createClaudeCliLlm({ spawn: rl.spawn }).structured(req())).rejects.toMatchObject({ retryable: true });
    const other = fakeSpawn([{ code: 1, stderr: "bad flag" }]);
    await expect(createClaudeCliLlm({ spawn: other.spawn }).structured(req())).rejects.toMatchObject({ retryable: false });
  });

  it("times out as a retryable LlmError", async () => {
    const f = fakeSpawn([{ hang: true }]);
    await expect(createClaudeCliLlm({ spawn: f.spawn, timeoutMs: 20 }).structured(req())).rejects.toMatchObject({ retryable: true });
  });

  it("limits simultaneous processes", async () => {
    const f = fakeSpawn([{ stdout: envelope({ structured_output: { answer: 1 } }) }]);
    const llm = createClaudeCliLlm({ spawn: f.spawn, concurrency: 2 });
    await Promise.all(Array.from({ length: 6 }, () => llm.structured(req())));
    expect(f.calls).toHaveLength(6);
    expect(f.maxActive()).toBeLessThanOrEqual(2);
  });
});

describe("createClaudeCliLlm streamText", () => {
  const delta = (t: string) => JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } });

  it("yields text deltas in order", async () => {
    const out = [delta("Hel"), delta("lo"), envelope({ result: "Hello" })].join("\n") + "\n";
    const f = fakeSpawn([{ stdout: out }]);
    const got: string[] = [];
    for await (const d of createClaudeCliLlm({ spawn: f.spawn }).streamText({ purpose: "t", system: "S", content: [{ type: "text", text: "hi" }], effort: "low", maxTokens: 10 })) got.push(d);
    expect(got).toEqual(["Hel", "lo"]);
    expect(f.calls[0]!.args).toEqual(expect.arrayContaining(["--include-partial-messages", "--verbose", "stream-json"]));
  });

  it("uses the final result when no partial deltas arrive, and throws on error exit", async () => {
    const f = fakeSpawn([{ stdout: envelope({ result: "whole" }) + "\n" }]);
    const llm = createClaudeCliLlm({ spawn: f.spawn });
    const r = { purpose: "t", system: "S", content: [{ type: "text" as const, text: "hi" }], effort: "low" as const, maxTokens: 10 };
    const got: string[] = [];
    for await (const d of llm.streamText(r)) got.push(d);
    expect(got).toEqual(["whole"]);
    const bad = fakeSpawn([{ code: 1, stderr: "overloaded" }]);
    const run = async () => {
      for await (const d of createClaudeCliLlm({ spawn: bad.spawn }).streamText(r)) void d;
    };
    await expect(run()).rejects.toMatchObject({ retryable: true });
  });
});
