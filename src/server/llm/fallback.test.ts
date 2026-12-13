import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { LlmError, type LlmClient, type LlmStructuredRequest, type LlmTextRequest } from "@shared/llm";
import { BACKUP_RESERVE_MS, createFallbackLlm, MIN_PRIMARY_MS, PRIMARY_COOLDOWN_MS, SLOW_IS_DOWN_MS, type Breaker } from "./fallback";
import { toJsonSchema } from "./json-schema";
import { LlmUnavailableError } from "./workers-ai";
import { MAX_NOTES_PDF_CHARS, notesPdfToText } from "./select";

const Schema = z.object({ answer: z.string() });
const ask: LlmStructuredRequest<{ answer: string }> = {
  purpose: "topic",
  system: "SYS",
  content: [{ type: "text", text: "hi" }],
  schema: Schema,
  jsonSchema: toJsonSchema(Schema),
  effort: "low",
  maxTokens: 100,
};
const text: LlmTextRequest = { purpose: "resource:recap", system: "SYS", content: [{ type: "text", text: "hi" }], effort: "low", maxTokens: 100 };

/** A client that answers with `name`, or fails with `error`, and counts its calls. */
function client(name: string, behaviour: { error?: unknown; words?: string[]; failAfterFirstWord?: unknown } = {}) {
  const calls = { structured: 0, stream: 0 };
  const llm: LlmClient = {
    kind: name === "local" ? "local" : "workers-ai",
    async structured<T>(): Promise<T> {
      calls.structured++;
      if (behaviour.error) throw behaviour.error;
      return { answer: name } as T;
    },
    async *streamText() {
      calls.stream++;
      if (behaviour.error) throw behaviour.error;
      const words = behaviour.words ?? [name];
      for (const [i, w] of words.entries()) {
        yield w;
        if (i === 0 && behaviour.failAfterFirstWord) throw behaviour.failAfterFirstWord;
      }
    },
  };
  return { llm, calls };
}

const collect = async (it: AsyncIterable<string>) => {
  const out: string[] = [];
  for await (const d of it) out.push(d);
  return out.join("");
};

describe("fallback llm", () => {
  it("uses the primary when it answers, and keeps its kind", async () => {
    const local = client("local");
    const backup = client("backup");
    const llm = createFallbackLlm(local.llm, backup.llm, { breaker: { openUntil: 0 } });
    expect(llm.kind).toBe("local");
    expect(await llm.structured(ask)).toEqual({ answer: "local" });
    expect(await collect(llm.streamText(text))).toBe("local");
    expect(backup.calls).toEqual({ structured: 0, stream: 0 });
  });

  it("an unreachable primary moves the call to the backup and is skipped for the cooldown, then tried again", async () => {
    let t = 1_000;
    const breaker: Breaker = { openUntil: 0 };
    const reasons: string[] = [];
    const local = client("local", { error: new LlmUnavailableError("local model error (HTTP 530)", true) });
    const backup = client("backup");
    const llm = createFallbackLlm(local.llm, backup.llm, { breaker, now: () => t, onFallback: (purpose, reason) => reasons.push(`${purpose}: ${reason}`) });

    expect(await llm.structured(ask)).toEqual({ answer: "backup" });
    expect(breaker.openUntil).toBe(1_000 + PRIMARY_COOLDOWN_MS);
    expect(await collect(llm.streamText(text))).toBe("backup");
    expect(local.calls).toEqual({ structured: 1, stream: 0 });
    expect(reasons).toEqual(["topic: local model error (HTTP 530)", "resource:recap: primary cooling down"]);

    t += PRIMARY_COOLDOWN_MS;
    await llm.structured(ask);
    expect(local.calls.structured).toBe(2);
  });

  it("a bad reply from a reachable primary goes to the backup without the cooldown", async () => {
    const breaker: Breaker = { openUntil: 0 };
    const local = client("local", { error: new LlmError("model returned invalid JSON", true) });
    const backup = client("backup");
    const llm = createFallbackLlm(local.llm, backup.llm, { breaker });
    expect(await llm.structured(ask)).toEqual({ answer: "backup" });
    expect(breaker.openUntil).toBe(0);
  });

  it("the caller's abort is never retried on the backup", async () => {
    const controller = new AbortController();
    controller.abort();
    const aborted = new LlmError("request aborted", false);
    const local = client("local", { error: aborted });
    const backup = client("backup");
    const llm = createFallbackLlm(local.llm, backup.llm, { breaker: { openUntil: 0 } });
    await expect(llm.structured(ask, controller.signal)).rejects.toBe(aborted);
    await expect(collect(llm.streamText(text, controller.signal))).rejects.toBe(aborted);
    expect(backup.calls).toEqual({ structured: 0, stream: 0 });
  });

  it("a stream that fails before its first word moves to the backup; after it, the error stands", async () => {
    const before = createFallbackLlm(client("local", { error: new LlmUnavailableError("connection to local model failed", true) }).llm, client("backup").llm, {
      breaker: { openUntil: 0 },
    });
    expect(await collect(before.streamText(text))).toBe("backup");

    const broke = new LlmError("local model sent an unreadable stream event", true);
    const backup = client("backup");
    const after = createFallbackLlm(client("local", { words: ["one ", "two"], failAfterFirstWord: broke }).llm, backup.llm, { breaker: { openUntil: 0 } });
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const d of after.streamText(text)) seen.push(d);
      })(),
    ).rejects.toBe(broke);
    expect(seen).toEqual(["one "]);
    expect(backup.calls.stream).toBe(0);
  });

  it("a reply someone waits on moves to the backup when the primary is slow to write its first word; it is not marked down", async () => {
    const reasons: string[] = [];
    const breaker = { openUntil: 0 };
    /** A primary that writes nothing until it is aborted (a busy queue), and notices the abort. */
    const busy: LlmClient = {
      kind: "local",
      structured: async <T,>(): Promise<T> => ({ answer: "local" }) as T,
      // eslint-disable-next-line require-yield -- a busy model: no word until it is given up on
      async *streamText(_r, signal) {
        await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
        throw new Error("aborted");
      },
    };
    const backup = client("backup");
    const llm = createFallbackLlm(busy, backup.llm, { breaker, onFallback: (_p, reason) => reasons.push(reason) });
    let backups = 0;
    const onBackup = () => backups++;
    expect(await collect(llm.streamText({ ...text, purpose: "tutor", firstWordMs: 20, onBackup }))).toBe("backup");
    expect(reasons).toEqual(["primary slow to start"]);
    expect(breaker.openUntil).toBe(0);
    expect(backups).toBe(1); // the caller is told the backup wrote it

    // In time: the primary's words, and no deadline left running.
    const quick = createFallbackLlm(client("local").llm, client("backup").llm, { breaker });
    expect(await collect(quick.streamText({ ...text, firstWordMs: 1000, onBackup }))).toBe("local");
    expect(backups).toBe(1);

    // Skipped while cooling down: told as well.
    const cooling = createFallbackLlm(client("local").llm, client("backup").llm, { breaker: { openUntil: Date.now() + 60_000 } });
    expect(await collect(cooling.streamText({ ...text, onBackup }))).toBe("backup");
    expect(backups).toBe(2);
  });

  it("the caller leaving while the primary is slow does not go to the backup", async () => {
    const busy: LlmClient = {
      kind: "local",
      structured: async <T,>(): Promise<T> => ({ answer: "local" }) as T,
      // eslint-disable-next-line require-yield -- a busy model: no word until it is given up on
      async *streamText(_r, signal) {
        await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
        throw new Error("aborted");
      },
    };
    const backup = client("backup");
    const llm = createFallbackLlm(busy, backup.llm, { breaker: { openUntil: 0 } });
    const leave = new AbortController();
    const reading = collect(llm.streamText({ ...text, firstWordMs: 5000 }, leave.signal));
    leave.abort();
    await expect(reading).rejects.toThrow();
    expect(backup.calls.stream).toBe(0);
  });
});

describe("notes PDF to text", () => {
  it("converts a document once for every backend and retry, holds it to ~20 pages, and retries a failed conversion", async () => {
    let calls = 0;
    let fail = true;
    const toText = notesPdfToText(async () => {
      calls++;
      if (fail) throw new Error("converter down");
      return "x".repeat(MAX_NOTES_PDF_CHARS + 500);
    });
    await expect(toText("PDF")).rejects.toThrow("converter down");
    fail = false;
    const [local, backup] = await Promise.all([toText("PDF"), toText("PDF")]);
    expect(calls).toBe(2); // the failure was not kept; the two readers shared one conversion
    expect(local).toHaveLength(MAX_NOTES_PDF_CHARS);
    expect(backup).toBe(local);
  });
});

describe("a call with a deadline (a report's passes)", () => {
  afterEach(() => vi.useRealTimers());

  /** A primary that never answers (a hung Studio) until it is given up on. */
  function hung() {
    const calls = { structured: 0 };
    const llm: LlmClient = {
      kind: "local",
      structured: (_request, signal) => {
        calls.structured++;
        return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new LlmError("aborted", false))));
      },
      // eslint-disable-next-line require-yield -- never used
      async *streamText() {
        throw new Error("unused");
      },
    };
    return { llm, calls };
  }

  it("gives the primary only what leaves the backup time, then hands over; a short wait is busy, not down", async () => {
    vi.useFakeTimers();
    const local = hung();
    const backup = client("backup");
    const breaker: Breaker = { openUntil: 0 };
    const llm = createFallbackLlm(local.llm, backup.llm, { breaker });
    const budget = MIN_PRIMARY_MS + 2000;
    const answer = llm.structured({ ...ask, deadlineAt: Date.now() + BACKUP_RESERVE_MS + budget });
    await vi.advanceTimersByTimeAsync(budget - 1);
    expect(backup.calls.structured).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toEqual({ answer: "backup" });
    expect(breaker.openUntil).toBe(0); // a Studio busy with others is asked again next time
  });

  it("a primary that had long enough and still said nothing is skipped for the cooldown, like a dead one", async () => {
    vi.useFakeTimers();
    const local = hung();
    const backup = client("backup");
    const breaker: Breaker = { openUntil: 0 };
    const llm = createFallbackLlm(local.llm, backup.llm, { breaker });
    const answer = llm.structured({ ...ask, deadlineAt: Date.now() + BACKUP_RESERVE_MS + SLOW_IS_DOWN_MS });
    await vi.advanceTimersByTimeAsync(SLOW_IS_DOWN_MS);
    expect(await answer).toEqual({ answer: "backup" });
    expect(breaker.openUntil).toBe(Date.now() + PRIMARY_COOLDOWN_MS);
    await llm.structured({ ...ask, deadlineAt: Date.now() + 100_000 });
    expect(local.calls.structured).toBe(1);
  });

  it("with too little time left, the primary is not asked at all", async () => {
    const local = client("local");
    const backup = client("backup");
    const llm = createFallbackLlm(local.llm, backup.llm, { breaker: { openUntil: 0 } });
    expect(await llm.structured({ ...ask, deadlineAt: Date.now() + BACKUP_RESERVE_MS + MIN_PRIMARY_MS - 1000 })).toEqual({ answer: "backup" });
    expect(local.calls.structured).toBe(0);
  });
});
