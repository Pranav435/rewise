/**
 * What the Worker keeps for accounts, behind one interface:
 * - createD1Store: Cloudflare D1 (wrangler.jsonc "d1_databases", binding DB). Tables are created on first use, so
 *   local dev and preview need no migration step.
 * - createMemoryStore: in-memory, for unit tests.
 *
 * Kept per account: the user, how they sign in, sessions (token hashes only), the study profile, saved reports, the
 * memory document and the library document (how the sessions are organised). Transcripts are never stored. Also kept,
 * shared by everyone: syllabi read from the boards.
 */
import {
  AUTH_PROVIDERS,
  EMPTY_STUDY_PROFILE,
  cleanLanguages,
  languagesFromLegacy,
  type AuthProvider,
  type StudyProfile,
  type SyncedLibrary,
  type SyncedMemory,
  type SyncedReport,
  type SyncedReportMeta,
} from "@shared/account";
import type { SessionTools } from "@shared/study-tools";

export interface UserRow {
  id: string;
  /** Lower-cased; null for an OAuth account whose provider shared no email. */
  email: string | null;
  emailVerified: boolean;
  name: string;
  avatarUrl: string | null;
  passwordHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export class EmailTakenError extends Error {
  constructor() {
    super("email already registered");
  }
}

/** Reports an account may keep; past this the oldest go first. */
export const MAX_REPORTS_PER_USER = 2000;

export interface AccountStore {
  /** Throws EmailTakenError when the email belongs to another user. */
  createUser(user: UserRow): Promise<void>;
  findUserByEmail(email: string): Promise<UserRow | null>;
  findUserById(id: string): Promise<UserRow | null>;
  updateUser(id: string, patch: Partial<Pick<UserRow, "name" | "avatarUrl" | "passwordHash" | "emailVerified">>, now: number): Promise<void>;
  /** Removes the user and everything kept for them. */
  deleteUser(id: string): Promise<void>;

  linkOAuth(provider: AuthProvider, subject: string, userId: string, now: number): Promise<void>;
  findOAuthUser(provider: AuthProvider, subject: string): Promise<string | null>;
  listOAuth(userId: string): Promise<AuthProvider[]>;

  createSession(tokenHash: string, userId: string, expiresAt: number, now: number): Promise<void>;
  findSession(tokenHash: string): Promise<{ userId: string; expiresAt: number } | null>;
  extendSession(tokenHash: string, expiresAt: number): Promise<void>;
  deleteSession(tokenHash: string): Promise<void>;
  /** Signs the user out everywhere except, optionally, the session making the change. */
  deleteUserSessions(userId: string, exceptTokenHash?: string): Promise<void>;

  getProfile(userId: string): Promise<StudyProfile>;
  saveProfile(userId: string, profile: StudyProfile, now: number): Promise<void>;

  listReports(userId: string): Promise<SyncedReportMeta[]>;
  getReport(userId: string, sessionId: string): Promise<SyncedReport | null>;
  putReport(userId: string, report: SyncedReport): Promise<void>;
  /** Also deletes the session's study tools. */
  deleteReport(userId: string, sessionId: string): Promise<void>;

  getTools(userId: string, sessionId: string): Promise<SessionTools | null>;
  /** Replaces a session's tools (the route merges first); keeps the tools of MAX_REPORTS_PER_USER sessions at most. */
  putTools(userId: string, tools: SessionTools): Promise<void>;

  getMemory(userId: string): Promise<SyncedMemory | null>;
  putMemory(userId: string, memory: SyncedMemory): Promise<void>;

  getLibrary(userId: string): Promise<SyncedLibrary | null>;
  putLibrary(userId: string, library: SyncedLibrary): Promise<void>;

  getSyllabus(key: string): Promise<{ json: string; fetchedAt: number } | null>;
  putSyllabus(key: string, json: string, fetchedAt: number): Promise<void>;
}

// ------------------------------------------------------------------ D1

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE,
    email_verified INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL,
    avatar_url TEXT,
    password_hash TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS oauth_accounts (
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (provider, subject)
  )`,
  `CREATE INDEX IF NOT EXISTS oauth_accounts_user ON oauth_accounts (user_id)`,
  `CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions (user_id)`,
  `CREATE TABLE IF NOT EXISTS profiles (
    user_id TEXT PRIMARY KEY,
    speaking_language TEXT,
    level TEXT,
    board TEXT,
    school TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS reports (
    user_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    level TEXT NOT NULL,
    title TEXT,
    report_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, session_id)
  )`,
  `CREATE TABLE IF NOT EXISTS study_tools (
    user_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    tools_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, session_id)
  )`,
  `CREATE TABLE IF NOT EXISTS memory_docs (
    user_id TEXT PRIMARY KEY,
    json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS library_docs (
    user_id TEXT PRIMARY KEY,
    json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS syllabi (
    key TEXT PRIMARY KEY,
    json TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  )`,
];

const schemaReady = new WeakMap<D1Database, Promise<void>>();
function ensureSchema(db: D1Database): Promise<void> {
  let ready = schemaReady.get(db);
  if (!ready) {
    ready = db
      .batch(SCHEMA.map((sql) => db.prepare(sql)))
      .then(() => undefined)
      .catch((error: unknown) => {
        schemaReady.delete(db); // try again on the next request
        throw error;
      });
    schemaReady.set(db, ready);
  }
  return ready;
}

interface UserDbRow {
  id: string;
  email: string | null;
  email_verified: number;
  name: string;
  avatar_url: string | null;
  password_hash: string | null;
  created_at: number;
  updated_at: number;
}
const toUser = (r: UserDbRow): UserRow => ({
  id: r.id,
  email: r.email,
  emailVerified: r.email_verified === 1,
  name: r.name,
  avatarUrl: r.avatar_url,
  passwordHash: r.password_hash,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/**
 * The profile's languages, kept in the `speaking_language` column as a JSON list. A value written before several
 * languages (one language, or "hinglish" for the mix) still reads, as its list.
 */
export function readLanguages(raw: string | null): StudyProfile["speakingLanguages"] {
  if (!raw) return [];
  if (raw.startsWith("[")) {
    try {
      const v = JSON.parse(raw) as unknown;
      return Array.isArray(v) ? cleanLanguages(v) : [];
    } catch {
      return [];
    }
  }
  return languagesFromLegacy(raw);
}

interface ReportDbRow {
  session_id: string;
  started_at: number;
  duration_ms: number;
  level: string;
  title: string | null;
  updated_at: number;
  report_json?: string;
}

export function createD1Store(db: D1Database): AccountStore {
  const q = async (sql: string, ...args: unknown[]) => {
    await ensureSchema(db);
    return db.prepare(sql).bind(...args);
  };

  return {
    async createUser(u) {
      try {
        await (
          await q(
            `INSERT INTO users (id, email, email_verified, name, avatar_url, password_hash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            u.id,
            u.email,
            u.emailVerified ? 1 : 0,
            u.name,
            u.avatarUrl,
            u.passwordHash,
            u.createdAt,
            u.updatedAt,
          )
        ).run();
      } catch (error) {
        if (/UNIQUE/i.test(String(error))) throw new EmailTakenError();
        throw error;
      }
    },
    async findUserByEmail(email) {
      const row = await (await q(`SELECT * FROM users WHERE email = ?`, email)).first<UserDbRow>();
      return row ? toUser(row) : null;
    },
    async findUserById(id) {
      const row = await (await q(`SELECT * FROM users WHERE id = ?`, id)).first<UserDbRow>();
      return row ? toUser(row) : null;
    },
    async updateUser(id, patch, now) {
      const columns: Array<[string, unknown]> = [];
      if (patch.name !== undefined) columns.push(["name", patch.name]);
      if (patch.avatarUrl !== undefined) columns.push(["avatar_url", patch.avatarUrl]);
      if (patch.passwordHash !== undefined) columns.push(["password_hash", patch.passwordHash]);
      if (patch.emailVerified !== undefined) columns.push(["email_verified", patch.emailVerified ? 1 : 0]);
      if (columns.length === 0) return;
      const sets = columns.map(([column]) => `${column} = ?`);
      const args = columns.map(([, value]) => value);
      await (await q(`UPDATE users SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, ...args, now, id)).run();
    },
    async deleteUser(id) {
      await ensureSchema(db);
      await db.batch(
        ["oauth_accounts", "auth_sessions", "profiles", "reports", "study_tools", "memory_docs", "library_docs"]
          .map((t) => db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(id))
          .concat(db.prepare(`DELETE FROM users WHERE id = ?`).bind(id)),
      );
    },

    async linkOAuth(provider, subject, userId, now) {
      await (
        await q(
          `INSERT INTO oauth_accounts (provider, subject, user_id, created_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (provider, subject) DO NOTHING`,
          provider,
          subject,
          userId,
          now,
        )
      ).run();
    },
    async findOAuthUser(provider, subject) {
      const row = await (
        await q(`SELECT user_id FROM oauth_accounts WHERE provider = ? AND subject = ?`, provider, subject)
      ).first<{ user_id: string }>();
      return row?.user_id ?? null;
    },
    async listOAuth(userId) {
      const { results } = await (await q(`SELECT provider FROM oauth_accounts WHERE user_id = ?`, userId)).all<{
        provider: AuthProvider;
      }>();
      // Only providers this build offers (a row for a retired one is ignored, not an error).
      return results.map((r) => r.provider).filter((p): p is AuthProvider => (AUTH_PROVIDERS as readonly string[]).includes(p));
    },

    async createSession(tokenHash, userId, expiresAt, now) {
      await (
        await q(
          `INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
          tokenHash,
          userId,
          now,
          expiresAt,
        )
      ).run();
    },
    async findSession(tokenHash) {
      const row = await (
        await q(`SELECT user_id, expires_at FROM auth_sessions WHERE token_hash = ?`, tokenHash)
      ).first<{ user_id: string; expires_at: number }>();
      return row ? { userId: row.user_id, expiresAt: row.expires_at } : null;
    },
    async extendSession(tokenHash, expiresAt) {
      await (await q(`UPDATE auth_sessions SET expires_at = ? WHERE token_hash = ?`, expiresAt, tokenHash)).run();
    },
    async deleteSession(tokenHash) {
      await (await q(`DELETE FROM auth_sessions WHERE token_hash = ?`, tokenHash)).run();
    },
    async deleteUserSessions(userId, exceptTokenHash) {
      await (
        await q(`DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ?`, userId, exceptTokenHash ?? "")
      ).run();
    },

    async getProfile(userId) {
      const row = await (
        await q(`SELECT speaking_language, level, board, school FROM profiles WHERE user_id = ?`, userId)
      ).first<{ speaking_language: string | null; level: string | null; board: string | null; school: string | null }>();
      if (!row) return { ...EMPTY_STUDY_PROFILE };
      return {
        speakingLanguages: readLanguages(row.speaking_language),
        level: row.level as StudyProfile["level"],
        board: row.board as StudyProfile["board"],
        school: row.school,
      };
    },
    async saveProfile(userId, p, now) {
      await (
        await q(
          `INSERT INTO profiles (user_id, speaking_language, level, board, school, updated_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET speaking_language = excluded.speaking_language, level = excluded.level,
             board = excluded.board, school = excluded.school, updated_at = excluded.updated_at`,
          userId,
          p.speakingLanguages.length ? JSON.stringify(p.speakingLanguages) : null,
          p.level,
          p.board,
          p.school,
          now,
        )
      ).run();
    },

    async listReports(userId) {
      const { results } = await (
        await q(
          `SELECT session_id, started_at, duration_ms, level, title, updated_at FROM reports
           WHERE user_id = ? ORDER BY started_at DESC`,
          userId,
        )
      ).all<ReportDbRow>();
      return results.map((r) => ({
        sessionId: r.session_id,
        startedAt: r.started_at,
        durationMs: r.duration_ms,
        level: r.level as SyncedReportMeta["level"],
        title: r.title,
        updatedAt: r.updated_at,
      }));
    },
    async getReport(userId, sessionId) {
      const r = await (
        await q(`SELECT * FROM reports WHERE user_id = ? AND session_id = ?`, userId, sessionId)
      ).first<ReportDbRow>();
      if (!r?.report_json) return null;
      return {
        sessionId: r.session_id,
        startedAt: r.started_at,
        durationMs: r.duration_ms,
        level: r.level as SyncedReportMeta["level"],
        title: r.title,
        updatedAt: r.updated_at,
        report: JSON.parse(r.report_json) as SyncedReport["report"],
      };
    },
    async putReport(userId, r) {
      await ensureSchema(db);
      await db.batch([
        db
          .prepare(
            `INSERT INTO reports (user_id, session_id, started_at, duration_ms, level, title, report_json, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (user_id, session_id) DO UPDATE SET started_at = excluded.started_at,
               duration_ms = excluded.duration_ms, level = excluded.level, title = excluded.title,
               report_json = excluded.report_json, updated_at = excluded.updated_at`,
          )
          .bind(userId, r.sessionId, r.startedAt, r.durationMs, r.level, r.title, JSON.stringify(r.report), r.updatedAt),
        // Keep at most MAX_REPORTS_PER_USER: drop the oldest beyond it.
        db
          .prepare(
            `DELETE FROM reports WHERE user_id = ? AND session_id NOT IN
               (SELECT session_id FROM reports WHERE user_id = ? ORDER BY started_at DESC LIMIT ?)`,
          )
          .bind(userId, userId, MAX_REPORTS_PER_USER),
      ]);
    },
    async deleteReport(userId, sessionId) {
      await ensureSchema(db);
      await db.batch([
        db.prepare(`DELETE FROM reports WHERE user_id = ? AND session_id = ?`).bind(userId, sessionId),
        db.prepare(`DELETE FROM study_tools WHERE user_id = ? AND session_id = ?`).bind(userId, sessionId),
      ]);
    },

    async getTools(userId, sessionId) {
      const row = await (
        await q(`SELECT tools_json FROM study_tools WHERE user_id = ? AND session_id = ?`, userId, sessionId)
      ).first<{ tools_json: string }>();
      return row ? (JSON.parse(row.tools_json) as SessionTools) : null;
    },
    async putTools(userId, tools) {
      await ensureSchema(db);
      await db.batch([
        db
          .prepare(
            `INSERT INTO study_tools (user_id, session_id, tools_json, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (user_id, session_id) DO UPDATE SET tools_json = excluded.tools_json, updated_at = excluded.updated_at`,
          )
          .bind(userId, tools.sessionId, JSON.stringify(tools), tools.updatedAt),
        // As many sessions' tools as reports an account keeps: the least recently used go first.
        db
          .prepare(
            `DELETE FROM study_tools WHERE user_id = ? AND session_id NOT IN
               (SELECT session_id FROM study_tools WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?)`,
          )
          .bind(userId, userId, MAX_REPORTS_PER_USER),
      ]);
    },

    async getMemory(userId) {
      const row = await (await q(`SELECT json FROM memory_docs WHERE user_id = ?`, userId)).first<{ json: string }>();
      return row ? (JSON.parse(row.json) as SyncedMemory) : null;
    },
    async putMemory(userId, memory) {
      await (
        await q(
          `INSERT INTO memory_docs (user_id, json, updated_at) VALUES (?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
          userId,
          JSON.stringify(memory),
          memory.updatedAt,
        )
      ).run();
    },

    async getLibrary(userId) {
      const row = await (await q(`SELECT json FROM library_docs WHERE user_id = ?`, userId)).first<{ json: string }>();
      return row ? (JSON.parse(row.json) as SyncedLibrary) : null;
    },
    async putLibrary(userId, library) {
      await (
        await q(
          `INSERT INTO library_docs (user_id, json, updated_at) VALUES (?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
          userId,
          JSON.stringify(library),
          library.updatedAt,
        )
      ).run();
    },

    async getSyllabus(key) {
      const row = await (await q(`SELECT json, fetched_at FROM syllabi WHERE key = ?`, key)).first<{
        json: string;
        fetched_at: number;
      }>();
      return row ? { json: row.json, fetchedAt: row.fetched_at } : null;
    },
    async putSyllabus(key, json, fetchedAt) {
      await (
        await q(
          `INSERT INTO syllabi (key, json, fetched_at) VALUES (?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at`,
          key,
          json,
          fetchedAt,
        )
      ).run();
    },
  };
}

// ------------------------------------------------------------------ in memory (tests)

export function createMemoryStore(): AccountStore {
  const users = new Map<string, UserRow>();
  const oauth = new Map<string, { userId: string; provider: AuthProvider }>();
  const sessions = new Map<string, { userId: string; expiresAt: number }>();
  const profiles = new Map<string, StudyProfile>();
  const reports = new Map<string, Map<string, SyncedReport>>();
  const tools = new Map<string, Map<string, SessionTools>>();
  const memories = new Map<string, SyncedMemory>();
  const libraries = new Map<string, SyncedLibrary>();
  const syllabi = new Map<string, { json: string; fetchedAt: number }>();
  const clone = <T>(v: T): T => structuredClone(v);

  return {
    async createUser(u) {
      if (u.email && [...users.values()].some((x) => x.email === u.email)) throw new EmailTakenError();
      users.set(u.id, clone(u));
    },
    async findUserByEmail(email) {
      const u = [...users.values()].find((x) => x.email === email);
      return u ? clone(u) : null;
    },
    async findUserById(id) {
      const u = users.get(id);
      return u ? clone(u) : null;
    },
    async updateUser(id, patch, now) {
      const u = users.get(id);
      if (u) users.set(id, { ...u, ...patch, updatedAt: now });
    },
    async deleteUser(id) {
      users.delete(id);
      for (const [k, v] of oauth) if (v.userId === id) oauth.delete(k);
      for (const [k, v] of sessions) if (v.userId === id) sessions.delete(k);
      profiles.delete(id);
      reports.delete(id);
      tools.delete(id);
      memories.delete(id);
      libraries.delete(id);
    },
    async linkOAuth(provider, subject, userId) {
      const key = `${provider}:${subject}`;
      if (!oauth.has(key)) oauth.set(key, { userId, provider });
    },
    async findOAuthUser(provider, subject) {
      return oauth.get(`${provider}:${subject}`)?.userId ?? null;
    },
    async listOAuth(userId) {
      return [...oauth.values()].filter((v) => v.userId === userId).map((v) => v.provider);
    },
    async createSession(tokenHash, userId, expiresAt) {
      sessions.set(tokenHash, { userId, expiresAt });
    },
    async findSession(tokenHash) {
      const s = sessions.get(tokenHash);
      return s ? { ...s } : null;
    },
    async extendSession(tokenHash, expiresAt) {
      const s = sessions.get(tokenHash);
      if (s) s.expiresAt = expiresAt;
    },
    async deleteSession(tokenHash) {
      sessions.delete(tokenHash);
    },
    async deleteUserSessions(userId, except) {
      for (const [k, v] of sessions) if (v.userId === userId && k !== except) sessions.delete(k);
    },
    async getProfile(userId) {
      return clone(profiles.get(userId) ?? EMPTY_STUDY_PROFILE);
    },
    async saveProfile(userId, profile) {
      profiles.set(userId, clone(profile));
    },
    async listReports(userId) {
      return [...(reports.get(userId)?.values() ?? [])]
        .sort((a, b) => b.startedAt - a.startedAt)
        .map((r): SyncedReportMeta => ({
          sessionId: r.sessionId,
          startedAt: r.startedAt,
          durationMs: r.durationMs,
          level: r.level,
          title: r.title,
          updatedAt: r.updatedAt,
        }));
    },
    async getReport(userId, sessionId) {
      const r = reports.get(userId)?.get(sessionId);
      return r ? clone(r) : null;
    },
    async putReport(userId, r) {
      const mine = reports.get(userId) ?? new Map<string, SyncedReport>();
      mine.set(r.sessionId, clone(r));
      reports.set(userId, mine);
    },
    async deleteReport(userId, sessionId) {
      reports.get(userId)?.delete(sessionId);
      tools.get(userId)?.delete(sessionId);
    },
    async getTools(userId, sessionId) {
      const t = tools.get(userId)?.get(sessionId);
      return t ? clone(t) : null;
    },
    async putTools(userId, t) {
      const mine = tools.get(userId) ?? new Map<string, SessionTools>();
      mine.set(t.sessionId, clone(t));
      tools.set(userId, mine);
    },
    async getMemory(userId) {
      const m = memories.get(userId);
      return m ? clone(m) : null;
    },
    async putMemory(userId, memory) {
      memories.set(userId, clone(memory));
    },
    async getLibrary(userId) {
      const l = libraries.get(userId);
      return l ? clone(l) : null;
    },
    async putLibrary(userId, library) {
      libraries.set(userId, clone(library));
    },
    async getSyllabus(key) {
      return syllabi.get(key) ?? null;
    },
    async putSyllabus(key, json, fetchedAt) {
      syllabi.set(key, { json, fetchedAt });
    },
  };
}
