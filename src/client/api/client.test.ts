import { describe, expect, it } from "vitest";
import type { ReportEvent } from "@shared/api";
import { createApiClient } from "./client";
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
