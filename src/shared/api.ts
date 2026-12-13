/**
 * HTTP API contract between the client and the Worker. Owned by the orchestrator.
 * Every request body and every response is validated with these schemas on both sides.
 * The server logs no transcript text and stores nothing.
 */
import { z } from "zod";
import { GapSchema, DoubtSchema, ReportSchema, TopicSchema } from "./report";
import { SegmentSchema } from "./segment";
import { LevelSchema } from "./level";
import { MaterialDigestSchema } from "./material";
import { LanguageProfileSchema } from "./language";
import { RECAP_MAX_SENTENCE_CHARS, TALK_MAX_TURNS_SENT, TALK_TURN_MAX_CHARS } from "./config";
import { CurriculumSchema } from "./syllabus";
import { TalkRoleSchema } from "./talk";
import {
  KnownMemorySchema,
  LEARNED_MEMORY_KINDS,
  LearnedMemoryKindSchema,
  MAX_MEMORIES,
  MemoryObservationSchema,
  MAX_OBSERVATIONS,
  StudentContextSchema,
} from "./memory";

// ---------------------------------------------------------------- errors

export const API_ERROR_CODES = [
  "bad_request",
  "too_large",
  "session_too_long",
  "unsupported_media",
  "speech_unavailable",
  "analysis_failed",
  "upstream_unavailable",
  "rate_limited",
  "internal",
  // accounts (src/server/accounts/routes.ts)
  "unauthorized",
  "forbidden",
  "conflict",
  "not_configured",
] as const;
export const ApiErrorSchema = z.object({
  error: z.enum(API_ERROR_CODES),
  message: z.string(),
  retryable: z.boolean(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

// ---------------------------------------------------------------- GET /api/health → { ok: true }

export const HealthResponseSchema = z.object({ ok: z.literal(true) });

// ---------------------------------------------------------------- GET /api/config

/** Which mode each provider is in. Never contains key values or key variable names. */
export const ConfigResponseSchema = z.object({
  speech: z.enum(["live", "mock"]),
  /** live = Workers AI; mock = fixture reports. */
  analysis: z.enum(["live", "mock"]),
  maxSessionMs: z.number().int().positive(),
  /**
   * Talk it through: "live" = one live voice conversation with Gemini (POST /api/talk/live); "classic" = the
   * recogniser, tutor turns and the phone's voices. Absent (a config cached before 2026-12-13): classic.
   */
  talk: z.enum(["live", "classic"]).optional(),
});
export type ConfigResponse = z.infer<typeof ConfigResponseSchema>;

// ---------------------------------------------------------------- POST /api/speech/token

/**
 * Mints a short-lived provider token so the browser can stream directly to the provider.
 * 503 { error: "speech_unavailable" } in mock mode; the client then uses the fake provider.
 */
export const SpeechTokenResponseSchema = z.object({
  provider: z.literal("deepgram"),
  /** Short-lived access token (Deepgram /v1/auth/grant JWT). */
  token: z.string().min(1),
  /** Epoch ms after which the token can no longer open a stream. */
  expiresAt: z.number().int(),
  /** Full wss:// URL including query parameters (model, language, encoding, sample_rate…). */
  url: z.url({ protocol: /^wss?$/ }),
});
export type SpeechTokenResponse = z.infer<typeof SpeechTokenResponseSchema>;

// ---------------------------------------------------------------- POST /api/material

/**
 * multipart/form-data: `file` (PDF ≤ MAX_PDF_BYTES ≤ MAX_PDF_PAGES, or an image already downscaled
 * client-side to ≤ 2000 px long edge), `sessionId`, `level`.
 * Errors: 413 too_large, 415 unsupported_media, 400 bad_request.
 */
export const MaterialResponseSchema = z.object({ digest: MaterialDigestSchema });
export type MaterialResponse = z.infer<typeof MaterialResponseSchema>;

// ---------------------------------------------------------------- POST /api/material/link (P1)

/**
 * JSON `{ url, sessionId, level }`. The server fetches the URL itself and digests it like a file:
 * - YouTube (youtube.com/watch, youtu.be, youtube.com/shorts): the video's caption track (English first,
 *   then Hindi, then any other language; auto-generated allowed) becomes the text; no captions → 415 unsupported_media
 *   "Rewise couldn't read this video's captions. Add a photo or PDF of your notes instead."
 * - Any other http(s) URL: text/html or text/plain only, ≤ LINK_MAX_BYTES, readable text extracted
 *   (scripts, styles, nav, footer removed), capped at LINK_MAX_TEXT_CHARS.
 * Safety: http/https only; no credentials in the URL; hosts that are localhost, *.local, *.internal,
 * IP literals in private/loopback/link-local ranges are refused (400 bad_request); at most
 * LINK_MAX_REDIRECTS redirects, each re-checked; LINK_FETCH_TIMEOUT_MS timeout → 502 upstream_unavailable.
 * The server stores nothing and logs only the host, sizes and timings.
 * Response: MaterialResponse with digest.kind "link", digest.url set, pages null.
 */
export const MaterialLinkRequestSchema = z.object({
  url: z.string().min(1).max(2048),
  sessionId: z.string().min(1),
  level: LevelSchema,
});
export type MaterialLinkRequest = z.infer<typeof MaterialLinkRequestSchema>;

// ---------------------------------------------------------------- POST /api/analyse

export const AnalyseRequestSchema = z.object({
  sessionId: z.string().min(1),
  level: LevelSchema,
  durationMs: z.number().int().min(0),
  segments: z.array(SegmentSchema),
  gaps: z.array(GapSchema),
  material: MaterialDigestSchema.nullable(),
  /**
   * What Rewise knows about the student (memory), when it is on. The outline and topic passes read only the
   * "hearing" notes, to read garbled words; doubt answers use the rest. Never changes a verdict.
   */
  student: StudentContextSchema.optional(),
  /** The student's board, when they chose one: the Worker holds the report to that board's cached syllabus. */
  curriculum: CurriculumSchema.optional(),
});
export type AnalyseRequest = z.infer<typeof AnalyseRequestSchema>;

/**
 * Response: 200 `application/x-ndjson`, one ReportEvent per line, in this order:
 *   outline → (topic | doubt)* in any order → done
 * or an `error` event at any point (then the stream ends).
 * An insufficient session goes straight to `done` with status "insufficient".
 * Request-level validation failures return a plain JSON ApiError with 4xx instead.
 */
export const OutlineTopicSchema = z.object({ id: z.string().min(1), title: z.string().min(1) });
export type OutlineTopic = z.infer<typeof OutlineTopicSchema>;

export const OutlineDoubtSchema = DoubtSchema.omit({ answer: true });
export type OutlineDoubt = z.infer<typeof OutlineDoubtSchema>;

export const ReportEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("outline"),
    topics: z.array(OutlineTopicSchema),
    doubts: z.array(OutlineDoubtSchema),
  }),
  z.object({ type: z.literal("topic"), topic: TopicSchema }),
  z.object({ type: z.literal("doubt"), doubt: DoubtSchema }),
  z.object({ type: z.literal("done"), report: ReportSchema }),
  z.object({ type: z.literal("error"), error: ApiErrorSchema }),
]);
export type ReportEvent = z.infer<typeof ReportEventSchema>;

// ---------------------------------------------------------------- POST /api/resource

/**
 * Resources are generated on tap and streamed as `text/plain; charset=utf-8` (chunked).
 * - exam-answer: the student's own explanation of one topic rewritten as an exam-ready
 *   answer in English, gaps filled, wrong parts corrected, ≤ 200 words (AC7).
 * - gap-fix (P1): a short fix for one missed/partial/wrong key point, in the student's mix.
 * - practice (P1): 4 to 6 practice questions on only that topic's gaps, of the types the student picked
 *   (PRACTICE_TYPES), in the tagged text format parsed by src/client/ui/resources/practice.ts.
 * - recap (P1): a ~2 minute spoken recap script of the whole report, read aloud by a voice (see /api/recap/*).
 */
export const RESOURCE_KINDS = ["exam-answer", "gap-fix", "practice", "recap"] as const;
export const ResourceKindSchema = z.enum(RESOURCE_KINDS);
export type ResourceKind = z.infer<typeof ResourceKindSchema>;

/** The kinds of practice question a student can ask for. Absent from older clients: short and long answers only. */
export const PRACTICE_TYPES = ["mcq", "true-false", "fill-blank", "short", "long"] as const;
export const PracticeTypeSchema = z.enum(PRACTICE_TYPES);
export type PracticeType = z.infer<typeof PracticeTypeSchema>;

const ResourceBase = {
  level: LevelSchema,
  /** The student's own words relevant to the request (topic segments joined), ≤ 6000 words. */
  transcript: z.string(),
  material: MaterialDigestSchema.nullable(),
  /**
   * The session's language mix, measured on the phone from its segments (src/core/language.ts), where the speech
   * provider's per-word language tags are still available. Absent from older clients: the server then measures
   * `transcript`.
   */
  language: LanguageProfileSchema.optional(),
  /** What Rewise knows about the student (memory), when it is on: notes, and earlier results on these topics. */
  student: StudentContextSchema.optional(),
  /** The student's board, when they chose one (as for /api/analyse). */
  curriculum: CurriculumSchema.optional(),
};

export const ResourceRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exam-answer"), topic: TopicSchema, ...ResourceBase }),
  z.object({ kind: z.literal("gap-fix"), topic: TopicSchema, keyPointId: z.string().min(1), ...ResourceBase }),
  z.object({
    kind: z.literal("practice"),
    topic: TopicSchema,
    types: z.array(PracticeTypeSchema).min(1).max(PRACTICE_TYPES.length).optional(),
    ...ResourceBase,
  }),
  z.object({ kind: z.literal("recap"), report: ReportSchema, ...ResourceBase }),
]);
export type ResourceRequest = z.infer<typeof ResourceRequestSchema>;

// ---------------------------------------------------------------- POST /api/practice/check

/**
 * Checks a student's written answer to one practice question (short, long, or a fill-in-the-blank the phone could
 * not match itself) against its model answer. Multiple choice and true/false are checked on the phone. JSON in and out.
 */
export const PracticeCheckRequestSchema = z.object({
  level: LevelSchema,
  topic: z.string().min(1).max(300),
  type: PracticeTypeSchema,
  question: z.string().min(1).max(2000),
  modelAnswer: z.string().min(1).max(2000),
  answer: z.string().min(1).max(4000),
});
export type PracticeCheckRequest = z.infer<typeof PracticeCheckRequestSchema>;

export const PRACTICE_VERDICTS = ["correct", "partly", "wrong"] as const;
export const PracticeCheckResponseSchema = z.object({
  verdict: z.enum(PRACTICE_VERDICTS),
  /** One to three sentences to the student: what was right, and what was missing or wrong. */
  feedback: z.string().min(1).max(1200),
});
export type PracticeCheckResponse = z.infer<typeof PracticeCheckResponseSchema>;

// ---------------------------------------------------------------- POST /api/recap/speech

/**
 * The recap is shown in Roman script (decision 10), but no voice pronounces Romanised Hindi (or Tamil, Bengali, ...)
 * well, and the neural voices skip or garble Latin-script words. So before it is read aloud it becomes a speech
 * script, sentence for sentence, written entirely in the voice's own script: Hindi, and the English terms in it, in
 * Devanagari; Tamil and its English terms in Tamil script; and so on.
 * The route takes the recap as paragraphs of sentences, split on the phone (splitParagraphs in
 * src/client/audio/recap-player.ts), so the phone can highlight the sentence being read.
 */
const RecapParagraphsSchema = z
  .array(z.array(z.string().min(1).max(RECAP_MAX_SENTENCE_CHARS)).min(1).max(40))
  .min(1)
  .max(20);

export const RecapSpeechRequestSchema = z.object({
  paragraphs: RecapParagraphsSchema,
  /** The session's language mix (as for resources); picks the voice language when the text alone cannot. */
  language: LanguageProfileSchema.optional(),
});
export type RecapSpeechRequest = z.infer<typeof RecapSpeechRequestSchema>;

/** Same shape as the request: one speech sentence for every recap sentence. */
export const RecapSpeechResponseSchema = z.object({
  /** ISO 639-1 language of the voice that should read it, e.g. "hi" for Hinglish, "en" for English. */
  lang: z.string().regex(/^[a-z]{2,3}$/),
  paragraphs: z.array(z.array(z.string())),
});
export type RecapSpeechResponse = z.infer<typeof RecapSpeechResponseSchema>;

// ---------------------------------------------------------------- POST /api/tutor (Talk it through, decision 32)

/** One turn of a conversation as a tutor request carries it. */
export const TutorTurnSchema = z.object({
  role: TalkRoleSchema,
  text: z.string().min(1).max(TALK_TURN_MAX_CHARS),
  /** A tutor turn the student cut off: `text` is the reply as shown, `said` how much of it was read aloud (all when absent). */
  interrupted: z.boolean().optional(),
  said: z.number().int().min(0).max(TALK_TURN_MAX_CHARS).optional(),
});
export type TutorTurn = z.infer<typeof TutorTurnSchema>;

/**
 * One tutor turn of a spoken conversation about a report. `turns` is the conversation so far, oldest first: empty to
 * open it (the tutor speaks first), else it ends with the student's turn to answer. The server stores nothing.
 */
export const TutorRequestSchema = z.object({
  level: LevelSchema,
  report: ReportSchema,
  /** The start of the session's transcript (how they speak), ≤ TALK_TRANSCRIPT_WORDS words; may be empty. */
  transcript: z.string(),
  material: MaterialDigestSchema.nullable(),
  /** The session's language mix (as for resources). */
  language: LanguageProfileSchema.optional(),
  /** The language mix of what the student has said in this conversation, measured on the phone. */
  talkLanguage: LanguageProfileSchema.optional(),
  /**
   * The mix of their newest turn alone, measured on the phone from the recogniser's word tags: when they switch
   * language partway, the reply follows. Absent (an older phone): read from the newest turn's text.
   */
  latestLanguage: LanguageProfileSchema.optional(),
  /** What Rewise knows about the student (memory), when it is on: notes, and earlier results on these topics. */
  student: StudentContextSchema.optional(),
  curriculum: CurriculumSchema.optional(),
  turns: z.array(TutorTurnSchema).max(TALK_MAX_TURNS_SENT),
});
export type TutorRequest = z.infer<typeof TutorRequestSchema>;

/**
 * Response: 200 `application/x-ndjson`, one TutorEvent per line: `voice` (before the first sentence), then each
 * `sentence` of the reply in order as soon as it is written, then `done`; or `error` at any point (then the stream
 * ends). A sentence carries what is shown (`text`, in the student's script: Hindi in Roman letters) and what the voice
 * reads (`speech`, written in the voice's own script, as for the recap; the same as `text` when nothing needed it).
 * Request-level validation failures return a plain JSON ApiError with 4xx instead.
 */
export const TutorEventSchema = z.discriminatedUnion("type", [
  /** ISO 639-1 language of the voice that should read the reply, e.g. "hi" or "en". */
  z.object({ type: z.literal("voice"), lang: z.string().regex(/^[a-z]{2,3}$/) }),
  z.object({ type: z.literal("sentence"), text: z.string().min(1), speech: z.string().min(1) }),
  z.object({ type: z.literal("done") }),
  z.object({ type: z.literal("error"), error: ApiErrorSchema }),
]);
export type TutorEvent = z.infer<typeof TutorEventSchema>;

// ---------------------------------------------------------------- POST /api/talk/live (Talk it through, live voice)

/**
 * Opens a live voice conversation: the same body as a tutor turn (the conversation so far, empty for a new one, may
 * end with either role), answered with a short-lived Gemini Live token whose setup the server has locked: the model,
 * the voice, and the tutor's instructions (report, memory, syllabus, language), so neither the key nor the prompt
 * reaches the phone. The phone connects to `url` and streams the microphone. 503 `not_configured` when it is not
 * set up: the phone uses the classic conversation.
 */
export const LiveTalkResponseSchema = z.object({
  /** Full wss:// URL with the token. */
  url: z.url({ protocol: /^wss?$/ }),
  /** The setup message's model ("models/gemini-4-live"); the token's locked setup wins over anything else sent. */
  model: z.string().min(1),
  /** Epoch ms after which the token can no longer open a session. */
  expiresAt: z.number().int(),
});
export type LiveTalkResponse = z.infer<typeof LiveTalkResponseSchema>;

// ---------------------------------------------------------------- POST /api/memory/learn

/**
 * After a complete report, the phone asks what this session shows about the student. JSON in, JSON out; the server
 * stores nothing (the phone merges the answer into its notes: src/core/memory.ts applyLearning). Reads at most
 * LEARN_MAX_WORDS of the transcript. Sessions too short to analyse, and reports that are not complete, return
 * nothing without calling the model.
 */
export const LearnMemoryRequestSchema = z.object({
  level: LevelSchema,
  segments: z.array(SegmentSchema),
  report: ReportSchema,
  language: LanguageProfileSchema.optional(),
  /** The notes the phone has now, so the session can confirm, sharpen or retire them. */
  memories: z.array(KnownMemorySchema).max(MAX_MEMORIES),
  /** The kinds of note this phone can keep. Absent from phones older than "words": FIRST_LEARNED_KINDS. */
  kinds: z.array(LearnedMemoryKindSchema).max(LEARNED_MEMORY_KINDS.length).optional(),
  /**
   * Learning from a conversation (Talk it through) instead of the session itself: the turns to read, oldest first.
   * `segments` then holds only the student's new turns (what notes may quote), and `report` the session's report.
   */
  conversation: z.array(TutorTurnSchema).max(TALK_MAX_TURNS_SENT * 2).optional(),
});
export type LearnMemoryRequest = z.infer<typeof LearnMemoryRequestSchema>;

export const LearnMemoryResponseSchema = z.object({
  observations: z.array(MemoryObservationSchema).max(MAX_OBSERVATIONS),
  /** Ids of learned notes this session showed are no longer true. Never a student's own note. */
  outdated: z.array(z.string().min(1).max(64)).max(MAX_MEMORIES),
});
export type LearnMemoryResponse = z.infer<typeof LearnMemoryResponseSchema>;

// ---------------------------------------------------------------- route table

export const API_ROUTES = {
  health: "/api/health",
  config: "/api/config",
  speechToken: "/api/speech/token",
  material: "/api/material",
  materialLink: "/api/material/link",
  analyse: "/api/analyse",
  resource: "/api/resource",
  recapSpeech: "/api/recap/speech",
  practiceCheck: "/api/practice/check",
  memoryLearn: "/api/memory/learn",
  syllabus: "/api/syllabus",
  tutor: "/api/tutor",
  talkLive: "/api/talk/live",
} as const;
