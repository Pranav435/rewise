import { describe, expect, it } from "vitest";
import {
  AccountSessionSchema,
  AuthProvidersResponseSchema,
  SyncedReportListSchema,
  type SyncedReport,
} from "@shared/account";
import { ApiErrorSchema } from "@shared/api";
import { SyllabusResponseSchema } from "@shared/syllabus";
import type { Report } from "@shared/report";
import { createApp as createRealApp, type AppOptions } from "../app";
import type { Env } from "../env";
import { curriculumPrompt } from "../syllabus/context";
import { mockSyllabus } from "../syllabus/fixtures";
import { hashPassword, verifyPassword } from "./crypto";
import { createMemoryStore, readLanguages, type AccountStore } from "./store";

/** Mock mode without its simulated model latency: these tests check what is sent, not how it is paced. */
const createApp = (options: AppOptions = {}) => createRealApp({ fakeLlmDelayMs: 0, ...options });

const ORIGIN = "http://localhost";
const MOCK: Env = { FORCE_MOCK: "1" };

function setup(over: { store?: AccountStore; fetch?: typeof fetch; now?: () => number } = {}) {
  const store = over.store ?? createMemoryStore();
  const app = createApp({
    accountStore: store,
    fetch:
      over.fetch ??
      (async () => {
        throw new Error("network is not allowed in tests");
      }),
    log: () => undefined,
    ...(over.now ? { now: over.now } : {}),
  });
  return { app, store };
}

/** A tiny cookie jar: keeps rw_session across requests like a browser would. */
function client(app: ReturnType<typeof createApp>, env: Env = MOCK) {
  let cookie = "";
  const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(
      `${ORIGIN}${path}`,
      {
        method,
        headers: {
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(cookie ? { cookie } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      },
      env,
    );
    const set = res.headers.get("set-cookie");
    if (set) {
      const m = /rw_session=([^;]*)/.exec(set);
      if (m) cookie = m[1] ? `rw_session=${m[1]}` : "";
    }
    return res;
  };
  return { send, cookie: () => cookie, setCookie: (c: string) => (cookie = c) };
}

const report = (sessionId: string): Report => ({
  sessionId,
  status: "complete",
  level: "class-10",
  durationMs: 60_000,
  topics: [],
  doubts: [],
  gaps: [],
  createdAt: 1,
} as unknown as Report);

describe("passwords", () => {
  it("hash and verify round-trip; a wrong or tampered hash fails", async () => {
    const stored = await hashPassword("correct horse battery");
    expect(stored).toMatch(/^pbkdf2-sha256\$100000\$/);
    expect(await verifyPassword("correct horse battery", stored)).toBe(true);
    expect(await verifyPassword("wrong", stored)).toBe(false);
    expect(await verifyPassword("correct horse battery", stored.replace("$100000$", "$200000$"))).toBe(false);
    expect(await verifyPassword("x", "plain")).toBe(false);
  });
});

describe("sign-up, sign-in, sign-out", () => {
  it("sign-up starts a session; the session route then knows the user", async () => {
    const { app } = setup();
    const c = client(app);
    const res = await c.send("POST", "/api/auth/signup", { name: "Asha", email: "Asha@Example.com ", password: "longenough" });
    expect(res.status).toBe(200);
    const set = res.headers.get("set-cookie") ?? "";
    expect(set).toMatch(/rw_session=/);
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Lax/i);
    const session = AccountSessionSchema.parse(((await res.json()) as { session: unknown }).session);
    expect(session.user).toMatchObject({ email: "asha@example.com", name: "Asha", methods: ["password"] });

    const me = (await (await c.send("GET", "/api/auth/session")).json()) as { session: unknown };
    expect(AccountSessionSchema.parse(me.session).user.email).toBe("asha@example.com");
  });

  it("refuses a short password, a taken email, and tells a wrong password apart from nothing", async () => {
    const { app } = setup();
    const c = client(app);
    expect((await c.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "short" })).status).toBe(400);
    expect((await c.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" })).status).toBe(200);
    const again = await client(app).send("POST", "/api/auth/signup", { name: "B", email: "A@B.CO", password: "longenough2" });
    expect(again.status).toBe(409);
    expect(ApiErrorSchema.parse(await again.json()).error).toBe("conflict");

    const other = client(app);
    const wrong = await other.send("POST", "/api/auth/login", { email: "a@b.co", password: "nope-nope" });
    const nobody = await other.send("POST", "/api/auth/login", { email: "nobody@b.co", password: "nope-nope" });
    expect(wrong.status).toBe(401);
    expect(nobody.status).toBe(401);
    expect((await wrong.json()) as unknown).toEqual(await nobody.json());
    expect((await other.send("POST", "/api/auth/login", { email: "a@b.co", password: "longenough" })).status).toBe(200);
  });

  it("sign-out ends the session on the server too", async () => {
    const { app } = setup();
    const c = client(app);
    await c.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    const token = c.cookie();
    expect((await c.send("POST", "/api/auth/logout", {})).status).toBe(200);
    const replay = client(app);
    replay.setCookie(token);
    expect(((await (await replay.send("GET", "/api/auth/session")).json()) as { session: unknown }).session).toBeNull();
  });

  it("an expired session is signed out", async () => {
    let t = 1_000;
    const { app } = setup({ now: () => t });
    const c = client(app);
    await c.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    t += 31 * 24 * 60 * 60 * 1000;
    expect(((await (await c.send("GET", "/api/auth/session")).json()) as { session: unknown }).session).toBeNull();
  });

  it("refuses cross-site writes and non-JSON bodies", async () => {
    const { app } = setup();
    const c = client(app);
    const foreign = await c.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" }, { origin: "https://evil.example" });
    expect(foreign.status).toBe(403);
    const form = await app.request(`${ORIGIN}/api/auth/login`, { method: "POST", headers: { "content-type": "text/plain" }, body: "x" }, MOCK);
    expect(form.status).toBe(415);
  });

  it("without a database, sign-in is off and says so", async () => {
    const app = createApp({ log: () => undefined });
    const providers = AuthProvidersResponseSchema.parse(await (await app.request(`${ORIGIN}/api/auth/providers`, {}, MOCK)).json());
    expect(providers).toEqual({ email: false, google: false });
    const res = await client(app).send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    expect(res.status).toBe(503);
    expect(ApiErrorSchema.parse(await res.json()).error).toBe("not_configured");
  });
});

describe("sign-in rate limit", () => {
  it("counts an IPv6 visitor's whole /64 as one, and a blocked one gets 429 before any password is checked", async () => {
    const keys: string[] = [];
    let allow = true;
    const AUTH_RATE_LIMIT = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: allow }) } as unknown as RateLimit;
    const { app } = setup();
    const c = client(app, { FORCE_MOCK: "0", AUTH_RATE_LIMIT });
    const login = (address: string) =>
      c.send("POST", "/api/auth/login", { email: "a@b.co", password: "longenough" }, { "cf-connecting-ip": address });
    expect((await login("2405:201:8005:6c1a::1")).status).toBe(401);
    allow = false;
    const blocked = await login("2405:201:8005:6c1a::beef");
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: "rate_limited", retryable: true });
    expect(keys).toEqual(["2405:201:8005:6c1a::/64", "2405:201:8005:6c1a::/64"]);
  });
});

describe("profile, password, account", () => {
  it("saves the study profile and name; rejects unknown boards", async () => {
    const { app } = setup();
    const c = client(app);
    await c.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    const res = await c.send("PUT", "/api/profile", { name: "Asha K", board: "state-mh", level: "class-9", speakingLanguages: ["mr", "en", "mr"] });
    const session = AccountSessionSchema.parse(((await res.json()) as { session: unknown }).session);
    expect(session.user.name).toBe("Asha K");
    // Each language once, in the order Rewise lists them.
    expect(session.profile).toEqual({ board: "state-mh", level: "class-9", speakingLanguages: ["en", "mr"], school: null });
    expect((await c.send("PUT", "/api/profile", { board: "hogwarts" })).status).toBe(400);
    expect((await c.send("PUT", "/api/profile", { speakingLanguages: ["fr"] })).status).toBe(400);
    expect((await client(app).send("PUT", "/api/profile", { board: "cbse" })).status).toBe(401);
  });

  it("a phone from before several languages still works: its one language is saved as the list, and it gets one back", async () => {
    const { app } = setup();
    const c = client(app);
    await c.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    const old = async (body: unknown) => ((await (await c.send("PUT", "/api/profile", body)).json()) as { session: { profile: Record<string, unknown> } }).session.profile;
    expect(await old({ speakingLanguage: "ta" })).toMatchObject({ speakingLanguages: ["ta"], speakingLanguage: "ta" });
    expect(await old({ speakingLanguage: "hinglish" })).toMatchObject({ speakingLanguages: [], speakingLanguage: null });
    // Several languages read, on an older phone, as the mix.
    expect(await old({ speakingLanguages: ["hi", "ta"] })).toMatchObject({ speakingLanguage: "hinglish" });
  });

  it("languages kept in the database: a list, or a value from before several languages", () => {
    expect(readLanguages(null)).toEqual([]);
    expect(readLanguages('["ta","en","xx"]')).toEqual(["en", "ta"]);
    expect(readLanguages("hi")).toEqual(["hi"]);
    expect(readLanguages("hinglish")).toEqual([]);
    expect(readLanguages("[broken")).toEqual([]);
  });

  it("a password change needs the current one and signs out other devices", async () => {
    const { app } = setup();
    const phone = client(app);
    await phone.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    const laptop = client(app);
    await laptop.send("POST", "/api/auth/login", { email: "a@b.co", password: "longenough" });
    expect((await phone.send("POST", "/api/auth/password", { current: "wrong", next: "newpassword" })).status).toBe(401);
    expect((await phone.send("POST", "/api/auth/password", { current: "longenough", next: "newpassword" })).status).toBe(200);
    expect(((await (await laptop.send("GET", "/api/auth/session")).json()) as { session: unknown }).session).toBeNull();
    expect(((await (await phone.send("GET", "/api/auth/session")).json()) as { session: unknown }).session).not.toBeNull();
    expect((await client(app).send("POST", "/api/auth/login", { email: "a@b.co", password: "newpassword" })).status).toBe(200);
  });

  it("deleting the account removes everything kept for it", async () => {
    const { app, store } = setup();
    const c = client(app);
    const res = await c.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    const id = AccountSessionSchema.parse(((await res.json()) as { session: unknown }).session).user.id;
    const synced: SyncedReport = { sessionId: "s1", startedAt: 1, durationMs: 60_000, level: "class-10", title: "T", updatedAt: 2, report: report("s1") };
    await store.putReport(id, synced);
    expect((await c.send("DELETE", "/api/account")).status).toBe(200);
    expect(await store.findUserById(id)).toBeNull();
    expect(await store.listReports(id)).toEqual([]);
    expect((await client(app).send("POST", "/api/auth/login", { email: "a@b.co", password: "longenough" })).status).toBe(401);
  });
});

describe("sync", () => {
  it("keeps reports per account: put, list, get, delete; never another account's", async () => {
    const { app } = setup();
    const a = client(app);
    await a.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    const synced: SyncedReport = { sessionId: "s1", startedAt: 5, durationMs: 60_000, level: "class-10", title: "Photosynthesis", updatedAt: 6, report: report("s1") };
    expect((await a.send("PUT", "/api/sync/reports/s1", synced)).status).toBe(200);
    expect((await a.send("PUT", "/api/sync/reports/s2", synced)).status).toBe(400);
    const list = SyncedReportListSchema.parse(await (await a.send("GET", "/api/sync/reports")).json());
    expect(list.reports.map((r) => r.title)).toEqual(["Photosynthesis"]);
    expect(((await (await a.send("GET", "/api/sync/reports/s1")).json()) as SyncedReport).report.sessionId).toBe("s1");

    const b = client(app);
    await b.send("POST", "/api/auth/signup", { name: "B", email: "b@b.co", password: "longenough" });
    expect((await b.send("GET", "/api/sync/reports/s1")).status).toBe(404);
    expect(SyncedReportListSchema.parse(await (await b.send("GET", "/api/sync/reports")).json()).reports).toEqual([]);

    expect((await a.send("DELETE", "/api/sync/reports/s1")).status).toBe(200);
    expect(SyncedReportListSchema.parse(await (await a.send("GET", "/api/sync/reports")).json()).reports).toEqual([]);
    expect((await client(app).send("GET", "/api/sync/reports")).status).toBe(401);
  });

  it("study tools: kept per session and account, the newer of each tool wins, deleted with the report", async () => {
    const { app } = setup();
    const a = client(app);
    await a.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    type Kept = { tools: { sessionId: string; tools: { key: string; text: string; madeAt: number }[] } | null };
    const read = async (c: ReturnType<typeof client>, id: string) => ((await (await c.send("GET", `/api/sync/tools/${id}`)).json()) as Kept).tools;
    const tool = (key: string, text: string, madeAt: number) => ({ key, kind: key === "recap" ? "recap" : "exam-answer", text, madeAt });

    expect(await read(a, "s1")).toBeNull();
    const first = { sessionId: "s1", tools: [tool("recap", "Old recap", 10), tool("exam-answer:t1", "Answer", 11)], updatedAt: 11 };
    expect((await a.send("PUT", "/api/sync/tools/s1", first)).status).toBe(200);
    // Another phone, which never saw the answer, makes a new recap: the answer stays and the recap is replaced.
    expect((await a.send("PUT", "/api/sync/tools/s1", { sessionId: "s1", tools: [tool("recap", "New recap", 20)], updatedAt: 20 })).status).toBe(200);
    // A phone with the old recap sends its copy: it never takes back the newer one.
    await a.send("PUT", "/api/sync/tools/s1", first);
    const kept = await read(a, "s1");
    expect(Object.fromEntries(kept!.tools.map((t) => [t.key, t.text]))).toEqual({ recap: "New recap", "exam-answer:t1": "Answer" });

    expect((await a.send("PUT", "/api/sync/tools/s2", first)).status).toBe(400);
    expect((await a.send("PUT", "/api/sync/tools/s1", { sessionId: "s1", tools: [{ key: "recap", kind: "recap", text: "", madeAt: 1 }], updatedAt: 1 })).status).toBe(400);

    const b = client(app);
    await b.send("POST", "/api/auth/signup", { name: "B", email: "b@b.co", password: "longenough" });
    expect(await read(b, "s1")).toBeNull();

    expect((await a.send("DELETE", "/api/sync/reports/s1")).status).toBe(200);
    expect(await read(a, "s1")).toBeNull();
    expect((await client(app).send("GET", "/api/sync/tools/s1")).status).toBe(401);
  });

  it("memory: the newer copy wins", async () => {
    const { app } = setup();
    const c = client(app);
    await c.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    const newer = { memories: [], prefs: { enabled: true }, updatedAt: 20 };
    const older = { memories: [], prefs: { enabled: false }, updatedAt: 10 };
    expect(((await (await c.send("PUT", "/api/sync/memory", newer)).json()) as { memory: { updatedAt: number } }).memory.updatedAt).toBe(20);
    expect(((await (await c.send("PUT", "/api/sync/memory", older)).json()) as { memory: { updatedAt: number } }).memory.updatedAt).toBe(20);
    expect(((await (await c.send("GET", "/api/sync/memory")).json()) as { memory: { prefs: { enabled: boolean } } }).memory.prefs.enabled).toBe(true);
  });

  it("library: how the sessions are organised follows the account; the newer copy wins; never another account's", async () => {
    const { app } = setup();
    const c = client(app);
    await c.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    expect(((await (await c.send("GET", "/api/sync/library")).json()) as { library: unknown }).library).toBeNull();

    const newer = { categories: [{ id: "c1", name: "Physics", createdAt: 1 }], placements: { s1: "c1" }, pinned: { s2: 3 }, names: { s1: "Before the test" }, updatedAt: 20 };
    const older = { ...newer, categories: [], placements: {}, updatedAt: 10 };
    expect(((await (await c.send("PUT", "/api/sync/library", newer)).json()) as { library: { updatedAt: number } }).library.updatedAt).toBe(20);
    expect(((await (await c.send("PUT", "/api/sync/library", older)).json()) as { library: { updatedAt: number } }).library.updatedAt).toBe(20);
    expect(((await (await c.send("GET", "/api/sync/library")).json()) as { library: unknown }).library).toEqual(newer);

    // A broken document is refused: a nameless category, a name too long for a session.
    expect((await c.send("PUT", "/api/sync/library", { ...newer, categories: [{ id: "c1", name: " ", createdAt: 1 }], updatedAt: 30 })).status).toBe(400);
    expect((await c.send("PUT", "/api/sync/library", { ...newer, names: { s1: "x".repeat(81) }, updatedAt: 30 })).status).toBe(400);

    const b = client(app);
    await b.send("POST", "/api/auth/signup", { name: "B", email: "b@b.co", password: "longenough" });
    expect(((await (await b.send("GET", "/api/sync/library")).json()) as { library: unknown }).library).toBeNull();
    expect((await client(app).send("GET", "/api/sync/library")).status).toBe(401);
    expect((await client(app).send("PUT", "/api/sync/library", newer)).status).toBe(401);
  });

  it("deleting the account removes its library too", async () => {
    const { app, store } = setup();
    const c = client(app);
    const res = await c.send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    const id = AccountSessionSchema.parse(((await res.json()) as { session: unknown }).session).user.id;
    await c.send("PUT", "/api/sync/library", { categories: [], placements: {}, pinned: { s1: 1 }, names: {}, updatedAt: 1 });
    expect(await store.getLibrary(id)).not.toBeNull();
    expect((await c.send("DELETE", "/api/account")).status).toBe(200);
    expect(await store.getLibrary(id)).toBeNull();
  });
});

describe("Google", () => {
  const KEYS: Env = {
    FORCE_MOCK: "1",
    GOOGLE_CLIENT_ID: "gid",
    GOOGLE_CLIENT_SECRET: "gsecret",
  };

  function provider(identity: Record<string, unknown>, calls: string[] = []): typeof fetch {
    return async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.includes("token")) return new Response(JSON.stringify({ access_token: "at" }), { headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify(identity), { headers: { "content-type": "application/json" } });
    };
  }

  async function signInWith(app: ReturnType<typeof createApp>, name: "google") {
    const start = await app.request(`${ORIGIN}/api/auth/oauth/${name}/start`, {}, KEYS);
    expect(start.status).toBe(302);
    const to = new URL(start.headers.get("location")!);
    const oauthCookie = /rw_oauth=([^;]+)/.exec(start.headers.get("set-cookie") ?? "")![1]!;
    const state = to.searchParams.get("state")!;
    const callback = await app.request(
      `${ORIGIN}/api/auth/oauth/${name}/callback?code=abc&state=${state}`,
      { headers: { cookie: `rw_oauth=${oauthCookie}` } },
      KEYS,
    );
    return { to, callback };
  }

  it("is offered only when its keys are set; there is no other provider", async () => {
    const { app } = setup();
    const res = await app.request(`${ORIGIN}/api/auth/providers`, {}, KEYS);
    expect(await res.json()).toEqual({ email: true, google: true });
    const gone = await app.request(`${ORIGIN}/api/auth/oauth/microsoft/start`, {}, KEYS);
    expect(gone.headers.get("location")).toBe("/?signin=error");
    const off = await app.request(`${ORIGIN}/api/auth/oauth/google/start`, {}, MOCK);
    expect(off.headers.get("location")).toBe("/?signin=unavailable");
  });

  it("Google: PKCE + state, then a new account and a session", async () => {
    const calls: string[] = [];
    const { app, store } = setup({ fetch: provider({ sub: "g-1", email: "Ravi@Gmail.com", email_verified: true, name: "Ravi" }, calls) });
    const { to, callback } = await signInWith(app, "google");
    expect(to.origin + to.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    expect(to.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/oauth/google/callback`);
    expect(callback.headers.get("location")).toBe("/?signin=ok");
    expect(callback.headers.get("set-cookie")).toMatch(/rw_session=/);
    expect(calls.some((c) => c.startsWith("POST https://oauth2.googleapis.com/token"))).toBe(true);
    const user = await store.findUserByEmail("ravi@gmail.com");
    expect(user?.name).toBe("Ravi");
    expect(await store.listOAuth(user!.id)).toEqual(["google"]);
  });

  it("a verified Google email joins the existing password account, and whoever set that password is locked out", async () => {
    const { app, store } = setup({ fetch: provider({ sub: "g-2", email: "a@b.co", email_verified: true, name: "A" }) });
    // Email sign-up proves nothing: this could be someone else who registered the owner's address first.
    const squatter = client(app);
    await squatter.send("POST", "/api/auth/signup", { name: "M", email: "a@b.co", password: "longenough" });
    const { callback } = await signInWith(app, "google");
    expect(callback.headers.get("location")).toBe("/?signin=ok");
    const user = await store.findUserByEmail("a@b.co");
    expect(await store.listOAuth(user!.id)).toEqual(["google"]);
    expect(user).toMatchObject({ emailVerified: true, passwordHash: null });
    expect(await (await squatter.send("GET", "/api/auth/session")).json()).toEqual({ session: null });
    const login = await client(app).send("POST", "/api/auth/login", { email: "a@b.co", password: "longenough" });
    expect(login.status).toBe(401);
  });

  it("an unverified Google email never takes over an existing account", async () => {
    const { app, store } = setup({ fetch: provider({ sub: "g-9", email: "a@b.co", email_verified: false, name: "Mallory" }) });
    await client(app).send("POST", "/api/auth/signup", { name: "A", email: "a@b.co", password: "longenough" });
    const { callback } = await signInWith(app, "google");
    expect(callback.headers.get("location")).toBe("/?signin=email-in-use");
    expect(await store.listOAuth((await store.findUserByEmail("a@b.co"))!.id)).toEqual([]);
  });

  it("a callback with the wrong state or no cookie signs no one in", async () => {
    const { app } = setup({ fetch: provider({ sub: "g-3", email: "x@y.co", email_verified: true }) });
    const res = await app.request(`${ORIGIN}/api/auth/oauth/google/callback?code=abc&state=forged`, {}, KEYS);
    expect(res.headers.get("location")).toBe("/?signin=error");
    expect(res.headers.get("set-cookie") ?? "").not.toMatch(/rw_session=[^;]/);
  });
});

describe("syllabus", () => {
  it("mock mode answers CBSE Class 10 from fixtures and says which boards have no source", async () => {
    const { app } = setup();
    const ready = SyllabusResponseSchema.parse(await (await app.request(`${ORIGIN}/api/syllabus?board=cbse&level=class-10`, {}, MOCK)).json());
    expect(ready.status).toBe("ready");
    if (ready.status === "ready") expect(ready.syllabus.subjects.map((s) => s.subject)).toEqual(["Science", "Mathematics"]);
    const none = SyllabusResponseSchema.parse(await (await app.request(`${ORIGIN}/api/syllabus?board=other&level=class-10`, {}, MOCK)).json());
    expect(none.status).toBe("unsupported");
    expect((await app.request(`${ORIGIN}/api/syllabus?board=cbse`, {}, MOCK)).status).toBe(400);
  });

  it("the prompt lines name the matching chapter, or list chapters when nothing matches", () => {
    const syllabus = mockSyllabus("cbse", "class-10", 1)!;
    const electric = curriculumPrompt(syllabus, "Ohm's law resistance current electric circuit");
    expect(electric.boardLabel).toBe("CBSE");
    expect(electric.block).toMatch(/Chapters on this topic:\n- Science, "Electricity"/);
    const nothing = curriculumPrompt(syllabus, "qwerty");
    expect(nothing.block).toMatch(/No chapter on file matches this topic;.*\n- Science: Chemical Reactions and Equations;/);
  });
});
