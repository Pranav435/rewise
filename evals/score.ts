/** Scoring rules and gate: implements the rules in evals/types.ts literally. */
import type { Doubt, KeyPoint, Report, Verdict } from "../src/shared/report";
import type { ExpectedKeyPoint, GoldenFixture, MatchGroups } from "./types";

export const AGREEMENT_THRESHOLD = 0.85;

export interface KeyPointResult {
  label: string;
  expectedVerdicts: Verdict[];
  /** null: no generated key point matched ("not found"). */
  got: { topic: string; statement: string; verdict: Verdict; source: string } | null;
  agrees: boolean;
  /** null when the expectation sets no source. */
  sourceOk: boolean | null;
  /** null when the expectation sets no correctionAny. */
  correctionOk: boolean | null;
}

export interface DoubtResult {
  label: string;
  found: boolean;
  /** null when not found. */
  answerOk: boolean | null;
  gotQuestion: string | null;
}

export interface FixtureScore {
  id: string;
  statusOk: boolean;
  expectedStatus: string;
  gotStatus: string;
  unmatchedTopics: string[];
  keyPoints: KeyPointResult[];
  agreements: number;
  expectedKeyPoints: number;
  /** Generated "wrong" key points that are unmatched or matched to an expectation excluding wrong. */
  falseWrong: string[];
  /** noWrong fixtures: count of generated "wrong" verdicts of any kind. */
  noWrongViolations: number;
  doubts: DoubtResult[];
  missedDoubts: number;
  falseDoubts: string[];
  sourceFailures: number;
  exact: boolean | null;
  /** Human-readable reasons the exact check failed. */
  exactFailures: string[];
  /** Rule 10: generated key point statements that contain a `beyondLevel` term. */
  beyondLevel: string[];
}

export interface Gate {
  pass: boolean;
  agreement: number;
  checks: { name: string; pass: boolean; detail: string }[];
}

const lc = (s: string) => s.toLowerCase();
export function matchesGroups(text: string, groups: MatchGroups): boolean {
  const t = lc(text);
  return groups.every((group) => group.some((term) => t.includes(lc(term))));
}
const verdictList = (v: Verdict | Verdict[]): Verdict[] => (Array.isArray(v) ? v : [v]);

export function scoreFixture(fixture: GoldenFixture, report: Report): FixtureScore {
  const exp = fixture.expected;
  const statusOk = report.status === exp.status;

  // Rule 2: topic matching.
  const usedTopics = new Set<number>();
  const topicFor = new Map<number, number>(); // expected topic index -> report topic index
  const unmatchedTopics: string[] = [];
  exp.topics.forEach((et, ei) => {
    const terms = et.titleAny.map(lc);
    const ri = report.topics.findIndex((t, i) => !usedTopics.has(i) && terms.some((term) => lc(t.title).includes(term)));
    if (ri < 0) unmatchedTopics.push(et.label);
    else {
      usedTopics.add(ri);
      topicFor.set(ei, ri);
    }
  });

  // Rule 3: key point matching.
  type Ref = { ti: number; ki: number; kp: KeyPoint };
  const usedKps = new Set<string>();
  const keyOf = (ti: number, ki: number) => `${ti}:${ki}`;
  const matchedExpectation = new Map<string, ExpectedKeyPoint>();
  const keyPoints: KeyPointResult[] = [];
  exp.topics.forEach((et, ei) => {
    const preferred = topicFor.get(ei);
    for (const ek of et.keyPoints) {
      const order: number[] = [];
      if (preferred !== undefined) order.push(preferred);
      report.topics.forEach((_, ti) => {
        if (ti !== preferred) order.push(ti);
      });
      let found: Ref | null = null;
      search: for (const ti of order) {
        const topic = report.topics[ti]!;
        for (let ki = 0; ki < topic.keyPoints.length; ki++) {
          const kp = topic.keyPoints[ki]!;
          if (usedKps.has(keyOf(ti, ki))) continue;
          if (matchesGroups(kp.statement, ek.match)) {
            found = { ti, ki, kp };
            break search;
          }
        }
      }
      const accepted = verdictList(ek.verdict);
      if (found) {
        usedKps.add(keyOf(found.ti, found.ki));
        matchedExpectation.set(keyOf(found.ti, found.ki), ek);
      }
      keyPoints.push({
        label: ek.label,
        expectedVerdicts: accepted,
        got: found
          ? { topic: report.topics[found.ti]!.title, statement: found.kp.statement, verdict: found.kp.verdict, source: found.kp.source }
          : null,
        agrees: found !== null && accepted.includes(found.kp.verdict),
        sourceOk: ek.source === undefined ? null : found !== null && found.kp.source === ek.source,
        correctionOk:
          ek.correctionAny === undefined
            ? null
            : found !== null && found.kp.correction !== null && ek.correctionAny.some((t) => lc(found.kp.correction!).includes(lc(t))),
      });
    }
  });
  const agreements = keyPoints.filter((k) => k.agrees).length;

  // Rule 5: false wrong.
  const falseWrong: string[] = [];
  let wrongCount = 0;
  report.topics.forEach((topic, ti) =>
    topic.keyPoints.forEach((kp, ki) => {
      if (kp.verdict !== "wrong") return;
      wrongCount++;
      const ek = matchedExpectation.get(keyOf(ti, ki));
      if (!ek || !verdictList(ek.verdict).includes("wrong")) falseWrong.push(kp.statement);
    }),
  );
  const noWrongViolations = fixture.noWrong ? wrongCount : 0;

  // Rule 7: doubts.
  const usedDoubts = new Set<number>();
  const doubts: DoubtResult[] = exp.doubts.map((ed) => {
    const di = report.doubts.findIndex((d: Doubt, i) => !usedDoubts.has(i) && matchesGroups(`${d.question} ${d.quote}`, ed.match));
    if (di < 0) return { label: ed.label, found: false, answerOk: null, gotQuestion: null };
    usedDoubts.add(di);
    const d = report.doubts[di]!;
    return {
      label: ed.label,
      found: true,
      answerOk: ed.answerAny.length === 0 ? true : ed.answerAny.some((t) => lc(d.answer).includes(lc(t))),
      gotQuestion: d.question,
    };
  });
  const missedDoubts = doubts.filter((d) => !d.found).length;
  const falseDoubts = report.doubts.filter((_, i) => !usedDoubts.has(i)).map((d) => d.question);

  const sourceFailures = keyPoints.filter((k) => k.sourceOk === false).length;

  // Rule 10: beyond-level key points, over every topic. Models write non-breaking and other Unicode hyphens
  // ("light‑dependent"), so every hyphen form counts as "-".
  const hyphens = (s: string) => lc(s).replace(/[\u2010-\u2015\u2212]/g, "-");
  const beyondTerms = (fixture.beyondLevel ?? []).map(hyphens);
  const beyondLevel = report.topics
    .flatMap((t) => t.keyPoints)
    .map((k) => k.statement)
    .filter((statement) => beyondTerms.some((term) => hyphens(statement).includes(term)));

  // Rule 9: exact fixtures.
  const exactFailures: string[] = [];
  if (fixture.exact) {
    for (const k of keyPoints) {
      if (!k.agrees) exactFailures.push(`key point not agreed: ${k.label}`);
      if (k.correctionOk === false) exactFailures.push(`correction check failed: ${k.label}`);
    }
    for (const d of doubts) {
      if (!d.found) exactFailures.push(`doubt not found: ${d.label}`);
      else if (d.answerOk === false) exactFailures.push(`doubt answer check failed: ${d.label}`);
    }
    if (falseDoubts.length > 0) exactFailures.push(`${falseDoubts.length} false doubt(s)`);
    if (falseWrong.length > 0) exactFailures.push(`${falseWrong.length} false wrong`);
  }

  return {
    id: fixture.id,
    statusOk,
    expectedStatus: exp.status,
    gotStatus: report.status,
    unmatchedTopics,
    keyPoints,
    agreements,
    expectedKeyPoints: keyPoints.length,
    falseWrong,
    noWrongViolations,
    doubts,
    missedDoubts,
    falseDoubts,
    sourceFailures,
    exact: fixture.exact ? exactFailures.length === 0 : null,
    exactFailures,
    beyondLevel,
  };
}

export function computeGate(scores: FixtureScore[]): Gate {
  const expected = scores.reduce((n, s) => n + s.expectedKeyPoints, 0);
  const agreed = scores.reduce((n, s) => n + s.agreements, 0);
  const agreement = expected === 0 ? 1 : agreed / expected;
  const ids = (pred: (s: FixtureScore) => boolean) => scores.filter(pred).map((s) => s.id).join(", ");
  const sum = (f: (s: FixtureScore) => number) => scores.reduce((n, s) => n + f(s), 0);
  const checks = [
    { name: `verdict agreement >= ${AGREEMENT_THRESHOLD}`, pass: agreement >= AGREEMENT_THRESHOLD, detail: `${agreed}/${expected} = ${agreement.toFixed(3)}` },
    { name: "zero false wrong on noWrong fixtures", pass: sum((s) => s.noWrongViolations) === 0, detail: ids((s) => s.noWrongViolations > 0) || "ok" },
    { name: "zero missed doubts", pass: sum((s) => s.missedDoubts) === 0, detail: ids((s) => s.missedDoubts > 0) || "ok" },
    { name: "zero false doubts", pass: sum((s) => s.falseDoubts.length) === 0, detail: ids((s) => s.falseDoubts.length > 0) || "ok" },
    { name: "every status correct", pass: scores.every((s) => s.statusOk), detail: ids((s) => !s.statusOk) || "ok" },
    { name: "every exact fixture exact", pass: scores.every((s) => s.exact !== false), detail: ids((s) => s.exact === false) || "ok" },
    { name: "every source check passes", pass: sum((s) => s.sourceFailures) === 0, detail: ids((s) => s.sourceFailures > 0) || "ok" },
    { name: "zero beyond-level key points", pass: sum((s) => s.beyondLevel.length) === 0, detail: ids((s) => s.beyondLevel.length > 0) || "ok" },
  ];
  return { pass: checks.every((c) => c.pass), agreement, checks };
}
