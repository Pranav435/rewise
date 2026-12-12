import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReportEvent } from "@shared/api";
import { createApiClient, REQUEST_IDLE_MS } from "./client";
import { ApiRequestError } from "./errors";

const doneEvent = {
  type: "done",
  report: { sessionId: "s", status: "insufficient", durationMs: 1000, topics: [], doubts: [], gaps: [] },
} satisfies ReportEvent;

const streamOf = (chunks: string[], init: ResponseInit = { status: 200 }) =>
  new Response(
    new ReadableStream({
      start(c) {
        const enc = new TextEncoder();
        for (const ch of chunks) c.enqueue(enc.encode(ch));
        c.close();
      },
    }),
    init,
  );

const req = { sessionId: "s", level: "class-10" as const, durationMs: 1000, segments: [], gaps: [], material: null };

describe("api client", () => {
  it("parses NDJSON events across arbitrary chunk boundaries", async () => {
    const outline = JSON.stringify({ type: "outline", topics: [{ id: "t1", title: "T" }], doubts: [] });
    const line = outline + "\n" + JSON.stringify(doneEvent) + "\n";
    const cut = [line.slice(0, 7), line.slice(7, 60), line.slice(60)];
    const api = createApiClient((async () => streamOf(cut)) as typeof fetch);
    const events: string[] = [];
    for await (const e of api.analyse(req)) events.push(e.type);
    expect(events).toEqual(["outline", "done"]);
  });

  it("turns network failure into a retryable error", async () => {
    const api = createApiClient((async () => { throw new TypeError("fail"); }) as typeof fetch);
    await expect(api.analyse(req)[Symbol.asyncIterator]().next()).rejects.toMatchObject({ retryable: true, error: "upstream_unavailable" });
  });

  it("maps non-2xx: 5xx retryable, 4xx with ApiError body keeps its flags", async () => {
    const f5 = createApiClient((async () => new Response("boom", { status: 503 })) as typeof fetch);
    await expect(f5.getConfig()).rejects.toMatchObject({ retryable: true });
    const f4 = createApiClient((async () =>
      new Response(JSON.stringify({ error: "too_large", message: "big", retryable: false }), { status: 413 })) as typeof fetch);
    const err = await f4.getConfig().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ error: "too_large", retryable: false });
  });

  it("rejects a malformed event line and a stream that ends without done", async () => {
    const bad = createApiClient((async () => streamOf(['{"type":"nope"}\n'])) as typeof fetch);
    await expect(bad.analyse(req)[Symbol.asyncIterator]().next()).rejects.toMatchObject({ retryable: true });
    const early = createApiClient((async () => streamOf([JSON.stringify({ type: "outline", topics: [], doubts: [] }) + "\n"])) as typeof fetch);
    const it = early.analyse(req)[Symbol.asyncIterator]();
    await it.next();
    await expect(it.next()).rejects.toMatchObject({ error: "analysis_failed" });
  });

  it("validates config and streams resource text", async () => {
    const ok = createApiClient((async () => new Response(JSON.stringify({ speech: "mock", analysis: "mock", maxSessionMs: 1800000 }))) as typeof fetch);
    expect((await ok.getConfig()).speech).toBe("mock");
    const bad = createApiClient((async () => new Response(JSON.stringify({ speech: "x" }))) as typeof fetch);
    await expect(bad.getConfig()).rejects.toBeInstanceOf(ApiRequestError);
    const res = createApiClient((async () => streamOf(["Hel", "lo"])) as typeof fetch);
    let text = "";
    for await (const c of res.streamResource({ kind: "recap" } as never)) text += c;
    expect(text).toBe("Hello");
  });
});

describe("attachLinkMaterial", () => {
  const digest = { id: "m1", kind: "link", fileName: "example.com", url: "https://example.com/a", title: "T", topics: [], facts: [], pages: null };

  it("posts JSON to /api/material/link and validates the digest", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const api = createApiClient(async (url, init) => {
      seen = { url: String(url), init: init ?? {} };
      return new Response(JSON.stringify({ digest }), { status: 200, headers: { "content-type": "application/json" } });
    });
    expect(await api.attachLinkMaterial("https://example.com/a", "s1", "class-10")).toEqual(digest);
    expect(seen!.url).toBe("/api/material/link");
    expect(JSON.parse(seen!.init.body as string)).toEqual({ url: "https://example.com/a", sessionId: "s1", level: "class-10" });
  });

  it("surfaces the server's message", async () => {
    const api = createApiClient(
      async () => new Response(JSON.stringify({ error: "bad_request", message: "That link can't be opened.", retryable: false }), { status: 400 }),
    );
    await expect(api.attachLinkMaterial("http://localhost/", "s1", "class-10")).rejects.toMatchObject({ message: "That link can't be opened." });
  });
});

describe("a connection that stalls instead of failing", () => {
  afterEach(() => vi.useRealTimers());

  /** Answers nothing until aborted, as weak mobile data or captive Wi-Fi does. */
  const stalled: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));

  /** A stream the test feeds by hand; aborting the request errors it, as a real fetch does. */
  function feed(): { fetch: typeof fetch; send(text: string): void } {
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) });
    return {
      fetch: async (_input, init) => {
        init?.signal?.addEventListener("abort", () => ctrl.error(new DOMException("aborted", "AbortError")));
        return new Response(body, { status: 200 });
      },
      send: (text) => ctrl.enqueue(new TextEncoder().encode(text)),
    };
  }

  it("a speech token that never comes fails after 8 s, so Stop and reconnects are never stuck on it", async () => {
    vi.useFakeTimers();
    const outcome = createApiClient(stalled).mintSpeechToken().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_IDLE_MS.token);
    expect(await outcome).toMatchObject({ error: "upstream_unavailable", retryable: true, message: expect.stringMatching(/too slow/) });
  });

  it("a stream is cut after a silence, never for being long: a slow answer that keeps arriving is read whole", async () => {
    vi.useFakeTimers();
    const slow = feed();
    const chunks: string[] = [];
    const reading = (async () => {
      for await (const c of createApiClient(slow.fetch).streamResource({ kind: "recap" } as never)) chunks.push(c);
    })().catch((e: unknown) => e);
    for (const word of ["One ", "two ", "three"]) {
      await vi.advanceTimersByTimeAsync(REQUEST_IDLE_MS.model - 1000);
      slow.send(word);
    }
    await vi.advanceTimersByTimeAsync(REQUEST_IDLE_MS.model);
    expect(await reading).toMatchObject({ message: expect.stringMatching(/too slow/) });
    expect(chunks.join("")).toBe("One two three");
  });

  it("Talk it through: a reply that stops mid-way fails as too slow, not as thinking forever", async () => {
    vi.useFakeTimers();
    const half = feed();
    const events: string[] = [];
    const turn = (async () => {
      for await (const e of createApiClient(half.fetch).tutor({} as never)) events.push(e.type);
    })().catch((e: unknown) => e);
    half.send(JSON.stringify({ type: "voice", lang: "en" }) + "\n");
    await vi.advanceTimersByTimeAsync(REQUEST_IDLE_MS.model);
    expect(await turn).toMatchObject({ retryable: true, message: expect.stringMatching(/too slow/) });
    expect(events).toEqual(["voice"]);
  });

  it("offline notes say so plainly; only a report promises the session is saved", async () => {
    const offline = createApiClient((async () => Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch);
    const link = await offline.attachLinkMaterial("https://example.com/a", "s1", "class-10").catch((e: Error) => e.message);
    expect(link).toBe("You seem to be offline. Try again when you're connected.");
    const report = await offline.analyse(req)[Symbol.asyncIterator]().next().catch((e: Error) => e.message);
    expect(report).toMatch(/Your session is saved/);
  });
});
