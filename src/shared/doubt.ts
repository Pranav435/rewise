/**
 * Live doubt detection contract (for the on-screen counter only). Owned by the orchestrator.
 * Implementation: src/core/doubt.ts (pure, TDD). The analysis pass over the full transcript
 * overrides this in the report.
 *
 * Rule: a doubt is parked where a trigger token appears (case-insensitive, word-bounded)
 * AND it is not inside a negation phrase AND at least 2 words of question content follow the
 * trigger, either later in the same segment or at the start of the next segment.
 * Each trigger occurrence parks at most one doubt. "doubt clear ho gaya" is not a parked doubt.
 */
import type { Segment } from "./segment";

export const DOUBT_TRIGGERS = ["doubt", "doubts", "dout", "daut", "डाउट", "डाउट्स", "डौट"] as const;

/**
 * Phrases that contain a trigger but park nothing. Matched case-insensitively after
 * collapsing whitespace and stripping punctuation. Both Roman and Devanagari forms
 * the speech provider may emit.
 */
export const DOUBT_NEGATIONS = [
  "no doubt",
  "no doubts",
  "without a doubt",
  "without any doubt",
  "beyond doubt",
  "have no doubt",
  "don't have any doubt",
  "dont have any doubt",
  "do not have any doubt",
  "don't have any doubts",
  "koi doubt nahi",
  "koi doubt nahin",
  "koi doubt nhi",
  "doubt nahi",
  "doubt nahin",
  "doubt nhi",
  "doubt clear",
  "doubt clear ho gaya",
  "doubt ho gaya clear",
  "कोई डाउट नहीं",
  "डाउट नहीं",
  "डाउट क्लियर",
] as const;

export interface ParkedDoubt {
  /** Segment where the trigger was spoken. */
  segmentId: string;
  /** The trigger plus the question content that follows it, verbatim. */
  quote: string;
}

/** Pure. Same segments in, same doubts out. */
export type DetectParkedDoubts = (segments: readonly Segment[]) => ParkedDoubt[];
