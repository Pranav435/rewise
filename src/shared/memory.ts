/**
 * Memory: what Rewise learns about one student across sessions, so that answers, gap fixes and recaps sound like
 * them and the analysis reads their words better. Vocabulary: GLOSSARY.md ("Memory", "Note").
 *
 * Where it lives (decision 7 holds): notes are stored only on the phone (MemoryRepository, src/shared/storage.ts;
 * IndexedDB in src/client/storage/idb.ts). The server stores nothing: after a report, the phone sends the session and
 * its current notes to POST /api/memory/learn, which returns what this session shows; and every request that writes
 * for the student carries the relevant notes as `student` (StudentContext). The student can read, add, forget or
 * switch off notes at any time.
 *
 * Built for optional sign-in later (not built yet): notes belong to an owner (DEVICE_OWNER today; an account once a
 * student signs in), ids are globally unique and every note carries updatedAt, so a device's notes can be merged into
 * an account and synced (newest updatedAt wins; a sync will also need tombstones for forgotten ids). Learning is a pure
 * server function of (session, notes), so a signed-in route can load the notes itself instead of taking them from the
 * phone. Without sign-in nothing changes: the device is the owner.
 *
 * What it never does: change a verdict. The examiner sees only "hearing" notes (how speech recognition writes this
 * student's words), and is told they are for reading garbled words, never evidence.
 */
import { z } from "zod";
import { LanguageProfileSchema } from "./language";

/** The owner of notes stored on this phone when no one is signed in (the only owner until sign-in exists). */
export const DEVICE_OWNER = "device";

export const MEMORY_KINDS = [
  /**
   * Register and habits as a speaker: casual or formal, pace and sentence shape, how they talk to their listener (the
   * form of "you" they use). Not the language mix: that is measured, never noted.
   */
  "speaking",
  /**
   * Their own words, quoted as the transcript writes them: the fillers and connectives they lean on, their names and
   * recurring analogies for things, and the terms they use for science words (English, or their language's textbook
   * term). Every text Rewise writes for them borrows these, so it sounds like their own voice coming back.
   */
  "words",
  /** How they build an explanation: order, analogies, depth, pace. */
  "explaining",
  /** Subjects, board or exam, what they are working towards. */
  "studying",
  /** Their world outside study, as they mention it in examples (cricket, cooking, a game). */
  "interests",
  /** A misconception they stated, or a kind of thing they tend to leave out. */
  "mixups",
  /** What they do well, specifically. */
  "strengths",
  /** A word speech recognition gets wrong for them, and what they meant. */
  "hearing",
  /** Something the student wrote themselves. */
  "told",
] as const;
export const MemoryKindSchema = z.enum(MEMORY_KINDS);
export type MemoryKind = z.infer<typeof MemoryKindSchema>;

/** Kinds the learning call may produce ("told" is only ever written by the student). */
export const LEARNED_MEMORY_KINDS = ["speaking", "words", "explaining", "studying", "interests", "mixups", "strengths", "hearing"] as const;
export const LearnedMemoryKindSchema = z.enum(LEARNED_MEMORY_KINDS);
/**
 * The kinds a phone from before "words" (2026-11-30) can keep. Such a phone sends no `kinds` with a learning request
 * and rejects a whole answer that holds any other kind, so the server never sends it one.
 */
export const FIRST_LEARNED_KINDS: readonly LearnedMemoryKind[] = ["speaking", "explaining", "studying", "interests", "mixups", "strengths", "hearing"];
export type LearnedMemoryKind = z.infer<typeof LearnedMemoryKindSchema>;

/** Headings on the memory screen. Written to the student. */
export const MEMORY_KIND_LABELS: Readonly<Record<MemoryKind, string>> = {
  told: "What you told Rewise",
  speaking: "How you talk",
  words: "Words you use",
  explaining: "How you explain",
  studying: "What you're studying",
  interests: "Your world",
  strengths: "What you do well",
  mixups: "What trips you up",
  hearing: "Words Rewise mishears",
};
/** Order of the groups on the memory screen. */
export const MEMORY_KIND_ORDER: readonly MemoryKind[] = ["told", "speaking", "words", "explaining", "studying", "interests", "strengths", "mixups", "hearing"];

/** One note, about 25 words. */
export const MEMORY_TEXT_MAX = 160;
/** Learned notes kept per owner; past this the least-seen, oldest ones go first. */
export const MAX_LEARNED_MEMORIES = 48;
/** Notes the student can write themselves. */
export const MAX_TOLD_MEMORIES = 8;
export const MAX_MEMORIES = MAX_LEARNED_MEMORIES + MAX_TOLD_MEMORIES;
/** What one session may add or confirm. */
export const MAX_OBSERVATIONS = 8;
/** Earlier results on the topics of one request (recap: every topic of the report). */
export const MAX_TOPIC_HISTORY = 6;
/** Transcript words the learning call reads (keeps it cheap: the start of a long session shows the habits). */
export const LEARN_MAX_WORDS = 3000;

export const MemorySchema = z.object({
  /** Globally unique (a UUID), so notes from two owners can be merged without collisions. */
  id: z.string().min(1).max(64),
  kind: MemoryKindSchema,
  text: z.string().min(1).max(MEMORY_TEXT_MAX),
  /** "learned" from sessions, or written by the "student". */
  source: z.enum(["learned", "student"]),
  /** Sessions that showed it (empty for the student's own notes). Deleting a session removes its id. */
  sessionIds: z.array(z.string().min(1)),
  createdAt: z.number().int().min(0),
  /** Last change, epoch ms: the merge rule for a future sync. */
  updatedAt: z.number().int().min(0),
});
export type Memory = z.infer<typeof MemorySchema>;

/** Per-owner memory preferences (they follow the notes' owner, not the device). */
export interface MemoryPrefs {
  /** Off: Rewise neither learns new notes nor uses the ones it has (they are kept until forgotten). */
  enabled: boolean;
}
export const DEFAULT_MEMORY_PREFS: MemoryPrefs = { enabled: true };

/** Most sessions a note is said to have been seen in (the count is a weight, not a record). */
export const MAX_SEEN = 1000;

/** A note as a prompt sees it. */
export const PromptMemorySchema = z.object({
  kind: MemoryKindSchema,
  text: z.string().min(1).max(MEMORY_TEXT_MAX),
  /**
   * Learned notes: how many sessions showed it. A note heard in many sessions is leaned on; one heard once is used
   * lightly. Absent on the student's own notes (and from phones older than the count).
   */
  seen: z.number().int().min(0).max(MAX_SEEN).optional(),
});
export type PromptMemory = z.infer<typeof PromptMemorySchema>;

/** The student's most recent earlier result on one topic of this request, matched by title. */
export const TopicHistorySchema = z.object({
  /** The topic's title in this report. */
  topic: z.string().min(1).max(200),
  daysAgo: z.number().int().min(0).max(100_000),
  /** Key point statements they missed or explained only partly last time. */
  missed: z.array(z.string().min(1).max(400)).max(8),
  /** Key point statements they got wrong last time. */
  wrong: z.array(z.string().min(1).max(400)).max(8),
});
export type TopicHistory = z.infer<typeof TopicHistorySchema>;

/**
 * What a request knows about the student. Optional on every request (absent when memory is off or empty); each
 * prompt uses only the kinds it needs (src/server/analysis/prompts.ts).
 */
export const StudentContextSchema = z.object({
  memories: z.array(PromptMemorySchema).max(MAX_MEMORIES),
  history: z.array(TopicHistorySchema).max(MAX_TOPIC_HISTORY).optional(),
  /** Their mix across recent sessions; used only when this session has too little speech to measure. */
  usualLanguage: LanguageProfileSchema.optional(),
});
export type StudentContext = z.infer<typeof StudentContextSchema>;

/** The student's newest earlier result on one topic of a report (matched by title), for "Last time" and prompts. */
export interface EarlierResult {
  sessionId: string;
  /** When that session started, epoch ms. */
  startedAt: number;
  band: 0 | 1 | 2 | 3;
  /** Statements they missed or explained only partly then. */
  missed: string[];
  /** Statements they got wrong then. */
  wrong: string[];
}

/** A note as the learning call sees it: id, so the session can confirm or retire it. */
export const KnownMemorySchema = z.object({
  id: z.string().min(1).max(64),
  kind: MemoryKindSchema,
  text: z.string().min(1).max(MEMORY_TEXT_MAX),
  source: z.enum(["learned", "student"]),
  /** Sessions that showed it, so the learning call knows which notes are established. */
  seen: z.number().int().min(0).max(MAX_SEEN).optional(),
});
export type KnownMemory = z.infer<typeof KnownMemorySchema>;

export const MemoryObservationSchema = z.object({
  kind: LearnedMemoryKindSchema,
  text: z.string().min(1).max(MEMORY_TEXT_MAX),
  /** The id of an existing learned note this session showed again (its text may be sharpened), or null for a new one. */
  sameAs: z.string().min(1).max(64).nullable(),
});
export type MemoryObservation = z.infer<typeof MemoryObservationSchema>;
