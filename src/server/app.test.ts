import { describe, expect, it } from "vitest";
import {
  ApiErrorSchema,
  ConfigResponseSchema,
  LearnMemoryResponseSchema,
  MaterialResponseSchema,
  ReportEventSchema,
  LiveTalkResponseSchema,
  SpeechTokenResponseSchema,
  TutorEventSchema,
} from "@shared/api";
import { MAX_PDF_BYTES, MAX_PDF_PAGES, MAX_SESSION_MS } from "@shared/config";
import { SPEAKING_LANGUAGES } from "@shared/account";
import { SPOKEN_LANGS } from "@shared/language";
import type { Report } from "@shared/report";
import { createApp as createRealApp, type AppOptions } from "./app";
import type { Env } from "./env";
import { loadJson, loadText, type SegmentFixture } from "./analysis/test-helpers";

/** Mock mode without its simulated model latency: these tests check what is sent, not how it is paced. */
const createApp = (options: AppOptions = {}) => createRealApp({ fakeLlmDelayMs: 0, ...options });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Stands in for the Workers AI binding: its presence makes analysis live. Never called by these tests. */
const fakeAi = {
  run: async () => {
    throw new Error("Workers AI is not available in tests");
  },
  toMarkdown: async () => ({ format: "error", error: "not available in tests" }),
} as unknown as Ai;

const noNetwork: typeof fetch = async () => {
  throw new Error("network is not allowed in tests");
};

const post = (app: ReturnType<typeof createApp>, path: string, body: unknown, env: Env = { FORCE_MOCK: "1" }) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env);

async function analyseBody(over: Record<string, unknown> = {}) {
  const f = await loadJson<SegmentFixture>("fixtures/segments/g01-photosynthesis.json");
  return { sessionId: "s1", level: "class-10", durationMs: 12_200, segments: f.segments, gaps: [], material: null, ...over };
}


describe("GET /api/health and /api/config", () => {
  const app = createApp({ fetch: noNetwork, log: () => undefined });

  it("health", async () => {
    const res = await app.request("/api/health", {}, {});
    expect(await res.json()).toEqual({ ok: true });
  });

  it("deep health asks the Studio's gateway, and says when it is down or not set up (F5)", async () => {
    const asked: string[] = [];
    const up = createApp({ fetch: async (u) => (asked.push(String(u)), new Response('{"ok":true}')), log: () => undefined });
    const env: Env = { AI: fakeAi, LOCAL_LLM_URL: "https://studio.example/v1", LOCAL_LLM_TOKEN: "t" };
    const res = await up.request("/api/health?deep=1", {}, env);
    expect(await res.json()).toEqual({ ok: true, analysis: "live", studio: "up", studioMs: expect.any(Number), workersAi: true });
    expect(asked).toEqual(["https://studio.example/health"]);
    expect(JSON.stringify(await (await up.request("/api/health?deep=1", {}, env)).json())).not.toContain("studio.example");

    const down = createApp({ fetch: noNetwork, log: () => undefined });
    expect(await (await down.request("/api/health?deep=1", {}, env)).json()).toMatchObject({ studio: "down" });
    expect(await (await down.request("/api/health?deep=1", {}, { AI: fakeAi })).json()).toMatchObject({ studio: "not-configured", workersAi: true });
  });

  it("FORCE_MOCK wins over every key", async () => {
    const res = await app.request("/api/config", {}, { FORCE_MOCK: "1", AI: fakeAi, DEEPGRAM_API_KEY: "d" });
    expect(ConfigResponseSchema.parse(await res.json())).toEqual({ speech: "mock", analysis: "mock", maxSessionMs: MAX_SESSION_MS, talk: "classic" });
  });

  it("the AI binding and the Deepgram key make providers live, and the key never leaks", async () => {
    const res = await app.request("/api/config", {}, { AI: fakeAi, DEEPGRAM_API_KEY: "dg-secret" });
    const text = await res.text();
    expect(ConfigResponseSchema.parse(JSON.parse(text))).toMatchObject({ speech: "live", analysis: "live" });
    expect(text).not.toMatch(/secret|KEY/);
  });

  it("no AI binding and a blank key are mock", async () => {
    const res = await app.request("/api/config", {}, { DEEPGRAM_API_KEY: " " });
    expect(await res.json()).toMatchObject({ speech: "mock", analysis: "mock" });
  });

  it("unknown /api routes are JSON 404s", async () => {
    const res = await app.request("/api/nope", {}, {});
    expect(res.status).toBe(404);
    expect(ApiErrorSchema.safeParse(await res.json()).success).toBe(true);
  });
});

describe("POST /api/speech/token", () => {
  it("503 speech_unavailable in mock mode", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    const res = await post(app, "/api/speech/token", {}, { FORCE_MOCK: "1", DEEPGRAM_API_KEY: "d" });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "speech_unavailable" });
    expect((await post(app, "/api/speech/token", {}, {})).status).toBe(503);
  });

  it("mints a Deepgram grant token", async () => {
    let seen: { url: string; headers: Headers; body: unknown } | undefined;
    const app = createApp({
      now: () => 1_000_000,
      log: () => undefined,
      fetch: async (url, init) => {
        seen = { url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) };
        return json({ access_token: "jwt-abc", expires_in: 120 });
      },
    });
    const res = await post(app, "/api/speech/token", {}, { DEEPGRAM_API_KEY: "dg-key" });
    const body = SpeechTokenResponseSchema.parse(await res.json());
    expect(body).toMatchObject({ provider: "deepgram", token: "jwt-abc", expiresAt: 1_120_000 });
    expect(body.url).toMatch(/^wss:\/\/api\.deepgram\.com\/v1\/listen\?/);
    expect(body.url).toContain("model=nova-3");
    expect(body.url).toContain("language=multi");
    // One hint per supported language, repeated: English and the seven Indian languages.
    expect(new URL(body.url).searchParams.getAll("language_hint")).toEqual(["en", "hi", "bn", "mr", "gu", "ta", "te", "kn"]);
    expect(seen!.url).toBe("https://api.deepgram.com/v1/auth/grant");
    expect(seen!.headers.get("authorization")).toBe("Token dg-key");
    expect(seen!.body).toEqual({ ttl_seconds: 120 });
  });

  it("listens for the student's languages, always with the code-switching model, so a switch partway is understood", async () => {
    const app = createApp({ now: () => 1_000_000, log: () => undefined, fetch: async () => json({ access_token: "jwt", expires_in: 120 }) });
    const urlFor = async (query: string) =>
      new URL(SpeechTokenResponseSchema.parse(await (await post(app, `/api/speech/token${query}`, {}, { DEEPGRAM_API_KEY: "k" })).json()).url);
    const listen = async (query: string) => {
      const url = await urlFor(query);
      return [url.searchParams.get("language"), url.searchParams.getAll("language_hint")];
    };
    // English alone also expects Hindi, the language most students switch into (owner, 2026-12-12).
    expect(await listen("?langs=en")).toEqual(["multi", ["en", "hi"]]);
    expect(await listen("?langs=hi")).toEqual(["multi", ["en", "hi"]]);
    // One Indian language, or several: the code-switching model, expecting them and English, students mixing it in.
    for (const lang of ["bn", "mr", "gu", "ta", "te", "kn"]) expect(await listen(`?langs=${lang}`), lang).toEqual(["multi", ["en", lang]]);
    expect(await listen("?langs=ta,hi")).toEqual(["multi", ["en", "hi", "ta"]]);
    expect(await listen("?langs=en,hi")).toEqual(["multi", ["en", "hi"]]);
    // None chosen, or none Rewise knows: every language.
    expect(await listen("")).toEqual(["multi", ["en", "hi", "bn", "mr", "gu", "ta", "te", "kn"]]);
    expect(await listen("?langs=fr")).toEqual(["multi", ["en", "hi", "bn", "mr", "gu", "ta", "te", "kn"]]);
    // A phone from before several languages sends one `lang`.
    expect(await listen("?lang=ta")).toEqual(["multi", ["en", "ta"]]);
    expect(await listen("?lang=hinglish")).toEqual(["multi", ["en", "hi", "bn", "mr", "gu", "ta", "te", "kn"]]);
  });

  it("offers every language Rewise listens in, and no mix of its own (picking several is the mix)", () => {
    expect(Object.keys(SPEAKING_LANGUAGES)).toEqual([...SPOKEN_LANGS]);
  });

  it("gives the grant a 5 s timeout signal and maps a timeout to 502", async () => {
    let signal: AbortSignal | null | undefined;
    const app = createApp({
      log: () => undefined,
      fetch: async (_url, init) => {
        signal = init?.signal;
        throw new DOMException("timed out", "TimeoutError");
      },
    });
    const res = await post(app, "/api/speech/token", {}, { DEEPGRAM_API_KEY: "dg" });
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: "upstream_unavailable", retryable: true });
  });

  it("maps a Deepgram failure to 502 upstream_unavailable", async () => {
    const app = createApp({ fetch: async () => json({ err: 1 }, 403), log: () => undefined });
    const res = await post(app, "/api/speech/token", {}, { DEEPGRAM_API_KEY: "dg" });
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).toMatchObject({ error: "upstream_unavailable", retryable: false });
    expect(JSON.stringify(body)).not.toContain("dg");
  });
});

describe("POST /api/analyse", () => {
  const app = createApp({ fetch: noNetwork, log: () => undefined });
  // mock mode uses the fake LLM with its default delays; keep the test fast by mocking time not needed (<1.5 s)

  it("streams NDJSON that parses line by line and matches the fixture report", async () => {
    const res = await post(app, "/api/analyse", await analyseBody());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const text = await res.text();
    const events = text.trim().split("\n").map((l) => ReportEventSchema.parse(JSON.parse(l)));
    expect(events[0]!.type).toBe("outline");
    const last = events.at(-1)!;
    expect(last.type).toBe("done");
    const expected = await loadJson<Report>("fixtures/reports/g01-photosynthesis.report.json");
    if (last.type === "done") expect(last.report).toEqual({ ...expected, sessionId: "s1" });
  }, 15_000);

  it("rejects invalid JSON and contract violations with 400 bad_request", async () => {
    const bad = await app.request("/api/analyse", { method: "POST", headers: { "content-type": "application/json" }, body: "{nope" }, { FORCE_MOCK: "1" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "bad_request" });
    const res = await post(app, "/api/analyse", { sessionId: "x" });
    expect(res.status).toBe(400);
    expect(ApiErrorSchema.parse(await res.json()).error).toBe("bad_request");
  });

  it("rejects a session longer than the cap plus one minute", async () => {
    const res = await post(app, "/api/analyse", await analyseBody({ durationMs: MAX_SESSION_MS + 60_001 }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "session_too_long" });
    expect((await post(app, "/api/analyse", await analyseBody({ durationMs: MAX_SESSION_MS + 60_000 }))).status).toBe(200);
  }, 15_000);

  it("rejects a transcript over the word cap", async () => {
    const words = Array.from({ length: 12_001 }, () => "word").join(" ");
    const res = await post(app, "/api/analyse", await analyseBody({ segments: [{ id: "s0", seq: 0, text: words, startMs: 0, endMs: 1 }] }));
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: "too_large" });
  });

  it("rejects a body over 2 MB", async () => {
    const res = await post(app, "/api/analyse", await analyseBody({ pad: "x".repeat(2 * 1024 * 1024 + 10) }));
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: "too_large" });
  });
});

describe("POST /api/material", () => {
  const app = createApp({ fetch: noNetwork, log: () => undefined });
  const upload = (file: File | string, level = "class-9") => {
    const form = new FormData();
    form.set("file", file);
    form.set("level", level);
    form.set("sessionId", "s1");
    return app.request("/api/material", { method: "POST", body: form }, { FORCE_MOCK: "1" });
  };
  const pdf = (pages: number, size = 0) =>
    new File(
      ["%PDF-1.4\n" + "/Type /Page\n".repeat(pages) + " ".repeat(size)],
      "elodea-lab-notes.pdf",
      { type: "application/pdf" },
    );

  it("digests a PDF", async () => {
    const res = await upload(pdf(2));
    expect(res.status).toBe(200);
    const { digest } = MaterialResponseSchema.parse(await res.json());
    expect(digest).toMatchObject({ kind: "pdf", pages: 2, fileName: "elodea-lab-notes.pdf" });
    expect(digest.facts.length).toBeGreaterThan(3);
  }, 15_000);

  it("digests an image", async () => {
    const res = await upload(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1])], "notes.png", { type: "image/png" }));
    expect(MaterialResponseSchema.parse(await res.json()).digest.pages).toBeNull();
  }, 15_000);

  it("415 when image bytes do not match the declared type", async () => {
    expect((await upload(new File([new Uint8Array([1, 2, 3, 4])], "a.png", { type: "image/png" }))).status).toBe(415);
    expect((await upload(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "a.jpg", { type: "image/jpeg" }))).status).toBe(415);
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    expect((await upload(new File([webp], "a.webp", { type: "image/webp" }))).status).toBe(200);
  }, 15_000);

  it("reads the real elodea PDF fixture as one page", async () => {
    const raw = await loadText("fixtures/material/elodea-lab-notes.pdf");
    const res = await upload(new File([new TextEncoder().encode(raw)], "elodea-lab-notes.pdf", { type: "application/pdf" }));
    expect(res.status).toBe(200);
    expect(MaterialResponseSchema.parse(await res.json()).digest.pages).toBe(1);
  }, 15_000);

  it("415 for other types, 413 for size and pages, 400 for missing or empty", async () => {
    expect((await upload(new File(["hi"], "a.txt", { type: "text/plain" }))).status).toBe(415);
    expect((await upload(new File(["%PDF"], "a.pdf", { type: "application/pdf" }))).status).toBe(415);
    expect((await upload(pdf(MAX_PDF_PAGES + 1))).status).toBe(413);
    expect((await upload(pdf(MAX_PDF_PAGES))).status).not.toBe(413);
    expect((await upload(pdf(1, MAX_PDF_BYTES))).status).toBe(413);
    expect((await upload(new File([new Uint8Array(4 * 1024 * 1024 + 1)], "big.jpg", { type: "image/jpeg" }))).status).toBe(413);
    expect((await upload(new File([], "e.png", { type: "image/png" }))).status).toBe(400);
    expect((await upload("not a file")).status).toBe(400);
    expect((await upload(pdf(1), "class-99")).status).toBe(400);
    const res = await app.request("/api/material", { method: "POST", body: "plain" }, { FORCE_MOCK: "1" });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/resource", () => {
  const app = createApp({ fetch: noNetwork, log: () => undefined });

  it("streams the fixture exam answer as text/plain", async () => {
    const report = await loadJson<Report>("fixtures/reports/g01-photosynthesis.report.json");
    const res = await post(app, "/api/resource", {
      kind: "exam-answer",
      topic: report.topics[0],
      level: "class-10",
      transcript: "Photosynthesis mein plant sunlight use karke",
      material: null,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(await res.text()).toBe(await loadText("fixtures/resources/g01-exam-answer.txt"));
  }, 15_000);

  it("400 on a bad body", async () => {
    const res = await post(app, "/api/resource", { kind: "nope" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "bad_request" });
  });
});

describe("POST /api/memory/learn", () => {
  const app = createApp({ fetch: noNetwork, log: () => undefined });

  it("returns what fixture 1 shows about the student, stores nothing, and refuses a bad body", async () => {
    const report = await loadJson<Report>("fixtures/reports/g01-photosynthesis.report.json");
    const { segments } = await analyseBody();
    const res = await post(app, "/api/memory/learn", { level: "class-10", segments, report, memories: [] });
    expect(res.status).toBe(200);
    const body = LearnMemoryResponseSchema.parse(await res.json());
    expect(body.observations.map((o) => o.kind)).toEqual(["explaining", "mixups"]);
    expect(body.outdated).toEqual([]);

    const bad = await post(app, "/api/memory/learn", { level: "class-10", segments, report, memories: [{ id: "x", kind: "nope", text: "t", source: "learned" }] });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "bad_request" });
  }, 15_000);
});

describe("per-IP rate limits", () => {
  /** A fake Workers rate limiter: records keys, answers from `allow`. */
  const limiter = (allow: boolean | "throw") => {
    const keys: string[] = [];
    const binding = {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        if (allow === "throw") throw new Error("limiter down");
        return { success: allow };
      },
    } as unknown as RateLimit;
    return { keys, binding };
  };
  const ip = { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" };
  const live: Env = { AI: fakeAi, DEEPGRAM_API_KEY: "d" };

  it("a blocked IP gets a 429 rate_limited JSON error on every spending route, before any upstream call", async () => {
    const calls: string[] = [];
    const app = createApp({ fetch: async (u) => (calls.push(String(u)), json({})), log: () => undefined });
    const llm = limiter(false);
    const speech = limiter(false);
    const env: Env = { ...live, LLM_RATE_LIMIT: llm.binding, SPEECH_RATE_LIMIT: speech.binding };
    for (const path of ["/api/analyse", "/api/material/link", "/api/resource", "/api/speech/token"]) {
      const res = await app.request(path, { method: "POST", headers: ip, body: "{}" }, env);
      expect(res.status).toBe(429);
      expect(ApiErrorSchema.parse(await res.json())).toEqual({ error: "rate_limited", message: "Too many requests. Wait a minute and try again.", retryable: true });
    }
    const material = await app.request("/api/material", { method: "POST", headers: { "cf-connecting-ip": "203.0.113.7" }, body: new FormData() }, env);
    expect(material.status).toBe(429);
    expect(llm.keys).toEqual(Array(4).fill("203.0.113.7"));
    expect(speech.keys).toEqual(["203.0.113.7"]);
    expect(calls).toEqual([]);
  });

  it("another website's page cannot spend the credit: cross-site requests to the spending routes are refused (F4, F11)", async () => {
    const calls: string[] = [];
    const app = createApp({ fetch: async (u) => (calls.push(String(u)), json({})), log: () => undefined });
    const crossSite: Array<Record<string, string>> = [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }];
    for (const headers of crossSite) {
      for (const path of ["/api/analyse", "/api/material/link", "/api/resource", "/api/speech/token", "/api/tutor", "/api/practice/check"]) {
        const res = await app.request(`http://rewise.test${path}`, { method: "POST", headers: { ...ip, ...headers }, body: "{}" }, live);
        expect(res.status, path).toBe(403);
        expect(ApiErrorSchema.parse(await res.json()).error).toBe("forbidden");
      }
    }
    // Rewise's own page (same origin) is let through to the route.
    const own = await app.request("http://rewise.test/api/analyse", { method: "POST", headers: { ...ip, origin: "http://rewise.test", "sec-fetch-site": "same-origin" }, body: "{}" }, live);
    expect(own.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("practice checks have their own limit, apart from the analysis routes'", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    const llm = limiter(false);
    const practice = limiter(true);
    const env: Env = { ...live, LLM_RATE_LIMIT: llm.binding, PRACTICE_RATE_LIMIT: practice.binding };
    const open = await app.request("/api/practice/check", { method: "POST", headers: ip, body: "{}" }, env);
    expect(open.status).toBe(400); // past the limit, refused by the contract
    expect(practice.keys).toEqual(["203.0.113.7"]);
    expect(llm.keys).toEqual([]);
    const shut = await app.request("/api/practice/check", { method: "POST", headers: ip, body: "{}" }, { ...env, PRACTICE_RATE_LIMIT: limiter(false).binding });
    expect(shut.status).toBe(429);
  });

  it("Talk it through has its own limit, apart from the analysis routes'", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    const llm = limiter(false);
    const tutor = limiter(true);
    const env: Env = { ...live, LLM_RATE_LIMIT: llm.binding, TUTOR_RATE_LIMIT: tutor.binding };
    const open = await app.request("/api/tutor", { method: "POST", headers: ip, body: "{}" }, env);
    expect(open.status).toBe(400); // past the limit, refused by the contract
    expect(tutor.keys).toEqual(["203.0.113.7"]);
    expect(llm.keys).toEqual([]);
    const shut = await app.request("/api/tutor", { method: "POST", headers: ip, body: "{}" }, { ...env, TUTOR_RATE_LIMIT: limiter(false).binding });
    expect(shut.status).toBe(429);
  });

  it("an IPv6 visitor's whole /64 is one bucket: a new address in it is no way around the limit", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    const llm = limiter(true);
    for (const address of ["2405:201:8005:6c1a::1", "2405:201:8005:6c1a:9f3:1:2:3", "2405:201:8005:6c1b::1"]) {
      await app.request("/api/analyse", { method: "POST", headers: { ...ip, "cf-connecting-ip": address }, body: "{" }, { ...live, LLM_RATE_LIMIT: llm.binding });
    }
    expect(llm.keys).toEqual(["2405:201:8005:6c1a::/64", "2405:201:8005:6c1a::/64", "2405:201:8005:6c1b::/64"]);
  });

  it("an allowed IP goes through to the route", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    const res = await app.request("/api/analyse", { method: "POST", headers: ip, body: "{" }, { FORCE_MOCK: "0", LLM_RATE_LIMIT: limiter(true).binding });
    expect(res.status).toBe(400);
  });

  it("mock mode is never limited, and a failing limiter lets the request through", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    const blocked = limiter(false);
    const mock = await app.request("/api/analyse", { method: "POST", headers: ip, body: "{" }, { FORCE_MOCK: "1", LLM_RATE_LIMIT: blocked.binding });
    expect(mock.status).toBe(400);
    expect(blocked.keys).toEqual([]);
    const down = await app.request("/api/analyse", { method: "POST", headers: ip, body: "{" }, { LLM_RATE_LIMIT: limiter("throw").binding });
    expect(down.status).toBe(400);
  });

  it("health and config are not limited", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    const blocked = limiter(false);
    const env: Env = { LLM_RATE_LIMIT: blocked.binding, SPEECH_RATE_LIMIT: blocked.binding };
    expect((await app.request("/api/health", {}, env)).status).toBe(200);
    expect((await app.request("/api/config", {}, env)).status).toBe(200);
    expect(blocked.keys).toEqual([]);
  });
});

describe("recap voice", () => {
  const paragraphs = [["Chalo, recap.", "Ye core idea hai."]];

  it("there is no server audio route: the phone makes the voice", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    expect((await post(app, "/api/recap/audio", { lang: "hi", paragraphs })).status).toBe(404);
  });

  it("refuses malformed and oversized recaps", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    expect((await post(app, "/api/recap/speech", { paragraphs: [] })).status).toBe(400);
    const long = Array.from({ length: 20 }, () => Array.from({ length: 2 }, () => "a".repeat(300)));
    expect((await post(app, "/api/recap/speech", { paragraphs: long })).status).toBe(413);
  });

  it("speech in mock mode returns the sentences unchanged with the Hindi voice language", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    const res = await post(app, "/api/recap/speech", { paragraphs });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ lang: "hi", paragraphs });
  });
});

describe("practice", () => {
  const check = { level: "class-10", topic: "Photosynthesis", type: "short", question: "Name the gas plants take in.", modelAnswer: "Carbon dioxide." };

  it("checks a written answer in mock mode, and refuses a malformed one", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    expect((await post(app, "/api/practice/check", { ...check, answer: "" })).status).toBe(400);
    expect((await post(app, "/api/practice/check", { ...check, type: "essay", answer: "x" })).status).toBe(400);
    const right = await post(app, "/api/practice/check", { ...check, answer: "carbon dioxide" });
    expect(right.status).toBe(200);
    expect(await right.json()).toMatchObject({ verdict: "correct" });
    const wrong = await (await post(app, "/api/practice/check", { ...check, answer: "oxygen" })).json();
    expect(wrong).toMatchObject({ verdict: "wrong" });
  });

  it("writes only the asked-for kinds of question, tagged", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    const report = await loadJson<Report>("fixtures/reports/g01-photosynthesis.report.json");
    const res = await post(app, "/api/resource", {
      kind: "practice",
      topic: report.topics[0],
      types: ["mcq", "fill-blank"],
      level: "class-10",
      transcript: "",
      material: null,
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toMatch(/^1\. \[MCQ\]/);
    expect(text).toMatch(/^2\. \[FILL\]/m);
    expect(text).not.toMatch(/\[(SHORT|LONG|TRUE-FALSE)\]/);
  });
});

describe("POST /api/tutor (Talk it through)", () => {
  const app = createApp({ fetch: noNetwork, log: () => undefined });
  const lines = async (res: Response) =>
    (await res.text())
      .split("\n")
      .filter(Boolean)
      .map((l) => TutorEventSchema.parse(JSON.parse(l)));
  const body = async (over: Record<string, unknown> = {}) => ({
    level: "class-10",
    report: await loadJson<Report>("fixtures/reports/g01-photosynthesis.report.json"),
    transcript: "Photosynthesis mein plant sunlight use karke glucose banata hai.",
    material: null,
    turns: [],
    ...over,
  });

  it("mock mode: the opening streams as NDJSON, voice first and done last", async () => {
    const res = await post(app, "/api/tutor", await body());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const events = await lines(res);
    expect(events[0]?.type).toBe("voice");
    expect(events.at(-1)).toEqual({ type: "done" });
    expect(events.filter((e) => e.type === "sentence").length).toBeGreaterThan(0);
  });

  it("answers the student's last turn", async () => {
    const events = await lines(await post(app, "/api/tutor", await body({ turns: [{ role: "tutor", text: "Hi." }, { role: "student", text: "Why green?" }] })));
    const said = events.flatMap((e) => (e.type === "sentence" ? [e.text] : [])).join(" ");
    expect(said).toContain("Why green?");
  });

  it("refuses a conversation that does not end on the student, a bad body and a non-JSON request", async () => {
    expect((await post(app, "/api/tutor", await body({ turns: [{ role: "student", text: "a" }, { role: "tutor", text: "b" }] }))).status).toBe(400);
    expect((await post(app, "/api/tutor", await body({ turns: [{ role: "student", text: "" }] }))).status).toBe(400);
    expect((await post(app, "/api/tutor", { level: "class-10" })).status).toBe(400);
    const text = await app.request("/api/tutor", { method: "POST", headers: { "content-type": "text/plain" }, body: "hi" }, { FORCE_MOCK: "1" });
    expect(text.status).toBe(415);
  });
});

describe("POST /api/talk/live (Talk it through, live voice)", () => {
  const body = async (over: Record<string, unknown> = {}) => ({
    level: "class-10",
    report: await loadJson<Report>("fixtures/reports/g01-photosynthesis.report.json"),
    transcript: "Photosynthesis mein plant sunlight use karke glucose banata hai.",
    material: null,
    turns: [],
    ...over,
  });
  const live: Env = { GEMINI_API_KEY: "gk-test" };

  it("config says live only with a Gemini key, and never under FORCE_MOCK", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    const talk = async (env: Env) => ConfigResponseSchema.parse(await (await app.request("/api/config", {}, env)).json()).talk;
    expect(await talk({})).toBe("classic");
    expect(await talk({ GEMINI_API_KEY: "your_gemini_api_key_here" })).toBe("classic");
    expect(await talk(live)).toBe("live");
    expect(await talk({ ...live, FORCE_MOCK: "1" })).toBe("classic");
  });

  it("503 not_configured without a key: the phone uses the classic conversation", async () => {
    const app = createApp({ fetch: noNetwork, log: () => undefined });
    const res = await post(app, "/api/talk/live", await body(), {});
    expect(res.status).toBe(503);
    expect(ApiErrorSchema.parse(await res.json()).error).toBe("not_configured");
  });

  it("mints a one-use token locked to the model, an Indian-accented voice and the tutor's instructions", async () => {
    const sent: Array<{ url: string; init: RequestInit }> = [];
    const app = createApp({
      fetch: async (u, init) => (sent.push({ url: String(u), init: init ?? {} }), json({ name: "auth_tokens/abc 1" })),
      log: () => undefined,
    });
    const res = await post(app, "/api/talk/live", await body(), live);
    expect(res.status).toBe(200);
    const grant = LiveTalkResponseSchema.parse(await res.json());
    expect(grant.url).toBe(
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=auth_tokens%2Fabc%201",
    );
    expect(grant.model).toBe("models/gemini-4-live");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/auth_tokens");
    expect(new Headers(sent[0]!.init.headers).get("x-goog-api-key")).toBe("gk-test");
    const token = JSON.parse(String(sent[0]!.init.body));
    expect(token.uses).toBe(1);
    const setup = token.bidiGenerateContentSetup;
    expect(setup.model).toBe("models/gemini-4-live");
    expect(setup.generationConfig).toMatchObject({ responseModalities: ["AUDIO"], speechConfig: { languageCode: expect.stringMatching(/-IN$/) } });
    expect(setup.inputAudioTranscription).toEqual({});
    expect(setup.outputAudioTranscription).toEqual({});
    const instruction: string = setup.systemInstruction.parts[0].text;
    // The report and the opening are in it; nothing about writing for a separate voice.
    expect(instruction).toContain("Photosynthesis");
    expect(instruction).toContain("[begin]");
    expect(instruction).toContain("Indian English accent");
    expect(instruction).not.toContain("Output plain text only");
  });

  it("carries on a saved conversation without opening again, whoever spoke last", async () => {
    let setup: { systemInstruction: { parts: Array<{ text: string }> } } | null = null;
    const app = createApp({
      fetch: async (_u, init) => ((setup = JSON.parse(String(init?.body)).bidiGenerateContentSetup), json({ name: "t" })),
      log: () => undefined,
    });
    const turns = [
      { role: "tutor", text: "Shall we start with chlorophyll?" },
      { role: "student", text: "Haan, chlorophyll green kyun hai?" },
      { role: "tutor", text: "It reflects green light." },
    ];
    expect((await post(app, "/api/talk/live", await body({ turns }), live)).status).toBe(200);
    const text = setup!.systemInstruction.parts[0]!.text;
    expect(text).toContain("chlorophyll green kyun hai");
    expect(text).toContain("Do not greet them again");
    expect(text).not.toContain("[begin]");
  });

  it("Google refusing the token is a retryable error; its rate limit says so", async () => {
    const refused = createApp({ fetch: async () => json({ error: {} }, 500), log: () => undefined });
    const res = await post(refused, "/api/talk/live", await body(), live);
    expect(res.status).toBe(502);
    expect(ApiErrorSchema.parse(await res.json()).retryable).toBe(true);
    const busy = createApp({ fetch: async () => json({ error: {} }, 429), log: () => undefined });
    expect((await post(busy, "/api/talk/live", await body(), live)).status).toBe(429);
  });
});
