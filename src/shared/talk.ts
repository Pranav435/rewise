/**
 * Talk it through (decision 32): after a report, the student talks with Rewise out loud: asks doubts, asks for
 * something again, explains it back. Rewise answers aloud in their own language mix and way of talking, using what
 * it knows about them (memory) and the report. Vocabulary: GLOSSARY.md ("Conversation").
 *
 * Where it lives (decision 7 holds): a conversation is the student's own words, like a transcript, so it is kept only
 * on the phone, with its session (IndexedDB, src/client/storage/idb.ts), and deleted with it. It is never stored on
 * the server or synced to an account. Each tutor turn sends the turns so far to POST /api/tutor, which stores nothing.
 *
 * Memory: Rewise learns from what the student said in a conversation the way it learns from a session
 * (POST /api/memory/learn with `conversation`), once per new stretch of turns (`learnedUntil`), when memory is on.
 */
import { z } from "zod";
import { TALK_MAX_STORED_TURNS, TALK_TURN_MAX_CHARS } from "./config";
import { LanguageProfileSchema } from "./language";

/**
 * The live voice conversation (src/client/talk/live.ts) sends this as text to make Rewise open a new conversation;
 * the instructions (src/server/analysis/prompts.ts tutorPrompt, live) say what to do with it.
 */
export const LIVE_OPEN_SIGNAL = "[begin]";

export const TALK_ROLES = ["student", "tutor"] as const;
export const TalkRoleSchema = z.enum(TALK_ROLES);
export type TalkRole = z.infer<typeof TalkRoleSchema>;

/** How a tutor turn was spoken (TalkTurn.spoken). */
export const TalkSpokenSchema = z.object({
  lang: z.string().min(1).max(16),
  sentences: z
    .array(z.object({ text: z.string().min(1).max(TALK_TURN_MAX_CHARS), speech: z.string().min(1).max(TALK_TURN_MAX_CHARS * 2) }))
    .min(1)
    .max(80),
});
export type TalkSpoken = z.infer<typeof TalkSpokenSchema>;

export const TalkTurnSchema = z.object({
  /** Unique within the conversation (a UUID). */
  id: z.string().min(1).max(64),
  role: TalkRoleSchema,
  /** What was said: the student's words as recognised (or typed), or the tutor's reply as shown. */
  text: z.string().min(1).max(TALK_TURN_MAX_CHARS),
  /** Epoch ms. */
  at: z.number().int().min(0),
  /**
   * A tutor turn the student cut off (by talking, typing or Interrupt). `text` is the reply as far as it had been
   * written and shown; `said` says how much of it was read aloud before they did.
   */
  interrupted: z.boolean().optional(),
  /**
   * Interrupted tutor turns: how many characters of `text` were read aloud; the rest stayed on screen, unsaid. Absent:
   * all of it was said (and conversations saved before 2026-12-12 kept only what was said).
   */
  said: z.number().int().min(0).max(TALK_TURN_MAX_CHARS).optional(),
  /** Student turns: typed rather than spoken. */
  typed: z.boolean().optional(),
  /** Spoken student turns: the language mix measured from the recogniser's word tags (src/core/language.ts). */
  language: LanguageProfileSchema.optional(),
  /**
   * Tutor turns: the reply as the voice read it, so the speaker button plays it again just as it was said (owner,
   * 2026-12-13), all of it, even when the student cut it off. Each sentence as shown and in the voice's script, and the
   * voice's language. Kept on the phone with the turn; never sent to the server (a tutor request carries text only).
   * Absent for turns saved before then: those are read from `text`.
   */
  spoken: TalkSpokenSchema.optional(),
});
export type TalkTurn = z.infer<typeof TalkTurnSchema>;

export const ConversationSchema = z.object({
  /** The session whose report the conversation is about: one conversation per session, deleted with it. */
  sessionId: z.string().min(1),
  /** Whose it is (src/shared/memory.ts owners): only its owner sees or continues it. */
  owner: z.string().min(1),
  turns: z.array(TalkTurnSchema).max(TALK_MAX_STORED_TURNS),
  startedAt: z.number().int().min(0),
  updatedAt: z.number().int().min(0),
  /**
   * Memory: the time (`at`) of the newest student turn Rewise has learned from; later turns are new to it. A time,
   * not a count, so it still holds after the oldest turns are dropped. Absent: nothing learned yet.
   */
  learnedUntil: z.number().int().min(0).optional(),
});
export type Conversation = z.infer<typeof ConversationSchema>;

/** A conversation's newest turns within the stored limit (the oldest go first). */
export function keepNewestTurns(turns: readonly TalkTurn[]): TalkTurn[] {
  return turns.slice(Math.max(0, turns.length - TALK_MAX_STORED_TURNS));
}
