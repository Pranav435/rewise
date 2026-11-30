/**
 * Accounts: sign-in, the student's profile, and what a signed-in account keeps (reports, memory and how the sessions
 * are organised, synced).
 * Shared by the Worker (src/server/accounts) and the phone (src/client/account). Every body is validated with
 * these schemas on both sides.
 *
 * Without an account ("continue without signing in") nothing is kept: reports last for the visit only.
 */
import { z } from "zod";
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

// ---------------------------------------------------------------- speaking language

/**
 * The language the student speaks in sessions: the mix most students speak, and each language Rewise listens in
 * (src/shared/language.ts SPOKEN_LANGS). It picks how the speech model listens (DEEPGRAM_LISTEN). Each Indian
 * language is named in its own script too, so a student finds theirs at a glance.
 */
export const SPEAKING_LANGUAGES = {
  // Deepgram's code-switching model: English mixed with Hindi, Bengali, Marathi, Gujarati, Tamil, Telugu or Kannada.
  hinglish: "English and an Indian language, mixed",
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
export const SpeakingLanguageSchema = z.enum(Object.keys(SPEAKING_LANGUAGES) as [SpeakingLanguage, ...SpeakingLanguage[]]);

/** One Indian language, as spoken in a classroom: the code-switching model, expecting that language and English. */
const withEnglish = (lang: string) => ({ language: "multi", hints: [lang, "en"] }) as const;

/**
 * How Deepgram listens for each speaking language: its `language` parameter and, for the code-switching model
 * ("multi"), the languages it should expect. English and Hindi have nova-3 models of their own. The other Indian
 * languages use the code-switching model told to expect that language and English, since students mix English terms
 * in; each of those codes is in Deepgram's multilingual table (a code missing there rejects the stream). The mix
 * expects every language Rewise supports (src/shared/speech.ts DEEPGRAM_LANGUAGE_HINTS).
 */
export const DEEPGRAM_LISTEN: Readonly<Record<SpeakingLanguage, { language: string; hints?: readonly string[] }>> = {
  hinglish: { language: "multi" },
  en: { language: "en" },
  hi: { language: "hi" },
  bn: withEnglish("bn"),
  mr: withEnglish("mr"),
  gu: withEnglish("gu"),
  ta: withEnglish("ta"),
  te: withEnglish("te"),
  kn: withEnglish("kn"),
};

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
export const StudyProfileSchema = z.object({
  speakingLanguage: SpeakingLanguageSchema.nullable(),
  level: LevelSchema.nullable(),
  board: BoardSchema.nullable(),
  school: z.string().trim().max(SCHOOL_MAX).nullable(),
});
export type StudyProfile = z.infer<typeof StudyProfileSchema>;
export const EMPTY_STUDY_PROFILE: StudyProfile = { speakingLanguage: null, level: null, board: null, school: null };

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

/** Name and study profile together; any subset. */
export const ProfileUpdateSchema = StudyProfileSchema.extend({ name: z.string().trim().min(1).max(NAME_MAX) }).partial();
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
  memory: "/api/sync/memory",
  library: "/api/sync/library",
  syllabus: "/api/syllabus",
} as const;
