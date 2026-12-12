import {
  EVIDENCE_REPAIR_MIN_F1,
  EVIDENCE_WINDOW_SLACK,
  type CheckEvidence,
  type EvidenceCheckResult,
  type EvidenceOutcome,
  type LocateQuote,
  type NormaliseText,
} from "@shared/evidence";
import type { KeyPoint } from "@shared/report";

interface Token {
  norm: string;
  start: number;
  end: number;
}

/** Words, with word-internal apostrophes (straight or curly) and hyphens kept. */
const WORD = /[\p{L}\p{M}\p{N}]+(?:['’‘‐-][\p{L}\p{M}\p{N}]+)*/gu;

const normToken = (raw: string): string => raw.toLowerCase().replace(/[’‘]/g, "'").replace(/‐/g, "-");

const tokenise = (text: string): Token[] =>
  Array.from(text.matchAll(WORD), (m) => ({ norm: normToken(m[0]), start: m.index, end: m.index + m[0].length }));

export const normaliseText: NormaliseText = (text) =>
  tokenise(text)
    .map((t) => t.norm)
    .join(" ");

type Located = { kind: "exact" | "repaired"; span: string } | null;

/** F1 of a window of `windowLength` tokens sharing `overlap` tokens (counted with multiplicity) with the quote. */
const f1 = (overlap: number, windowLength: number, quoteLength: number): number => {
  if (overlap === 0) return 0;
  const precision = overlap / windowLength;
  const recall = overlap / quoteLength;
  return (2 * precision * recall) / (precision + recall);
};

const locate = (transcript: string, quote: string): Located => {
  const wanted = tokenise(quote).map((t) => t.norm);
  const tokens = tokenise(transcript);
  const n = wanted.length;
  if (n === 0 || tokens.length === 0) return null;
  const span = (from: number, len: number) => transcript.slice(tokens[from]!.start, tokens[from + len - 1]!.end);

  for (let i = 0; i + n <= tokens.length; i++) {
    if (wanted.every((w, j) => tokens[i + j]!.norm === w)) return { kind: "exact", span: span(i, n) };
  }

  const counts = new Map<string, number>();
  for (const w of wanted) counts.set(w, (counts.get(w) ?? 0) + 1);
  const minLen = Math.max(1, Math.ceil(n * (1 - EVIDENCE_WINDOW_SLACK)));
  const maxLen = Math.max(minLen, Math.floor(n * (1 + EVIDENCE_WINDOW_SLACK)));
  let best = { score: 0, from: 0, len: 0 };
  // Each window length slides along the transcript, its overlap with the quote updated one token in and one out: a
  // long quote on a long transcript once took seconds of the Worker's CPU, rescoring every window from scratch.
  for (let len = minLen; len <= Math.min(maxLen, tokens.length); len++) {
    const inWindow = new Map<string, number>();
    let overlap = 0;
    const enter = (word: string) => {
      const want = counts.get(word);
      if (want === undefined) return;
      const had = inWindow.get(word) ?? 0;
      if (had < want) overlap++;
      inWindow.set(word, had + 1);
    };
    const leave = (word: string) => {
      const want = counts.get(word);
      if (want === undefined) return;
      const has = (inWindow.get(word) ?? 0) - 1;
      inWindow.set(word, has);
      if (has < want) overlap--;
    };
    for (let i = 0; i < len; i++) enter(tokens[i]!.norm);
    for (let from = 0; ; from++) {
      const score = f1(overlap, len, n);
      if (score > best.score + 1e-12) best = { score, from, len };
      if (from + len >= tokens.length) break;
      leave(tokens[from]!.norm);
      enter(tokens[from + len]!.norm);
    }
  }
  if (best.score + 1e-9 >= EVIDENCE_REPAIR_MIN_F1) return { kind: "repaired", span: span(best.from, best.len) };
  return null;
};

export const locateQuote: LocateQuote = (transcript, quote) => locate(transcript, quote)?.span ?? null;

export const checkEvidence: CheckEvidence = (transcript, keyPoint): EvidenceCheckResult => {
  if (keyPoint.verdict === "missed") {
    return { keyPoint: { ...keyPoint, evidence: null, correction: null }, outcome: "not-applicable" };
  }
  const found = keyPoint.evidence === null ? null : locate(transcript, keyPoint.evidence);
  if (!found) {
    return { keyPoint: { ...keyPoint, verdict: "missed", evidence: null, correction: null }, outcome: "rejected" };
  }
  // Store the transcript's own span so evidence is always a literal substring.
  if (found.kind === "exact") return { keyPoint: { ...keyPoint, evidence: found.span }, outcome: "exact" };
  return { keyPoint: { ...keyPoint, evidence: found.span }, outcome: "repaired" };
};

export function applyEvidenceChecks(
  transcript: string,
  keyPoints: KeyPoint[],
): { keyPoints: KeyPoint[]; outcomes: EvidenceOutcome[] } {
  const results = keyPoints.map((kp) => checkEvidence(transcript, kp));
  return { keyPoints: results.map((r) => r.keyPoint), outcomes: results.map((r) => r.outcome) };
}
