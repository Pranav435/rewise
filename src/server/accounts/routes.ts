/**
 * Account routes: sign-up and sign-in (email and password, or Google), the session cookie, the profile,
 * and what a signed-in account keeps (reports and memory). Mounted by createApp (src/server/app.ts).
 *
 * Security:
 * - The session cookie is HttpOnly, SameSite=Lax, Secure on https, 30 days, renewed when half used. Only the
 *   token's SHA-256 is stored.
 * - State-changing routes take JSON only (a cross-site JSON request needs a CORS preflight this Worker never
 *   grants) and refuse a foreign Origin header.
 * - Login answers the same, in about the same time, for an unknown email and a wrong password.
 * - OAuth: PKCE S256 plus a random state, both kept in a short-lived HttpOnly cookie scoped to the OAuth paths.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import {
  ACCOUNT_ROUTES,
  AuthProviderSchema,
  EMPTY_STUDY_PROFILE,
  LoginRequestSchema,
  legacyLanguage,
  PasswordChangeSchema,
  ProfileUpdateSchema,
  SignupRequestSchema,
  SyncedLibrarySchema,
  SyncedMemorySchema,
  SyncedReportSchema,
  type AccountSession,
  type AuthProvider,
  type AuthProvidersResponse,
} from "@shared/account";
import type { ApiError } from "@shared/api";
import { mergeTools, SessionToolsSchema } from "@shared/study-tools";
import { burnPasswordCheck, hashPassword, pkceChallenge, randomToken, sha256Base64Url, verifyPassword } from "./crypto";
import { authorizeUrl, exchangeCode, fetchIdentity, providerConfig, type OAuthEnv } from "./oauth";
import { EmailTakenError, type AccountStore, type UserRow } from "./store";
import { rateLimitKey } from "../rate-limit";

export const SESSION_COOKIE = "rw_session";
const OAUTH_COOKIE = "rw_oauth";
const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 30 * DAY_MS;
const OAUTH_TTL_SECONDS = 10 * 60;
const REPORT_BODY_LIMIT = 512 * 1024;
/** A session's study tools: a recap, and an answer, a fix and a practice set for each topic, a few KB each. */
const TOOLS_BODY_LIMIT = 1536 * 1024;
const MEMORY_BODY_LIMIT = 512 * 1024;
const LIBRARY_BODY_LIMIT = 512 * 1024;
const SMALL_BODY_LIMIT = 8 * 1024;

export interface AccountEnv extends OAuthEnv {
  FORCE_MOCK?: string;
  AUTH_RATE_LIMIT?: RateLimit;
}

export interface AccountDeps {
  /** The account store for this request's environment, or null when accounts are not set up (no database). */
  store: (env: AccountEnv) => AccountStore | null;
  fetch: typeof fetch;
  log: (event: string, data: Record<string, number | string | boolean>) => void;
  now: () => number;
}

type Vars = { store: AccountStore; user: UserRow; tokenHash: string };
type Ctx = Context<{ Bindings: AccountEnv; Variables: Vars }>;

const err = (error: ApiError["error"], message: string, retryable = false): ApiError => ({ error, message, retryable });

export function accountRoutes(deps: AccountDeps) {
  const app = new Hono<{ Bindings: AccountEnv; Variables: Vars }>();

  const fail = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 503, e: ApiError) => c.json(e, status);
  const secure = (c: Context) => new URL(c.req.url).protocol === "https:";

  const withStore = createMiddleware<{ Bindings: AccountEnv; Variables: Vars }>(async (c, next) => {
    const store = deps.store(c.env);
    if (!store) return fail(c, 503, err("not_configured", "Accounts are not set up on this server yet."));
    c.set("store", store);
    await next();
  });

  /** JSON body, same-origin: a browser cannot send this cross-site without a preflight this Worker never answers. */
  const guardWrite = createMiddleware(async (c, next) => {
    const origin = c.req.header("origin");
    if (origin && origin !== new URL(c.req.url).origin) return fail(c, 403, err("forbidden", "Cross-site requests are not allowed."));
    if (c.req.method !== "DELETE") {
      const type = (c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (type !== "application/json") return fail(c, 415, err("unsupported_media", "Send the request as application/json."));
    }
    await next();
  });

  /**
   * Per-IP limit on sign-up, sign-in and OAuth start (an IPv6 visitor's whole /64 counts as one: ../rate-limit.ts).
   * Skipped in mock mode and when the binding is absent.
   */
  const authLimit = createMiddleware<{ Bindings: AccountEnv }>(async (c, next) => {
    const limiter = c.env.AUTH_RATE_LIMIT;
    if (limiter && c.env.FORCE_MOCK !== "1") {
      let allowed = true;
      try {
        ({ success: allowed } = await limiter.limit({ key: rateLimitKey(c.req.header("cf-connecting-ip")) }));
      } catch {
        deps.log("rate_limit.error", { route: c.req.path });
      }
      if (!allowed) return fail(c, 429, err("rate_limited", "Too many attempts. Wait a minute and try again.", true));
    }
    await next();
  });

  const limit = (maxSize: number) =>
    bodyLimit({ maxSize, onError: (c) => fail(c, 413, err("too_large", "That request is too large.")) });

  const readJson = async (c: Context): Promise<unknown> => {
    try {
      return await c.req.json();
    } catch {
      return undefined;
    }
  };

  const setSessionCookie = (c: Context, token: string) =>
    setCookie(c, SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      secure: secure(c),
      sameSite: "Lax",
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });

  async function startSession(c: Context, store: AccountStore, userId: string): Promise<void> {
    const token = randomToken();
    const now = deps.now();
    await store.createSession(await sha256Base64Url(token), userId, now + SESSION_TTL_MS, now);
    setSessionCookie(c, token);
  }

  /**
   * The signed-in session as the phone receives it. The profile also carries `speakingLanguage`, the one value a phone
   * from before several languages reads, so it keeps signing in until it updates itself.
   */
  async function sessionOf(store: AccountStore, user: UserRow): Promise<AccountSession> {
    const [providers, profile] = await Promise.all([store.listOAuth(user.id), store.getProfile(user.id)]);
    const session: AccountSession = {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatarUrl: user.avatarUrl,
        methods: [...(user.passwordHash ? (["password"] as const) : []), ...providers],
        createdAt: user.createdAt,
      },
      profile,
    };
    return { ...session, profile: { ...profile, speakingLanguage: legacyLanguage(profile.speakingLanguages) } as AccountSession["profile"] };
  }

  /** Resolves the session cookie to a user; renews a session past half its life. */
  async function signedIn(c: Context, store: AccountStore): Promise<{ user: UserRow; tokenHash: string } | null> {
    const token = getCookie(c, SESSION_COOKIE);
    if (!token || token.length > 128) return null;
    const tokenHash = await sha256Base64Url(token);
    const session = await store.findSession(tokenHash);
    const now = deps.now();
    if (!session || session.expiresAt <= now) {
      if (session) await store.deleteSession(tokenHash);
      return null;
    }
    const user = await store.findUserById(session.userId);
    if (!user) return null;
    if (session.expiresAt - now < SESSION_TTL_MS / 2) {
      await store.extendSession(tokenHash, now + SESSION_TTL_MS);
      setSessionCookie(c, token);
    }
    return { user, tokenHash };
  }

  const requireUser = createMiddleware<{ Bindings: AccountEnv; Variables: Vars }>(async (c, next) => {
    const found = await signedIn(c, c.get("store"));
    if (!found) return fail(c, 401, err("unauthorized", "Sign in to do that."));
    c.set("user", found.user);
    c.set("tokenHash", found.tokenHash);
    await next();
  });

  // ------------------------------------------------------------ providers and session

  app.get(ACCOUNT_ROUTES.providers, (c) => {
    const body: AuthProvidersResponse = {
      email: deps.store(c.env) !== null,
      google: providerConfig("google", c.env) !== null,
    };
    return c.json(body);
  });

  app.get(ACCOUNT_ROUTES.session, async (c) => {
    const store = deps.store(c.env);
    if (!store) return c.json({ session: null });
    const found = await signedIn(c, store);
    c.header("cache-control", "no-store");
    return c.json({ session: found ? await sessionOf(store, found.user) : null });
  });

  // ------------------------------------------------------------ email and password

  app.post(ACCOUNT_ROUTES.signup, authLimit, withStore, guardWrite, limit(SMALL_BODY_LIMIT), async (c: Ctx) => {
    const parsed = SignupRequestSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      const short = parsed.error.issues.some((i) => i.path[0] === "password");
      return fail(c, 400, err("bad_request", short ? "Use a password of at least 8 characters." : "Check your name and email."));
    }
    const store = c.get("store");
    const { name, email, password } = parsed.data;
    if (await store.findUserByEmail(email)) {
      return fail(c, 409, err("conflict", "An account with this email already exists. Sign in instead."));
    }
    const now = deps.now();
    const user: UserRow = {
      id: crypto.randomUUID(),
      email,
      emailVerified: false,
      name,
      avatarUrl: null,
      passwordHash: await hashPassword(password),
      createdAt: now,
      updatedAt: now,
    };
    try {
      await store.createUser(user);
    } catch (error) {
      if (error instanceof EmailTakenError) {
        return fail(c, 409, err("conflict", "An account with this email already exists. Sign in instead."));
      }
      throw error;
    }
    await startSession(c, store, user.id);
    deps.log("auth.signup", { method: "password" });
    return c.json({ session: await sessionOf(store, user) });
  });

  app.post(ACCOUNT_ROUTES.login, authLimit, withStore, guardWrite, limit(SMALL_BODY_LIMIT), async (c: Ctx) => {
    const parsed = LoginRequestSchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, err("bad_request", "Enter your email and password."));
    const store = c.get("store");
    const user = await store.findUserByEmail(parsed.data.email);
    const ok = user?.passwordHash
      ? await verifyPassword(parsed.data.password, user.passwordHash)
      : (await burnPasswordCheck(parsed.data.password), false);
    if (!user || !ok) {
      deps.log("auth.login_failed", { method: "password" });
      return fail(c, 401, err("unauthorized", "That email and password don't match an account."));
    }
    await startSession(c, store, user.id);
    deps.log("auth.login", { method: "password" });
    return c.json({ session: await sessionOf(store, user) });
  });

  app.post(ACCOUNT_ROUTES.logout, withStore, guardWrite, async (c: Ctx) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) await c.get("store").deleteSession(await sha256Base64Url(token));
    deleteCookie(c, SESSION_COOKIE, { path: "/", secure: secure(c) });
    return c.json({ ok: true });
  });

  app.post(ACCOUNT_ROUTES.password, withStore, guardWrite, limit(SMALL_BODY_LIMIT), requireUser, async (c: Ctx) => {
    const parsed = PasswordChangeSchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, err("bad_request", "Use a new password of at least 8 characters."));
    const store = c.get("store");
    const user = c.get("user");
    if (user.passwordHash && !(await verifyPassword(parsed.data.current ?? "", user.passwordHash))) {
      return fail(c, 401, err("unauthorized", "Your current password is not right."));
    }
    await store.updateUser(user.id, { passwordHash: await hashPassword(parsed.data.next) }, deps.now());
    await store.deleteUserSessions(user.id, c.get("tokenHash"));
    const updated = (await store.findUserById(user.id))!;
    return c.json({ session: await sessionOf(store, updated) });
  });

  // ------------------------------------------------------------ Google

  const OAuthCookieSchema = z.object({ provider: AuthProviderSchema, state: z.string(), verifier: z.string() });
  const back = (c: Context, outcome: string) => c.redirect(`/?signin=${encodeURIComponent(outcome)}`, 302);
  const redirectUri = (c: Context, provider: AuthProvider) => `${new URL(c.req.url).origin}${ACCOUNT_ROUTES.oauthCallback(provider)}`;

  app.get("/api/auth/oauth/:provider/start", authLimit, async (c) => {
    const provider = AuthProviderSchema.safeParse(c.req.param("provider"));
    if (!provider.success) return back(c, "error");
    const cfg = providerConfig(provider.data, c.env);
    if (!cfg || !deps.store(c.env)) return back(c, "unavailable");
    const state = randomToken(24);
    const verifier = randomToken(48);
    setCookie(c, OAUTH_COOKIE, btoa(JSON.stringify({ provider: provider.data, state, verifier })), {
      path: "/api/auth/oauth",
      httpOnly: true,
      secure: secure(c),
      sameSite: "Lax",
      maxAge: OAUTH_TTL_SECONDS,
    });
    return c.redirect(authorizeUrl(cfg, { redirectUri: redirectUri(c, provider.data), state, challenge: await pkceChallenge(verifier) }), 302);
  });

  app.get("/api/auth/oauth/:provider/callback", async (c) => {
    const provider = AuthProviderSchema.safeParse(c.req.param("provider"));
    const store = deps.store(c.env);
    const cookie = getCookie(c, OAUTH_COOKIE);
    deleteCookie(c, OAUTH_COOKIE, { path: "/api/auth/oauth", secure: secure(c) });
    if (!provider.success || !store) return back(c, "error");
    const cfg = providerConfig(provider.data, c.env);
    if (!cfg) return back(c, "unavailable");
    if (c.req.query("error")) return back(c, "cancelled");

    let saved: z.infer<typeof OAuthCookieSchema>;
    try {
      saved = OAuthCookieSchema.parse(JSON.parse(atob(cookie ?? "")));
    } catch {
      return back(c, "error");
    }
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state || saved.provider !== provider.data || state !== saved.state) return back(c, "error");

    try {
      const accessToken = await exchangeCode(cfg, { code, verifier: saved.verifier, redirectUri: redirectUri(c, provider.data) }, deps.fetch);
      const identity = await fetchIdentity(cfg, accessToken, deps.fetch);
      const now = deps.now();
      let userId = await store.findOAuthUser(provider.data, identity.subject);
      if (!userId && identity.email) {
        const existing = await store.findUserByEmail(identity.email);
        if (existing) {
          // Only a provider-verified email may sign in to an account that already uses it.
          if (!identity.emailVerified) return back(c, "email-in-use");
          userId = existing.id;
          if (!existing.emailVerified) {
            // Email sign-up never proves the address, so whoever set this account's password may not own it. The
            // provider has just proved who does: that password and every session it opened stop working (the owner
            // can add a password again from their profile).
            await store.updateUser(userId, { passwordHash: null, emailVerified: true }, now);
            await store.deleteUserSessions(userId);
          }
          await store.linkOAuth(provider.data, identity.subject, userId, now);
        }
      }
      if (!userId) {
        const user: UserRow = {
          id: crypto.randomUUID(),
          email: identity.email,
          emailVerified: identity.emailVerified,
          name: identity.name.slice(0, 80),
          avatarUrl: identity.avatarUrl,
          passwordHash: null,
          createdAt: now,
          updatedAt: now,
        };
        await store.createUser(user);
        await store.linkOAuth(provider.data, identity.subject, user.id, now);
        userId = user.id;
        deps.log("auth.signup", { method: provider.data });
      }
      await startSession(c, store, userId);
      deps.log("auth.login", { method: provider.data });
      return back(c, "ok");
    } catch (error) {
      if (error instanceof EmailTakenError) return back(c, "email-in-use");
      deps.log("auth.oauth_failed", { provider: provider.data });
      return back(c, "error");
    }
  });

  // ------------------------------------------------------------ profile and account

  app.get(ACCOUNT_ROUTES.profile, withStore, requireUser, async (c: Ctx) => {
    c.header("cache-control", "no-store");
    return c.json({ session: await sessionOf(c.get("store"), c.get("user")) });
  });

  app.put(ACCOUNT_ROUTES.profile, withStore, guardWrite, limit(SMALL_BODY_LIMIT), requireUser, async (c: Ctx) => {
    const parsed = ProfileUpdateSchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, err("bad_request", "Some of those details are not valid."));
    const store = c.get("store");
    const user = c.get("user");
    const now = deps.now();
    const { name, ...study } = parsed.data;
    if (name !== undefined) await store.updateUser(user.id, { name }, now);
    if (Object.keys(study).length > 0) {
      const current = await store.getProfile(user.id);
      await store.saveProfile(user.id, { ...EMPTY_STUDY_PROFILE, ...current, ...study }, now);
    }
    const updated = (await store.findUserById(user.id))!;
    return c.json({ session: await sessionOf(store, updated) });
  });

  app.delete(ACCOUNT_ROUTES.account, withStore, guardWrite, requireUser, async (c: Ctx) => {
    await c.get("store").deleteUser(c.get("user").id);
    deleteCookie(c, SESSION_COOKIE, { path: "/", secure: secure(c) });
    deps.log("auth.account_deleted", {});
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------ sync: reports, memory and the library

  app.get(ACCOUNT_ROUTES.reports, withStore, requireUser, async (c: Ctx) => {
    c.header("cache-control", "no-store");
    return c.json({ reports: await c.get("store").listReports(c.get("user").id) });
  });

  app.get("/api/sync/reports/:sessionId", withStore, requireUser, async (c: Ctx) => {
    const report = await c.get("store").getReport(c.get("user").id, c.req.param("sessionId") ?? "");
    if (!report) return fail(c, 404, err("bad_request", "No such report."));
    c.header("cache-control", "no-store");
    return c.json(report);
  });

  app.put("/api/sync/reports/:sessionId", withStore, guardWrite, limit(REPORT_BODY_LIMIT), requireUser, async (c: Ctx) => {
    const parsed = SyncedReportSchema.safeParse(await readJson(c));
    if (!parsed.success || parsed.data.sessionId !== c.req.param("sessionId") || parsed.data.report.sessionId !== parsed.data.sessionId) {
      return fail(c, 400, err("bad_request", "That report does not match the sync contract."));
    }
    await c.get("store").putReport(c.get("user").id, parsed.data);
    return c.json({ ok: true });
  });

  app.delete("/api/sync/reports/:sessionId", withStore, guardWrite, requireUser, async (c: Ctx) => {
    await c.get("store").deleteReport(c.get("user").id, c.req.param("sessionId") ?? "");
    return c.json({ ok: true });
  });

  app.get("/api/sync/tools/:sessionId", withStore, requireUser, async (c: Ctx) => {
    c.header("cache-control", "no-store");
    return c.json({ tools: await c.get("store").getTools(c.get("user").id, c.req.param("sessionId") ?? "") });
  });

  /**
   * Keeps the newer of each tool (by when it was made), so a phone sending its copy never takes back a tool another
   * phone made since. The answer is the copy now kept.
   */
  app.put("/api/sync/tools/:sessionId", withStore, guardWrite, limit(TOOLS_BODY_LIMIT), requireUser, async (c: Ctx) => {
    const parsed = SessionToolsSchema.safeParse(await readJson(c));
    if (!parsed.success || parsed.data.sessionId !== c.req.param("sessionId")) {
      return fail(c, 400, err("bad_request", "Those study tools do not match the sync contract."));
    }
    const store = c.get("store");
    const userId = c.get("user").id;
    const existing = await store.getTools(userId, parsed.data.sessionId);
    const merged = existing ? mergeTools(existing.tools, parsed.data.tools) : parsed.data.tools;
    if (!merged) return c.json({ tools: existing });
    const kept = { sessionId: parsed.data.sessionId, tools: merged, updatedAt: Math.max(parsed.data.updatedAt, existing?.updatedAt ?? 0) };
    await store.putTools(userId, kept);
    return c.json({ tools: kept });
  });

  app.get(ACCOUNT_ROUTES.memory, withStore, requireUser, async (c: Ctx) => {
    c.header("cache-control", "no-store");
    return c.json({ memory: await c.get("store").getMemory(c.get("user").id) });
  });

  /** Last write wins by updatedAt; the answer is whichever copy is now kept. */
  app.put(ACCOUNT_ROUTES.memory, withStore, guardWrite, limit(MEMORY_BODY_LIMIT), requireUser, async (c: Ctx) => {
    const parsed = SyncedMemorySchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, err("bad_request", "That memory does not match the sync contract."));
    const store = c.get("store");
    const userId = c.get("user").id;
    const existing = await store.getMemory(userId);
    if (existing && existing.updatedAt > parsed.data.updatedAt) return c.json({ memory: existing });
    await store.putMemory(userId, parsed.data);
    return c.json({ memory: parsed.data });
  });

  app.get(ACCOUNT_ROUTES.library, withStore, requireUser, async (c: Ctx) => {
    c.header("cache-control", "no-store");
    return c.json({ library: await c.get("store").getLibrary(c.get("user").id) });
  });

  /** How the sessions are organised: last write wins by updatedAt, like memory; the answer is the copy now kept. */
  app.put(ACCOUNT_ROUTES.library, withStore, guardWrite, limit(LIBRARY_BODY_LIMIT), requireUser, async (c: Ctx) => {
    const parsed = SyncedLibrarySchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, err("bad_request", "That library does not match the sync contract."));
    const store = c.get("store");
    const userId = c.get("user").id;
    const existing = await store.getLibrary(userId);
    if (existing && existing.updatedAt > parsed.data.updatedAt) return c.json({ library: existing });
    await store.putLibrary(userId, parsed.data);
    return c.json({ library: parsed.data });
  });

  return app;
}

/** The signed-in user for a request, for routes outside this module (e.g. the syllabus). Null when signed out. */
export async function userIdFromRequest(cookieHeader: string | undefined, store: AccountStore, now: number): Promise<string | null> {
  const token = /(?:^|;\s*)rw_session=([^;]+)/.exec(cookieHeader ?? "")?.[1];
  if (!token) return null;
  const session = await store.findSession(await sha256Base64Url(decodeURIComponent(token)));
  return session && session.expiresAt > now ? session.userId : null;
}
