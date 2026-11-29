import { describe, expect, it } from "vitest";
import type { Doubt, KeyPoint, Report, Verdict } from "../src/shared/report";
import { detectParkedDoubts } from "../src/core/doubt";
import { languageProfile, shareOf } from "../src/core/language";
import { likelyRecapLang } from "../src/shared/language";
import { buildRequest, loadFixtures } from "./load";
import { computeGate, scoreFixture } from "./score";
import type { GoldenFixture } from "./types";

function kp(statement: string, verdict: Verdict, extra: Partial<KeyPoint> = {}): KeyPoint {
  return {
    id: statement.slice(0, 6),
    statement,
    importance: "core",
    verdict,
    evidence: verdict === "missed" ? null : "quote",
    correction: verdict === "wrong" ? "fix it with stomata" : null,
    source: "general",
    ...extra,
  };
}
const doubt = (question: string, answer = "pores", quote = ""): Doubt => ({ id: question, question, quote: quote || question, answer, topicId: null });
function report(topics: { title: string; kps: KeyPoint[] }[], doubts: Doubt[] = [], status: Report["status"] = "complete"): Report {
  return {
    sessionId: "x",
    status,
    durationMs: 1000,
    topics: topics.map((t, i) => ({ id: `t${i}`, title: t.title, keyPoints: t.kps, meter: 0.5, band: 1 })),
    doubts,
    gaps: [],
  };
}
const fixture = (over: Partial<GoldenFixture> = {}): GoldenFixture => ({
  id: "f",
  description: "",
  subject: "bio",
  level: "class-10",
  traps: [],
  lines: ["a b c"],
  material: null,
  expected: {
    status: "complete",
    topics: [
      {
        label: "Photo",
        titleAny: ["photosynthesis"],
        keyPoints: [
          { label: "wrong oxygen", match: [["oxygen"], ["stomata", "leaves"]], verdict: "wrong", correctionAny: ["stomata"] },
          { label: "inputs", match: [["glucose", "sunlight"]], verdict: ["solid", "partial"], source: "general" },
        ],
      },
    ],
    doubts: [{ label: "stomata", match: [["stomata"]], answerAny: ["pore"] }],
  },
  ...over,
});
const perfect = () =>
  report(
    [{ title: "Photosynthesis", kps: [kp("Oxygen exits through stomata in leaves", "wrong"), kp("Glucose is made using sunlight", "solid")] }],
    [doubt("What do stomata do?")],
  );

describe("scoreFixture", () => {
  it("perfect match is exact and passes the gate", () => {
    const s = scoreFixture(fixture({ exact: true }), perfect());
    expect(s.agreements).toBe(2);
    expect(s.exact).toBe(true);
    expect(computeGate([s]).pass).toBe(true);
  });

  it("a key point naming a beyond-level term fails the beyond-level check, in any topic and any case", () => {
    const r = perfect();
    r.topics[0]!.keyPoints.push(kp("The Calvin cycle fixes CO2 using NADPH", "missed"));
    const s = scoreFixture(fixture({ beyondLevel: ["calvin", "nadph", "thylakoid"] }), r);
    expect(s.beyondLevel).toEqual(["The Calvin cycle fixes CO2 using NADPH"]);
    const gate = computeGate([s]);
    expect(gate.pass).toBe(false);
    expect(gate.checks.find((c) => c.name === "zero beyond-level key points")).toMatchObject({ pass: false, detail: s.id });
    expect(scoreFixture(fixture(), r).beyondLevel).toEqual([]);
    r.topics[0]!.keyPoints.push(kp("Light\u2011dependent reactions split water", "missed"));
    expect(scoreFixture(fixture({ beyondLevel: ["light-dependent"] }), r).beyondLevel).toEqual(["Light\u2011dependent reactions split water"]);
  });

  it("unmatched key point is a disagreement and fails the agreement threshold", () => {
    const r = report([{ title: "Photosynthesis", kps: [kp("Oxygen exits through stomata", "wrong")] }], [doubt("stomata?")]);
    const s = scoreFixture(fixture(), r);
    expect(s.keyPoints[1]!.got).toBeNull();
    expect(s.agreements).toBe(1);
    expect(computeGate([s]).checks[0]!.pass).toBe(false);
  });

  it("false wrong on a noWrong fixture", () => {
    const f = fixture({ noWrong: true });
    f.expected.topics[0]!.keyPoints = [{ label: "inputs", match: [["glucose"]], verdict: "solid" }];
    const r = report([{ title: "Photosynthesis", kps: [kp("Glucose is made", "solid"), kp("Something unrelated", "wrong")] }], [doubt("stomata?")]);
    const s = scoreFixture(f, r);
    expect(s.falseWrong).toEqual(["Something unrelated"]);
    expect(s.noWrongViolations).toBe(1);
    expect(computeGate([s]).checks[1]!.pass).toBe(false);
  });

  it("matched key point whose accepted verdicts exclude wrong is a false wrong", () => {
    const r = perfect();
    r.topics[0]!.keyPoints[1] = kp("Glucose is made using sunlight", "wrong");
    expect(scoreFixture(fixture(), r).falseWrong).toHaveLength(1);
  });

  it("false doubt and missed doubt", () => {
    const withExtra = perfect();
    withExtra.doubts.push(doubt("What is a leaf?"));
    const a = scoreFixture(fixture(), withExtra);
    expect(a.falseDoubts).toEqual(["What is a leaf?"]);
    const noDoubt = { ...perfect(), doubts: [] };
    const b = scoreFixture(fixture(), noDoubt);
    expect(b.missedDoubts).toBe(1);
    const gate = computeGate([a, b]);
    expect(gate.checks.find((c) => c.name.includes("false doubts"))!.pass).toBe(false);
    expect(gate.checks.find((c) => c.name.includes("missed"))!.pass).toBe(false);
  });

  it("source mismatch fails the source check", () => {
    const r = perfect();
    r.topics[0]!.keyPoints[1] = kp("Glucose is made using sunlight", "solid", { source: "material" });
    const s = scoreFixture(fixture(), r);
    expect(s.sourceFailures).toBe(1);
    expect(computeGate([s]).checks.find((c) => c.name === "every source check passes")!.pass).toBe(false);
  });

  it("exact fixture fails on a soft check (answer) and on a verdict disagreement", () => {
    const r = perfect();
    r.doubts[0]!.answer = "a tube";
    const s = scoreFixture(fixture({ exact: true }), r);
    expect(s.exact).toBe(false);
    expect(s.exactFailures[0]).toMatch(/answer/);
    const r2 = perfect();
    r2.topics[0]!.keyPoints[0] = kp("Oxygen exits through stomata", "partial");
    expect(scoreFixture(fixture({ exact: true }), r2).exact).toBe(false);
    // non-exact fixtures leave exact null
    expect(scoreFixture(fixture(), r).exact).toBeNull();
  });

  it("status mismatch", () => {
    const s = scoreFixture(fixture(), { ...perfect(), status: "insufficient" });
    expect(s.statusOk).toBe(false);
    expect(computeGate([s]).pass).toBe(false);
  });

  it("OR-groups: every group needs a hit, any term in a group suffices; unused key points only", () => {
    const f = fixture();
    f.expected.topics[0]!.keyPoints = [
      { label: "a", match: [["oxygen"], ["roots", "stomata"]], verdict: "wrong" },
      { label: "b", match: [["oxygen"], ["roots", "stomata"]], verdict: "wrong" },
    ];
    const r = report([{ title: "Photosynthesis", kps: [kp("Oxygen leaves via stomata", "wrong"), kp("Oxygen only", "wrong")] }], [doubt("stomata")]);
    const s = scoreFixture(f, r);
    expect(s.keyPoints[0]!.got?.statement).toBe("Oxygen leaves via stomata");
    expect(s.keyPoints[1]!.got).toBeNull(); // second needs a different, matching kp; "Oxygen only" misses group 2
  });

  it("topic match falls back to other topics", () => {
    const r = report([{ title: "Other", kps: [kp("Glucose is made", "solid")] }], [doubt("stomata")]);
    const s = scoreFixture(fixture(), r);
    expect(s.unmatchedTopics).toEqual(["Photo"]);
    expect(s.keyPoints[1]!.got?.verdict).toBe("solid");
  });
});

describe("loader", () => {
  it("loads every golden fixture and builds timed requests", () => {
    const all = loadFixtures();
    expect(all.length).toBeGreaterThanOrEqual(8);
    const g1 = buildRequest(all.find((f) => f.id.startsWith("g01"))!);
    expect(g1.segments[0]).toMatchObject({ id: "s0", seq: 0, startMs: 500 });
    expect(g1.segments[1]!.startMs).toBe(g1.segments[0]!.endMs + 300);
    expect(g1.durationMs).toBe(g1.segments[1]!.endMs + 1000);
  });
});

describe("the Indian-language goldens", () => {
  it.each([
    ["g16-ohms-law-tamil", "ta"],
    ["g17-water-cycle-marathi", "mr"],
  ])("%s measures mostly as %s, with English, and parks its one doubt", (id, lang) => {
    const { segments } = buildRequest(loadFixtures().find((f) => f.id === id)!);
    const p = languageProfile(segments);
    expect(p.mix[0]?.lang).toBe(lang);
    expect(shareOf(p, "en")).toBeGreaterThanOrEqual(0.2);
    expect(shareOf(p, "hi")).toBe(0);
    expect(detectParkedDoubts(segments)).toHaveLength(1);
    expect(likelyRecapLang(p)).toBe(lang);
  });
});
