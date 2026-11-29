/**
 * Golden eval fixture format and scoring rules. Owned by the orchestrator.
 * Fixtures and their expectations (evals/golden/*.json) are edited by the orchestrator only.
 * An implementer never edits a fixture, an expectation or a prompt to make the eval pass.
 *
 * Loading: each `lines[i]` becomes one Segment (id `s${i}`, seq i). Timing is synthetic:
 * 400 ms per word, 300 ms pause between segments, first segment starts at 500 ms.
 * durationMs = last segment endMs + 1000 unless `durationMs` is given.
 *
 * Scoring (evals/score.ts implements exactly this):
 *  1. Status: report.status must equal expected.status.
 *  2. Topic match: an expected topic matches the first unused report topic whose lowercased
 *     title contains any `titleAny` term. Unmatched expected topics are reported (not scored).
 *  3. Key point match: for each expected key point, in listed order, take the first unused
 *     generated key point, searching the matched topic first and then every topic, whose
 *     lowercased `statement` satisfies `match`: for EVERY inner group, at least one term is a
 *     substring. Unmatched → counts as a disagreement ("not found").
 *  4. Agreement: matched and generated verdict ∈ expected `verdict` (string or list).
 *     Verdict agreement = agreements / expected key points, pooled over all fixtures.
 *  5. False wrong: a generated key point with verdict "wrong" that is either unmatched or matched
 *     to an expected key point whose accepted verdicts exclude "wrong". Fixtures with
 *     `noWrong: true` must have zero generated "wrong" verdicts of any kind.
 *  6. Source: where an expected key point sets `source`, the matched key point's source must equal it.
 *  7. Doubts: each expected doubt matches the first unused report doubt whose lowercased
 *     question + " " + quote satisfies `match` (same group rule). Unmatched → missed doubt.
 *     Report doubts left unmatched → false doubts. Answer check (soft, reported): the matched
 *     doubt's lowercased answer contains any `answerAny` term.
 *  8. Correction check (soft, reported): where `correctionAny` is set, the matched key point's
 *     lowercased correction contains any term.
 *  9. Exact fixtures (`exact: true`): every expected key point agrees, every doubt is found with
 *     its answer check passing, every correction check passes, zero false doubts, zero false wrong.
 * 10. Beyond level: where a fixture lists `beyondLevel` terms (content the NCERT syllabus first teaches in a later
 *     class than the fixture's level), any generated key point whose lowercased statement contains one is a
 *     beyond-level key point. Terms are picked only where the syllabus boundary is unambiguous.
 *
 * Gate (npm run eval exits non-zero unless all hold):
 *   verdict agreement ≥ 0.85; zero false wrong on noWrong fixtures; zero missed doubts;
 *   zero false doubts; every status correct; every exact fixture exact; every source check passes;
 *   zero beyond-level key points.
 */
import type { Level } from "../src/shared/level";
import type { MaterialDigest } from "../src/shared/material";
import type { ReportStatus, Verdict, KeyPointSource } from "../src/shared/report";

export type Trap =
  | "reference-session"
  | "informal-correct"
  | "confident-wrong"
  | "doubt-word-no-question"
  | "three-topics"
  | "near-silent"
  | "transcription-errors"
  | "material"
  | "devanagari"
  | "doubt-negation"
  /** An Indian language other than Hindi, in its own script as the recogniser writes it. */
  | "indian-language"
  /** A doubt parked in the student's own words, without the trigger word (decision 27). */
  | "natural-doubt"
  /** Words that sound like a doubt but are not one: rhetorical questions, hedges, past confusion, word searches. */
  | "doubt-lookalike";

/** Every inner array is an OR-group; all groups must hit. */
export type MatchGroups = string[][];

export interface ExpectedKeyPoint {
  label: string;
  match: MatchGroups;
  verdict: Verdict | Verdict[];
  source?: KeyPointSource;
  correctionAny?: string[];
}

export interface ExpectedTopic {
  label: string;
  titleAny: string[];
  keyPoints: ExpectedKeyPoint[];
}

export interface ExpectedDoubt {
  label: string;
  match: MatchGroups;
  answerAny: string[];
}

export interface GoldenFixture {
  id: string;
  description: string;
  subject: string;
  level: Level;
  traps: Trap[];
  lines: string[];
  durationMs?: number;
  material: MaterialDigest | null;
  noWrong?: boolean;
  exact?: boolean;
  /** Rule 10: lowercase terms that mark a key point as beyond the fixture's level. */
  beyondLevel?: string[];
  expected: {
    status: ReportStatus;
    topics: ExpectedTopic[];
    doubts: ExpectedDoubt[];
  };
}
