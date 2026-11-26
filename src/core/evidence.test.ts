import { describe, expect, it } from "vitest";
import type { KeyPoint } from "@shared/report";
import { applyEvidenceChecks, checkEvidence, locateQuote, normaliseText } from "./evidence";

const point = (over: Partial<KeyPoint> = {}): KeyPoint => ({
  id: "k1",
  statement: "Plants make food using light",
  importance: "core",
  verdict: "solid",
  evidence: "plant uses sunlight",
  correction: null,
  source: "general",
  ...over,
});

const LONG_TRANSCRIPT =
  "toh aaj photosynthesis mein plant uses sunlight water and CO2 to make glucose aur oxygen release karta hai bas";

describe("normaliseText", () => {
  it("lowercases, straightens curly quotes, strips punctuation and collapses spaces", () => {
    expect(normaliseText("  Plant’s   “Light”,  CO2!  ")).toBe("plant's light co2");
  });
  it("keeps word-internal hyphens and drops dangling ones", () => {
    expect(normaliseText("well-known - fact")).toBe("well-known fact");
  });
  it("leaves Devanagari unchanged", () => {
    expect(normaliseText("पौधे  धूप, लेते हैं।")).toBe("पौधे धूप लेते हैं");
  });
});

describe("checkEvidence", () => {
  it("exact match ignores case, curly quotes, punctuation and extra spaces, evidence becomes the transcript span", () => {
    const kp = point({ evidence: "Plant   USES, sunlight" });
    const r = checkEvidence("toh “plant uses sunlight” bola", kp);
    expect(r.outcome).toBe("exact");
    // Orchestrator contract change: exact matches store the transcript's own span.
    expect(r.keyPoint).toEqual({ ...kp, evidence: "plant uses sunlight" });
  });

  it("repairs a one-word ASR slip when F1 >= 0.85 with the original transcript substring", () => {
    const kp = point({ evidence: "plant uses sunlight water and CO2 to create glucose aur oxygen" });
    const r = checkEvidence(LONG_TRANSCRIPT, kp);
    expect(r.outcome).toBe("repaired");
    expect(r.keyPoint.verdict).toBe("solid");
    expect(r.keyPoint.evidence).toBe("plant uses sunlight water and CO2 to make glucose aur oxygen");
    expect(LONG_TRANSCRIPT.includes(r.keyPoint.evidence!)).toBe(true);
  });

  it("does not repair when F1 would fall below 0.85 (short evidence, one slip)", () => {
    const kp = point({ evidence: "plant uses sunlight and CO2" });
    const r = checkEvidence("plant uses sunlight aur CO2 lekar", kp);
    expect(r.outcome).toBe("rejected");
  });

  it("rejects unrelated evidence: verdict missed, evidence null, correction null", () => {
    const kp = point({ verdict: "wrong", evidence: "mitochondria is the powerhouse of the cell", correction: "x" });
    const r = checkEvidence(LONG_TRANSCRIPT, kp);
    expect(r.outcome).toBe("rejected");
    expect(r.keyPoint.verdict).toBe("missed");
    expect(r.keyPoint.evidence).toBeNull();
    expect(r.keyPoint.correction).toBeNull();
  });

  it("matches Devanagari evidence against a Devanagari transcript", () => {
    const r = checkEvidence("आज हमने पढ़ा कि पौधे धूप से खाना बनाते हैं", point({ evidence: "पौधे धूप से खाना बनाते हैं।" }));
    expect(r.outcome).toBe("exact");
  });

  it("forces missed key points to evidence null and correction null (not-applicable)", () => {
    const r = checkEvidence("anything", point({ verdict: "missed", evidence: "junk", correction: "junk" }));
    expect(r.outcome).toBe("not-applicable");
    expect(r.keyPoint.evidence).toBeNull();
    expect(r.keyPoint.correction).toBeNull();
  });

  it("rejects a non-missed key point that has no evidence", () => {
    const r = checkEvidence("anything", point({ evidence: null }));
    expect(r.outcome).toBe("rejected");
    expect(r.keyPoint.verdict).toBe("missed");
  });

  it("does not mutate the input key point", () => {
    const kp = Object.freeze(point({ evidence: "nothing like this" }));
    expect(() => checkEvidence("transcript text", kp)).not.toThrow();
  });
});

describe("locateQuote", () => {
  it("returns the original span for an exact match", () => {
    expect(locateQuote("Toh, Plant  uses SUNLIGHT. Phir", "plant uses sunlight")).toBe("Plant  uses SUNLIGHT");
  });
  it("returns the original span for a repaired match", () => {
    const span = locateQuote(LONG_TRANSCRIPT, "plant uses sunlight water and CO2 to create glucose aur oxygen");
    expect(span).not.toBeNull();
    expect(LONG_TRANSCRIPT.includes(span!)).toBe(true);
  });
  it("returns null when nothing matches or the quote is empty", () => {
    expect(locateQuote(LONG_TRANSCRIPT, "completely unrelated sentence here")).toBeNull();
    expect(locateQuote(LONG_TRANSCRIPT, "  ...  ")).toBeNull();
  });
});

describe("applyEvidenceChecks", () => {
  it("checks every key point and reports outcomes in order", () => {
    const out = applyEvidenceChecks(LONG_TRANSCRIPT, [
      point({ id: "a", evidence: "plant uses sunlight" }),
      point({ id: "b", evidence: "nothing like this at all" }),
      point({ id: "c", verdict: "missed", evidence: null }),
    ]);
    expect(out.outcomes).toEqual(["exact", "rejected", "not-applicable"]);
    expect(out.keyPoints.map((k) => k.verdict)).toEqual(["solid", "missed", "missed"]);
  });
});
