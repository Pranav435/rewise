/** The account routes (src/server/accounts/routes.ts), validated with the shared schemas. */
import type { z } from "zod";
import {
  ACCOUNT_ROUTES,
  AccountSessionSchema,
  AuthProvidersResponseSchema,
  SyncedLibrarySchema,
  SyncedMemorySchema,
  SyncedReportListSchema,
  SyncedReportSchema,
  type AccountSession,
  type AuthProvidersResponse,
  type BoardId,
  type LoginRequest,
  type PasswordChange,
  type ProfileUpdate,
  type SignupRequest,
  type SyncedLibrary,
  type SyncedMemory,
  type SyncedReport,
  type SyncedReportMeta,
} from "@shared/account";
import { ApiErrorSchema } from "@shared/api";
import type { Level } from "@shared/level";
import { SyllabusResponseSchema, type SyllabusResponse } from "@shared/syllabus";
import { SessionToolsSchema, type SessionTools } from "@shared/study-tools";
import { z as zod } from "zod";

/** A failed account request, with the server's plain-language message and error code. */
export class AccountError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "AccountError";
  }
}

const SessionEnvelope = zod.object({ session: AccountSessionSchema.nullable() });
const ToolsResponse = zod.object({ tools: SessionToolsSchema.nullable() });

/**
 * How long an account request may take before it fails as offline. A connection that stalls instead of failing
 * (weak mobile data, captive Wi-Fi) must never hold the app: launch waits on the account's library and memory.
 * Writes get longer (sign-up hashes a password); the syllabus's first read fetches a board's documents (up to a minute).
 */
const ACCOUNT_READ_TIMEOUT_MS = 10_000;
const ACCOUNT_WRITE_TIMEOUT_MS = 20_000;
const SYLLABUS_TIMEOUT_MS = 90_000;
const OFFLINE = "You seem to be offline. Try again when you're connected.";
const TOO_SLOW = "The connection is too slow right now. Try again in a moment.";

async function request<T>(path: string, init: RequestInit, schema: z.ZodType<T>, timeoutMs?: number): Promise<T> {
  const abort = new AbortController();
  const limit = timeoutMs ?? ((init.method ?? "GET") === "GET" ? ACCOUNT_READ_TIMEOUT_MS : ACCOUNT_WRITE_TIMEOUT_MS);
  // A timer, not AbortSignal.timeout: that needs iOS 16, and the app runs on older iPhones.
  const timer = setTimeout(() => abort.abort(), limit);
  let res: Response;
  let body: unknown;
  try {
    try {
      res = await fetch(path, { credentials: "same-origin", ...init, signal: abort.signal });
    } catch {
      throw new AccountError(abort.signal.aborted ? TOO_SLOW : OFFLINE, abort.signal.aborted ? "timeout" : "offline", 0);
    }
    // The body can stall too: the same timer covers it.
    body = await res.json().catch(() => null);
    if (abort.signal.aborted) throw new AccountError(TOO_SLOW, "timeout", 0);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const parsed = ApiErrorSchema.safeParse(body);
    throw new AccountError(parsed.success ? parsed.data.message : "Something went wrong. Try again.", parsed.success ? parsed.data.error : "internal", res.status);
  }
  return schema.parse(body);
}

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: body === undefined ? {} : { "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const Ok = zod.object({ ok: zod.literal(true) });
const MemoryEnvelope = zod.object({ memory: SyncedMemorySchema.nullable() });
const LibraryEnvelope = zod.object({ library: SyncedLibrarySchema.nullable() });

export const accountApi = {
  providers: (): Promise<AuthProvidersResponse> => request(ACCOUNT_ROUTES.providers, {}, AuthProvidersResponseSchema),
  session: async (): Promise<AccountSession | null> => (await request(ACCOUNT_ROUTES.session, {}, SessionEnvelope)).session,
  signup: async (body: SignupRequest): Promise<AccountSession> =>
    (await request(ACCOUNT_ROUTES.signup, send("POST", body), SessionEnvelope)).session!,
  login: async (body: LoginRequest): Promise<AccountSession> =>
    (await request(ACCOUNT_ROUTES.login, send("POST", body), SessionEnvelope)).session!,
  logout: async (): Promise<void> => {
    await request(ACCOUNT_ROUTES.logout, send("POST", {}), Ok);
  },
  updateProfile: async (patch: ProfileUpdate): Promise<AccountSession> =>
    (await request(ACCOUNT_ROUTES.profile, send("PUT", patch), SessionEnvelope)).session!,
  changePassword: async (body: PasswordChange): Promise<AccountSession> =>
    (await request(ACCOUNT_ROUTES.password, send("POST", body), SessionEnvelope)).session!,
  deleteAccount: async (): Promise<void> => {
    await request(ACCOUNT_ROUTES.account, send("DELETE"), Ok);
  },

  listReports: async (): Promise<SyncedReportMeta[]> => (await request(ACCOUNT_ROUTES.reports, {}, SyncedReportListSchema)).reports,
  getReport: (sessionId: string): Promise<SyncedReport> => request(ACCOUNT_ROUTES.report(sessionId), {}, SyncedReportSchema),
  putReport: async (report: SyncedReport): Promise<void> => {
    await request(ACCOUNT_ROUTES.report(report.sessionId), send("PUT", report), Ok);
  },
  getTools: async (sessionId: string): Promise<SessionTools | null> =>
    (await request(ACCOUNT_ROUTES.tools(sessionId), {}, ToolsResponse)).tools,
  putTools: async (tools: SessionTools): Promise<void> => {
    await request(ACCOUNT_ROUTES.tools(tools.sessionId), send("PUT", tools), ToolsResponse);
  },
  deleteReport: async (sessionId: string): Promise<void> => {
    await request(ACCOUNT_ROUTES.report(sessionId), send("DELETE"), Ok);
  },
  getMemory: async (): Promise<SyncedMemory | null> => (await request(ACCOUNT_ROUTES.memory, {}, MemoryEnvelope)).memory,
  putMemory: async (memory: SyncedMemory): Promise<SyncedMemory | null> =>
    (await request(ACCOUNT_ROUTES.memory, send("PUT", memory), MemoryEnvelope)).memory,
  getLibrary: async (): Promise<SyncedLibrary | null> => (await request(ACCOUNT_ROUTES.library, {}, LibraryEnvelope)).library,
  /** Resolves with the copy the account now keeps: this one, or a newer one from another device. */
  putLibrary: async (library: SyncedLibrary): Promise<SyncedLibrary | null> =>
    (await request(ACCOUNT_ROUTES.library, send("PUT", library), LibraryEnvelope)).library,

  syllabus: (board: BoardId, level: Level): Promise<SyllabusResponse> =>
    request(
      `${ACCOUNT_ROUTES.syllabus}?board=${encodeURIComponent(board)}&level=${encodeURIComponent(level)}`,
      {},
      SyllabusResponseSchema,
      SYLLABUS_TIMEOUT_MS,
    ),
};
export type AccountApi = typeof accountApi;
