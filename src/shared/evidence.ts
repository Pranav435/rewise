/**
 * Evidence check contract (prompt.md §6 analysis rules). Owned by the orchestrator.
 * Implementation: src/core/evidence.ts (pure, TDD). Runs on the server after every topic pass.
 *
 * normalise(s): lowercase (Unicode-aware; Devanagari unchanged), replace curly quotes and
 *   dashes with ASCII, strip punctuation except word-internal apostrophes and hyphens,
 *   collapse whitespace, trim.
 * Rule, for each key point with verdict solid | partial | wrong:
 *   1. exact:   normalise(transcript) contains normalise(evidence)  → evidence becomes the matching
 *               span of the ORIGINAL transcript (so stored evidence is always a literal substring).
 *   2. repair:  find the contiguous transcript window (in words, same length as the evidence
 *               ±30%) with the highest token-overlap F1 against the evidence; if F1 ≥ 0.85,
 *               replace evidence with that window's ORIGINAL transcript text → keep verdict.
 *   3. reject:  verdict → "missed", evidence → null, correction → null.
 * Missed key points: evidence and correction forced to null.
 * Doubts: same check on `quote`; a doubt whose quote fails exact and repair is dropped.
 */
import type { KeyPoint } from "./report";

export type EvidenceOutcome = "exact" | "repaired" | "rejected" | "not-applicable";

export interface EvidenceCheckResult {
  keyPoint: KeyPoint;
  outcome: EvidenceOutcome;
}

export const EVIDENCE_REPAIR_MIN_F1 = 0.85;
export const EVIDENCE_WINDOW_SLACK = 0.3;

export type NormaliseText = (text: string) => string;
export type CheckEvidence = (transcript: string, keyPoint: KeyPoint) => EvidenceCheckResult;
/** Returns the original transcript span for a quote (exact or repaired), or null. */
export type LocateQuote = (transcript: string, quote: string) => string | null;
