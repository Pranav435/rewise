import { describe, expect, it } from "vitest";
import type { KeyPoint, Report } from "@shared/report";
import { checkReportIntegrity, finaliseTopic } from "./report-integrity";

const point = (id: string, over: Partial<KeyPoint> = {}): KeyPoint => ({
  id,
  statement: "s",
  importance: "core",
  verdict: "solid",
  evidence: "quote",
  correction: null,
  source: "general",
  ...over,
});

const reportOf = (topics: Report["topics"], doubts: Report["doubts"] = []): Report => ({
  sessionId: "sess",
  status: "complete",
  durationMs: 1000,
  topics,
  doubts,
  gaps: [],
});

describe("finaliseTopic", () => {
  it("computes meter and band from the key points", () => {
    const topic = finaliseTopic({
      id: "t1",
      title: "Photosynthesis",
      keyPoints: [
        point("a"),
        point("b", { verdict: "missed", evidence: null }),
        point("c", { importance: "supporting", verdict: "wrong", correction: "fix" }),
      ],
    });
    expect(topic.meter).toBe(0.4);
    expect(topic.band).toBe(1);
    expect(topic.id).toBe("t1");
    expect(topic.title).toBe("Photosynthesis");
  });
});

describe("checkReportIntegrity", () => {
  const good = finaliseTopic({ id: "t1", title: "T", keyPoints: [point("a"), point("b", { verdict: "partial" })] });

  it("returns no problems for a sound report", () => {
    expect(checkReportIntegrity(reportOf([good]))).toEqual([]);
  });

  it("flags a meter or band that does not match computeMeter", () => {
    expect(checkReportIntegrity(reportOf([{ ...good, meter: 0.1 }])).length).toBeGreaterThan(0);
    expect(checkReportIntegrity(reportOf([{ ...good, band: 0 }])).length).toBeGreaterThan(0);
  });

  it("flags evidence and correction rule breaks", () => {
    const bad = finaliseTopic({
      id: "t1",
      title: "T",
      keyPoints: [
        point("m", { verdict: "missed", evidence: "oops" }),
        point("s", { evidence: null }),
        point("w", { verdict: "wrong", correction: null }),
        point("c", { correction: "not allowed" }),
      ],
    });
    expect(checkReportIntegrity(reportOf([bad]))).toHaveLength(4);
  });

  it("flags duplicate topic, key point and doubt ids", () => {
    const dup = finaliseTopic({ id: "t1", title: "T", keyPoints: [point("a"), point("a")] });
    const doubt = { id: "d", question: "q", quote: "q", answer: "a", topicId: null };
    const problems = checkReportIntegrity(reportOf([dup, good], [doubt, doubt]));
    expect(problems.some((p) => p.includes("duplicate topic id"))).toBe(true);
    expect(problems.some((p) => p.includes("duplicate key point id"))).toBe(true);
    expect(problems.some((p) => p.includes("duplicate doubt id"))).toBe(true);
  });
});
