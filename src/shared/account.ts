/**
 * Accounts: sign-in, the student's profile, and what a signed-in account keeps (reports, memory and how the sessions
 * are organised, synced).
 * Shared by the Worker (src/server/accounts) and the phone (src/client/account). Every body is validated with
 * these schemas on both sides.
 *
 * Without an account ("continue without signing in") nothing is kept: reports last for the visit only.
 */
import { z } from "zod";
import { MIN_LANGUAGE_SHARE, MIN_PROFILE_WORDS, lookalike, type LanguageProfile } from "./language";
import { LevelSchema } from "./level";
import { ReportSchema } from "./report";
import { MemorySchema, type MemoryPrefs } from "./memory";
import { SessionLibrarySchema } from "./library";

const MemoryPrefsSchema: z.ZodType<MemoryPrefs> = z.object({ enabled: z.boolean() });

// ---------------------------------------------------------------- boards

/** National and international boards. CISCE covers ICSE (Classes 9 to 10) and ISC (Classes 11 to 12). */
export const NATIONAL_BOARDS = {
  cbse: "CBSE",
  cisce: "CISCE (ICSE / ISC)",
  cambridge: "Cambridge (IGCSE / A Level)",
  ib: "IB (MYP / Diploma)",
  nios: "NIOS",
} as const;

/** State boards, keyed by state. Labels name the state, which is how students know them. */
export const STATE_BOARDS = {
  "state-ap": "Andhra Pradesh State Board",
  "state-as": "Assam State Board",
  "state-br": "Bihar State Board",
  "state-cg": "Chhattisgarh State Board",
  "state-ga": "Goa State Board",
  "state-gj": "Gujarat State Board",
  "state-hr": "Haryana State Board",
  "state-hp": "Himachal Pradesh State Board",
  "state-jk": "Jammu and Kashmir State Board",
  "state-jh": "Jharkhand State Board",
  "state-ka": "Karnataka State Board",
  "state-kl": "Kerala State Board",
  "state-mp": "Madhya Pradesh State Board",
  "state-mh": "Maharashtra State Board",
  "state-od": "Odisha State Board",
  "state-pb": "Punjab State Board",
  "state-rj": "Rajasthan State Board",
  "state-tn": "Tamil Nadu State Board",
  "state-ts": "Telangana State Board",
  "state-up": "Uttar Pradesh State Board",
  "state-uk": "Uttarakhand State Board",
  "state-wb": "West Bengal State Board",
} as const;

export const BOARD_LABELS = { ...NATIONAL_BOARDS, ...STATE_BOARDS, other: "Another board" } as const;
export type BoardId = keyof typeof BOARD_LABELS;
export const BOARD_IDS = Object.keys(BOARD_LABELS) as [BoardId, ...BoardId[]];
export const BoardSchema = z.enum(BOARD_IDS);
export const isStateBoard = (board: BoardId): boolean => board.startsWith("state-");

// ---------------------------------------------------------------- speaking languages

/**
 * The languages a student can say they speak in sessions: each language Rewise listens in (src/shared/language.ts
 * SPOKEN_LANGS), named in English and, for the Indian ones, in their own script too, so a student finds theirs at a
 * glance. A student picks any number of them; none means Rewise listens for all of them.
 */
export const SPEAKING_LANGUAGES = {
  en: "English",
  hi: "Hindi (हिन्दी)",
  bn: "Bengali (বাংলা)",
  mr: "Marathi (मराठी)",
  gu: "Gujarati (ગુજરાતી)",
  ta: "Tamil (தமிழ்)",
  te: "Telugu (తెలుగు)",
  kn: "Kannada (ಕನ್ನಡ)",
} as const;
export type SpeakingLanguage = keyof typeof SPEAKING_LANGUAGES;
export const SPEAKING_LANGUAGE_IDS = Object.keys(SPEAKING_LANGUAGES) as [SpeakingLanguage, ...SpeakingLanguage[]];
export const SpeakingLanguageSchema = z.enum(SPEAKING_LANGUAGE_IDS);
export const isSpeakingLanguage = (v: unknown): v is SpeakingLanguage => (SPEAKING_LANGUAGE_IDS as readonly unknown[]).includes(v);

/** A student's languages as kept: known ones only, each once, in the order Rewise lists them. */
export function cleanLanguages(input: readonly unknown[]): SpeakingLanguage[] {
  return SPEAKING_LANGUAGE_IDS.filter((l) => input.includes(l));
}
export const SpeakingLanguagesSchema = z.array(SpeakingLanguageSchema).max(SPEAKING_LANGUAGE_IDS.length * 2).transform(cleanLanguages);

/**
 * Before a student could pick several languages, a profile or a phone kept one value, `speakingLanguage`: a language,
 * or "hinglish" (English mixed with an Indian language: Rewise listening for all of them), or nothing.
 */
export function languagesFromLegacy(value: unknown): SpeakingLanguage[] {
  return isSpeakingLanguage(value) ? [value] : [];
}

/** The one value an older phone understands for a list of languages (it reads `speakingLanguage`). */
export function legacyLanguage(languages: readonly SpeakingLanguage[]): SpeakingLanguage | "hinglish" | null {
  if (languages.length === 0) return null;
  return languages.length === 1 ? languages[0]! : "hinglish";
}

/** Reads an object written before several languages: its `speakingLanguage` becomes `speakingLanguages`. */
function withLanguages(value: unknown): unknown {
  if (!value || typeof value !== "object" || "speakingLanguages" in value || !("speakingLanguage" in value)) return value;
  const { speakingLanguage, ...rest } = value as Record<string, unknown>;
  return { ...rest, speakingLanguages: languagesFromLegacy(speakingLanguage) };
}

/**
 * How Deepgram listens for a student's languages: always its code-switching model ("multi"), told which languages to
 * expect (src/shared/speech.ts deepgramLiveUrl), so a student who starts in one language and switches to another
 * partway is still understood (owner, 2026-12-12: "if I start in English and switch partway to Hindi or whatever it
 * should detect that"). Until then English alone and Hindi alone got nova-3's single-language model, which writes a
 * switch into the other language as nonsense in the first.
 *  - none chosen: expecting every language Rewise supports;
 *  - otherwise those languages and English, since students mix English terms in; English alone also expects Hindi,
 *    the language Indian students most often switch into. A hint biases the model and restricts nothing, so another
 *    language still comes through, less surely. Every one of these codes is in Deepgram's multilingual table (a code
 *    missing there rejects the stream).
 */
export function deepgramListen(languages: readonly SpeakingLanguage[]): { language: string; hints?: readonly string[] } {
  const langs = cleanLanguages(languages);
  if (langs.length === 0) return { language: "multi" };
  const hints = cleanLanguages([...langs, "en"]);
  return { language: "multi", hints: hints.length === 1 ? cleanLanguages(["en", "hi"]) : hints };
}

/**
 * The languages to listen for in a session's conversation (Talk it through), always with the code-switching model
 * (deepgramListen), so the student can switch language partway (owner, 2026-12-12):
 *  - a session with an Indian language: that language (or those) and English. Not the student's other languages: a
 *    Hindi and English session listening for Gujarati too heard Hindi as Gujarati (decision 33).
 *  - a session in English alone, or too short to tell: English and the student's own languages, since nothing in the
 *    session says which they would switch into (English alone then also expects Hindi, in deepgramListen). Only one
 *    of any languages a recogniser mistakes for each other (src/shared/language.ts lookalike), the first in Rewise's
 *    order (Hindi before Bengali, Marathi and Gujarati; Tamil before Telugu and Kannada): listening for Hindi and
 *    Gujarati together is what heard Hindi as Gujarati. A hint only biases the model, so the other still comes
 *    through.
 * What the reply is written in is decided on the server from what they actually say (src/server/analysis/tutor.ts
 * tutorLanguage), so hearing a language does not by itself change it.
 */
export function sessionListenLanguages(profile: LanguageProfile | undefined, chosen: readonly SpeakingLanguage[]): SpeakingLanguage[] {
  const spoken =
    profile && profile.words >= MIN_PROFILE_WORDS ? cleanLanguages(profile.mix.filter((m) => m.share >= MIN_LANGUAGE_SHARE).map((m) => m.lang)) : [];
  const own = spoken.filter((l) => l !== "en");
  if (own.length > 0) return cleanLanguages([...own, "en"]);
  const all = cleanLanguages([...spoken, ...chosen]);
  const apart = all.filter((l, i) => !all.slice(0, i).some((k) => lookalike(k, l)));
  return apart.length === 0 ? [] : cleanLanguages([...apart, "en"]);
}

// ---------------------------------------------------------------- users and profiles

export const AUTH_PROVIDERS = ["google"] as const;
export const AuthProviderSchema = z.enum(AUTH_PROVIDERS);
export type AuthProvider = z.infer<typeof AuthProviderSchema>;

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const NAME_MAX = 80;
export const SCHOOL_MAX = 120;

const Email = z.string().trim().toLowerCase().pipe(z.email()).pipe(z.string().max(254));

export const AccountUserSchema = z.object({
  id: z.string().min(1),
  email: z.string().nullable(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
  /** How this account signs in: "password", "google". */
  methods: z.array(z.enum(["password", ...AUTH_PROVIDERS])),
  createdAt: z.number().int(),
});
export type AccountUser = z.infer<typeof AccountUserSchema>;

/** The study side of a profile. Every field is optional: Rewise works without them. */
const StudyProfileShape = z.object({
  /** The languages the student speaks in sessions; none: Rewise listens for all of them. */
  speakingLanguages: SpeakingLanguagesSchema,
  level: LevelSchema.nullable(),
  board: BoardSchema.nullable(),
  school: z.string().trim().max(SCHOOL_MAX).nullable(),
});
/** Also reads a profile from before several languages (`speakingLanguage`), from an older phone or server. */
export const StudyProfileSchema = z.preprocess(withLanguages, StudyProfileShape);
export type StudyProfile = z.infer<typeof StudyProfileShape>;
export const EMPTY_STUDY_PROFILE: StudyProfile = { speakingLanguages: [], level: null, board: null, school: null };

export const AccountSessionSchema = z.object({ user: AccountUserSchema, profile: StudyProfileSchema });
export type AccountSession = z.infer<typeof AccountSessionSchema>;

// ---------------------------------------------------------------- requests

export const SignupRequestSchema = z.object({
  name: z.string().trim().min(1).max(NAME_MAX),
  email: Email,
  password: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX),
});
export type SignupRequest = z.infer<typeof SignupRequestSchema>;

export const LoginRequestSchema = z.object({ email: Email, password: z.string().min(1).max(PASSWORD_MAX) });
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/** Name and study profile together; any subset. An older phone's `speakingLanguage` is read as its list. */
export const ProfileUpdateSchema = z.preprocess(
  withLanguages,
  StudyProfileShape.extend({ name: z.string().trim().min(1).max(NAME_MAX) }).partial(),
);
export type ProfileUpdate = z.infer<typeof ProfileUpdateSchema>;

/** `current` is required when the account already has a password. */
export const PasswordChangeSchema = z.object({
  current: z.string().max(PASSWORD_MAX).optional(),
  next: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX),
});
export type PasswordChange = z.infer<typeof PasswordChangeSchema>;

/** Which sign-in methods this server offers. Google needs its client keys; email needs the database. */
export const AuthProvidersResponseSchema = z.object({ email: z.boolean(), google: z.boolean() });
export type AuthProvidersResponse = z.infer<typeof AuthProvidersResponseSchema>;

// ---------------------------------------------------------------- sync: what an account keeps

/** A saved report and what the history list shows about it. Transcripts never leave the phone. */
export const SyncedReportMetaSchema = z.object({
  sessionId: z.string().min(1).max(64),
  startedAt: z.number().int(),
  durationMs: z.number().int().min(0),
  level: LevelSchema,
  title: z.string().max(400).nullable(),
  updatedAt: z.number().int(),
});
export type SyncedReportMeta = z.infer<typeof SyncedReportMetaSchema>;

export const SyncedReportSchema = SyncedReportMetaSchema.extend({ report: ReportSchema });
export type SyncedReport = z.infer<typeof SyncedReportSchema>;

export const SyncedReportListSchema = z.object({ reports: z.array(SyncedReportMetaSchema) });

/** The student's memory notes and preference, as one document (last write wins). */
export const SyncedMemorySchema = z.object({
  memories: z.array(MemorySchema).max(500),
  prefs: MemoryPrefsSchema,
  updatedAt: z.number().int(),
});
export type SyncedMemory = z.infer<typeof SyncedMemorySchema>;

/** How the student organises their sessions (src/shared/library.ts), as one document (last write wins). */
export const SyncedLibrarySchema = SessionLibrarySchema;
export type SyncedLibrary = z.infer<typeof SyncedLibrarySchema>;

// ---------------------------------------------------------------- routes

export const ACCOUNT_ROUTES = {
  providers: "/api/auth/providers",
  session: "/api/auth/session",
  signup: "/api/auth/signup",
  login: "/api/auth/login",
  logout: "/api/auth/logout",
  password: "/api/auth/password",
  oauthStart: (provider: AuthProvider) => `/api/auth/oauth/${provider}/start`,
  oauthCallback: (provider: AuthProvider) => `/api/auth/oauth/${provider}/callback`,
  profile: "/api/profile",
  account: "/api/account",
  reports: "/api/sync/reports",
  report: (sessionId: string) => `/api/sync/reports/${encodeURIComponent(sessionId)}`,
  /** A session's study tools (src/shared/study-tools.ts): GET { tools: SessionTools | null }; PUT keeps the newer of each. */
  tools: (sessionId: string) => `/api/sync/tools/${encodeURIComponent(sessionId)}`,
  memory: "/api/sync/memory",
  library: "/api/sync/library",
  syllabus: "/api/syllabus",
} as const;
