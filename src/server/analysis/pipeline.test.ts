import { describe, expect, it } from "vitest";
import type { ReportEvent } from "@shared/api";
import { ReportEventSchema } from "@shared/api";
import { LlmError } from "@shared/llm";
import type { Report } from "@shared/report";
import { createFakeLlm } from "../llm/fake";
import {
  collect,
  doneReport,
  loadJson,
  requestFrom,
  scriptedLlm,
  segmentsFromLines,
  type SegmentFixture,
} from "./test-helpers";
import { DOUBT_FALLBACK_ANSWER, analyseSession, countPdfPages } from "./pipeline";

const TEXT = "Photosynthesis mein plant sunlight use karke CO2 aur paani se glucose banata hai, and the oxygen goes out through the roots.";

describe("fixture 1 through the real pipeline with the fake LLM", () => {
  it("reproduces the expected report, in contract order", async () => {
    const fixture = await loadJson<SegmentFixture>("fixtures/segments/g01-photosynthesis.json");
    const expected = await loadJson<Report>("fixtures/reports/g01-photosynthesis.report.json");
    const request = requestFrom(fixture.segments, { durationMs: 12_345 });
    const events = await collect(analyseSession(request, { llm: createFakeLlm({ delayMs: 0 }) }));

    for (const e of events) expect(ReportEventSchema.safeParse(e).success).toBe(true);
    expect(events[0]?.type).toBe("outline");
    expect(events.at(-1)?.type).toBe("done");
    expect(events.filter((e) => e.type === "topic")).toHaveLength(1);
    expect(events.filter((e) => e.type === "doubt")).toHaveLength(1);

    const report = doneReport(events);
    expect(report).toEqual({ ...expected, sessionId: "test-session", durationMs: 12_345 });
    expect(report.topics[0]?.meter).toBe(0.4);
    expect(report.topics[0]?.band).toBe(1);
  });

  it("logs counts and timings only: no transcript word longer than 4 letters", async () => {
    const fixture = await loadJson<SegmentFixture>("fixtures/segments/g01-photosynthesis.json");
    const logged: string[] = [];
    await collect(
      analyseSession(requestFrom(fixture.segments), {
        llm: createFakeLlm({ delayMs: 0 }),
        log: (event, data) => {
          logged.push(event, ...Object.values(data).map(String));
        },
      }),
    );
    expect(logged.length).toBeGreaterThan(3);
    const spoken = new Set(
      fixture.segments
        .flatMap((s) => s.text.toLowerCase().split(/[^\p{L}\p{N}]+/u))
        .filter((w) => w.length > 4),
    );
    const words = logged.flatMap((v) => v.toLowerCase().split(/[^\p{L}\p{N}]+/u));
    expect(words.filter((w) => spoken.has(w))).toEqual([]);
  });
});

describe("pipeline rules", () => {
  const segments = segmentsFromLines([TEXT, "Aur ye sab leaves mein hota hai bas itna yaad hai mujhe."]);
  const outline = { topics: [{ id: "t1", title: "Photosynthesis", segmentIds: ["s0", "s9"] }], doubts: [] };
  const kp = (over: Record<string, unknown>) => ({
    statement: "A fact.",
    importance: "core",
    source: "general",
    rationale: "r",
    verdict: "solid",
    evidence: "plant sunlight use karke CO2",
    correction: null,
    ...over,
  });

  it("turns a solid verdict with non-verbatim evidence into missed", async () => {
    const llm = scriptedLlm((req) =>
      req.purpose === "outline"
        ? outline
        : {
            keyPoints: [
              kp({}),
              kp({ evidence: "chlorophyll absorbs red light in the thylakoid", statement: "B." }),
              kp({ evidence: "the oxygen goes out through the roots", verdict: "wrong", correction: "Stomata se.", statement: "C." }),
            ],
          },
    );
    const report = doneReport(await collect(analyseSession(requestFrom(segments), { llm })));
    const kps = report.topics[0]!.keyPoints;
    expect(kps.map((k) => k.verdict)).toEqual(["solid", "missed", "wrong"]);
    expect(kps[1]).toMatchObject({ evidence: null, correction: null, id: "t1-k2" });
  });

  it("repairs near-verbatim evidence to the original span", async () => {
    const llm = scriptedLlm((req) =>
      req.purpose === "outline"
        ? outline
        : { keyPoints: [kp({ evidence: "plant sunlight use karke CO2 aur paani se glucose banata hai" }), kp({}), kp({})] },
    );
    const report = doneReport(await collect(analyseSession(requestFrom(segments), { llm })));
    expect(report.topics[0]!.keyPoints[0]!.verdict).toBe("solid");
  });

  it("retries once when fewer than 3 key points come back, and caps at 8 with core first", async () => {
    let topicCalls = 0;
    const llm = scriptedLlm((req) => {
      if (req.purpose === "outline") return outline;
      topicCalls++;
      if (topicCalls === 1) return { keyPoints: [kp({})] };
      return {
        keyPoints: Array.from({ length: 10 }, (_, i) =>
          kp({ statement: `Point ${i}.`, importance: i < 7 ? "supporting" : "core" }),
        ),
      };
    });
    const report = doneReport(await collect(analyseSession(requestFrom(segments), { llm })));
    expect(topicCalls).toBe(2);
    expect(llm.calls[2]!.text).toContain("Return at least 3 key points.");
    const kps = report.topics[0]!.keyPoints;
    expect(kps).toHaveLength(8);
    expect(kps.slice(0, 3).every((k) => k.importance === "core")).toBe(true);
    expect(kps.map((k) => k.id)).toEqual(Array.from({ length: 8 }, (_, i) => `t1-k${i + 1}`));
  });

  it("validates doubt quotes, answers doubts, retries an unanswered doubt, then falls back", async () => {
    const withDoubts = segmentsFromLines([TEXT, "Doubt: stomata kya karte hain?", "Doubt: chlorophyll kahan hota hai?"]);
    let doubtCalls = 0;
    const llm = scriptedLlm((req) => {
      if (req.purpose === "outline") {
        return {
          topics: [{ id: "t1", title: "Photosynthesis", segmentIds: ["s0"] }],
          doubts: [
            { id: "d1", question: "What do stomata do?", quote: "Doubt: stomata kya karte hain?", topicId: "t1" },
            { id: "d2", question: "Where is chlorophyll?", quote: "doubt chlorophyll kahan hota hai", topicId: "zz" },
            { id: "d3", question: "Invented", quote: "this was never said at all by anyone", topicId: null },
          ],
        };
      }
      if (req.purpose === "doubts") {
        doubtCalls++;
        return { answers: doubtCalls === 1 ? [{ doubtId: "d1", answer: "Pores." }] : [] };
      }
      return { keyPoints: [kp({}), kp({}), kp({})] };
    });
    const events = await collect(analyseSession(requestFrom(withDoubts), { llm }));
    const outlineEvent = events[0] as Extract<ReportEvent, { type: "outline" }>;
    expect(outlineEvent.doubts.map((d) => d.id)).toEqual(["d1", "d2"]);
    expect(outlineEvent.doubts[1]).toMatchObject({ quote: "Doubt: chlorophyll kahan hota hai", topicId: null });
    const report = doneReport(events);
    expect(report.doubts.map((d) => d.answer)).toEqual(["Pores.", DOUBT_FALLBACK_ANSWER]);
    expect(doubtCalls).toBe(2);
  });

  it("gives an honest insufficient report without calling topic passes (g06)", async () => {
    const golden = await loadJson<{ lines: string[]; durationMs: number }>("evals/golden/g06-near-silent.json");
    const llm = scriptedLlm(() => {
      throw new Error("no model call expected");
    });
    const events = await collect(
      analyseSession(requestFrom(segmentsFromLines(golden.lines), { durationMs: golden.durationMs }), { llm }),
    );
    expect(events.map((e) => e.type)).toEqual(["done"]);
    expect(doneReport(events)).toMatchObject({ status: "insufficient", topics: [], doubts: [] });
    expect(llm.calls).toHaveLength(0);
  });

  it("answers parked doubts even when the session is insufficient", async () => {
    const llm = scriptedLlm((req) => {
      expect(req.purpose).toBe("doubts");
      return { answers: [{ doubtId: "d1", answer: "Because." }] };
    });
    const events = await collect(
      analyseSession(requestFrom(segmentsFromLines(["Doubt: valves kyun zaroori hain?"])), { llm }),
    );
    expect(events.map((e) => e.type)).toEqual(["outline", "doubt", "done"]);
    expect(doneReport(events)).toMatchObject({ status: "insufficient", topics: [] });
  });

  it("finishes insufficient when the outline finds no usable topic", async () => {
    const llm = scriptedLlm(() => ({ topics: [{ id: "t1", title: "X", segmentIds: ["nope"] }], doubts: [] }));
    const events = await collect(analyseSession(requestFrom(segments), { llm }));
    expect(doneReport(events).status).toBe("insufficient");
  });

  it("emits a retryable analysis_failed error when a call fails twice", async () => {
    let calls = 0;
    const llm = scriptedLlm(() => {
      calls++;
      throw new LlmError("down", true);
    });
    // scriptedLlm wraps nothing: the throw propagates from structured()
    const events = await collect(analyseSession(requestFrom(segments), { llm }));
    expect(calls).toBe(2);
    expect(events).toEqual([
      { type: "error", error: expect.objectContaining({ error: "analysis_failed", retryable: true }) },
    ]);
  });

  it("does not retry a non-retryable failure", async () => {
    let calls = 0;
    const llm = scriptedLlm(() => {
      calls++;
      throw new LlmError("bad request", false);
    });
    const events = await collect(analyseSession(requestFrom(segments), { llm }));
    expect(calls).toBe(1);
    expect(events[0]?.type).toBe("error");
  });

  it("fails the session when a topic pass fails after the outline", async () => {
    const llm = scriptedLlm((req) => {
      if (req.purpose === "outline") return outline;
      throw new LlmError("down", true);
    });
    const events = await collect(analyseSession(requestFrom(segments), { llm }));
    expect(events.map((e) => e.type)).toEqual(["outline", "error"]);
  });
});

describe("countPdfPages", () => {
  it("counts /Type /Page but not /Type /Pages", () => {
    const pdf = "%PDF-1.4 /Type /Pages /Kids [..] /Type /Page /A /Type/Page /B /Type /Pages";
    expect(countPdfPages(new TextEncoder().encode(pdf))).toBe(2);
  });
});
