import { describe, expect, it, vi } from "vitest";
import type { ReportEvent } from "@shared/api";
import { ReportEventSchema } from "@shared/api";
import { LlmError, LlmQuotaError, QUOTA_MESSAGE } from "@shared/llm";
import type { Report } from "@shared/report";
import { createFakeLlm } from "../llm/fake";
import { BACKUP_RESERVE_MS, createFallbackLlm } from "../llm/fallback";
import {
  collect,
  doneReport,
  loadJson,
  requestFrom,
  scriptedLlm,
  segmentsFromLines,
  type SegmentFixture,
} from "./test-helpers";
import {
  DOUBT_FALLBACK_ANSWER,
  OUTLINE_SHARE,
  analyseSession,
  checkPracticeAnswer,
  MAX_PDF_PARTS,
  PDF_PART_CHARS,
  countPdfPages,
  digestMaterial,
  factsPerPart,
  pdfFactBudget,
  hasSplitPrefix,
  splitText,
  practiceFeedback,
  practiceVerdict,
  streamResourceText,
  verdictFromNeeds,
} from "./pipeline";
import type { LlmClient, LlmStructuredRequest } from "@shared/llm";
import { EXAM_ANSWER_MAX_WORDS, REPORT_DEADLINE_MS } from "@shared/config";
import { MAX_MATERIAL_FACTS } from "@shared/material";

/** The needs a model would give for `verdict`, so the verdict worked out from them is the same. */
const needsFor = (verdict: unknown) =>
  verdict === "solid"
    ? [{ idea: "the idea", said: "stated" }]
    : verdict === "partial"
      ? [{ idea: "the idea", said: "stated" }, { idea: "the rest", said: "absent" }]
      : verdict === "wrong"
        ? [{ idea: "the idea", said: "contradicted" }]
        : [{ idea: "the idea", said: "absent" }];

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
    needs: over.needs ?? needsFor(over.verdict ?? "solid"),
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

  it("keeps what the notes have wrong on a point from the notes, and the verdict goes by the correct fact", async () => {
    const notesError = "Sound does not need a medium to travel.";
    const llm = scriptedLlm((req) =>
      req.purpose === "outline"
        ? outline
        : {
            keyPoints: [
              kp({ statement: "Sound needs a medium to travel.", source: "material", notesError }),
              kp({ statement: "B.", source: "material", notesError: "  " }),
              // a general-knowledge point cannot blame the notes
              kp({ statement: "C.", source: "general", notesError: "Something." }),
              // a model that leaves the field out
              kp({ statement: "D." }),
            ],
          },
    );
    const report = doneReport(await collect(analyseSession(requestFrom(segments), { llm })));
    const kps = report.topics[0]!.keyPoints;
    expect(kps[0]).toMatchObject({ verdict: "solid", source: "material", notesError });
    for (const k of kps.slice(1)) expect(k).not.toHaveProperty("notesError");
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
    const events = await collect(analyseSession(requestFrom(segments), { llm, retryDelayMs: 0 }));
    expect(calls).toBe(2);
    expect(events).toEqual([
      { type: "error", error: expect.objectContaining({ error: "analysis_failed", retryable: true }) },
    ]);
  });

  it("marks the second try as a retry, so the model is sampled afresh instead of repeating a bad output", async () => {
    const retries: Array<boolean | undefined> = [];
    const llm = scriptedLlm((req) => {
      retries.push(req.retry);
      throw new LlmError("failed schema validation", true);
    });
    const events = await collect(analyseSession(requestFrom(segments), { llm, retryDelayMs: 0 }));
    expect(retries).toEqual([undefined, true]);
    expect(events).toEqual([
      { type: "error", error: expect.objectContaining({ error: "analysis_failed", retryable: true }) },
    ]);
  });

  it("pauses before the retry (overloaded models need a moment), and an abort cuts the pause short", async () => {
    const at: number[] = [];
    const failing = scriptedLlm(() => {
      at.push(Date.now());
      throw new LlmError("overloaded", true);
    });
    await collect(analyseSession(requestFrom(segments), { llm: failing, retryDelayMs: 200 }));
    expect(at).toHaveLength(2);
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(140); // 200 ms, jitter -25%, timer slack

    at.length = 0;
    const abort = new AbortController();
    const started = Date.now();
    const run = collect(analyseSession(requestFrom(segments), { llm: failing, retryDelayMs: 60_000 }, abort.signal));
    setTimeout(() => abort.abort(), 20);
    await run;
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(at).toHaveLength(1);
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

  it("the daily allowance used up says so, and when to try again; the session stays saved", async () => {
    const llm = scriptedLlm(() => {
      throw new LlmQuotaError();
    });
    const events = await collect(analyseSession(requestFrom(segments), { llm, retryDelayMs: 0 }));
    expect(events).toEqual([{ type: "error", error: { error: "upstream_unavailable", message: QUOTA_MESSAGE, retryable: true } }]);
  });

  it("fails the session when a topic pass fails after the outline", async () => {
    const llm = scriptedLlm((req) => {
      if (req.purpose === "outline") return outline;
      throw new LlmError("down", true);
    });
    const events = await collect(analyseSession(requestFrom(segments), { llm, retryDelayMs: 0 }));
    expect(events.map((e) => e.type)).toEqual(["outline", "error"]);
  });
});

describe("a pass that fails leaves the rest of the report standing (F2)", () => {
  const segs = segmentsFromLines([TEXT, "Respiration mein glucose todke energy banti hai. Doubt: ATP kya hai?"]);
  const kp = { statement: "A fact.", importance: "core", source: "general", rationale: "r", verdict: "solid", evidence: "plant sunlight use karke CO2", correction: null, needs: needsFor("solid") };
  const outline = {
    topics: [
      { id: "t1", title: "Photosynthesis", segmentIds: ["s0"] },
      { id: "t2", title: "Respiration", segmentIds: ["s1"] },
    ],
    doubts: [{ id: "d1", question: "What is ATP?", quote: "Doubt: ATP kya hai?", topicId: "t2" }],
  };
  const isTopic = (req: LlmStructuredRequest<unknown>, title: string) =>
    req.purpose === "topic" && JSON.stringify(req.content).includes(`Topic to check: \\"${title}\\"`);

  it("a failed topic is named Not checked yet, and the checked one stands", async () => {
    const llm = scriptedLlm((req) => {
      if (req.purpose === "outline") return outline;
      if (req.purpose === "doubts") return { answers: [{ doubtId: "d1", answer: "ATP stores energy." }] };
      if (isTopic(req, "Photosynthesis")) return { keyPoints: [kp, kp, kp] };
      throw new LlmError("finish_reason length", false);
    });
    const report = doneReport(await collect(analyseSession(requestFrom(segs), { llm, retryDelayMs: 0 })));
    expect(report.status).toBe("complete");
    expect(report.topics.map((t) => t.title)).toEqual(["Photosynthesis"]);
    expect(report.unfinished).toEqual([{ id: "t2", title: "Respiration" }]);
    expect(report.doubts).toEqual([expect.objectContaining({ id: "d1", answer: "ATP stores energy." })]);
  });

  it("a failed doubts pass gives the fallback answer; the topics stand", async () => {
    const llm = scriptedLlm((req) => {
      if (req.purpose === "outline") return outline;
      if (req.purpose === "doubts") throw new LlmError("content_filter", false);
      return { keyPoints: [kp, kp, kp] };
    });
    const report = doneReport(await collect(analyseSession(requestFrom(segs), { llm, retryDelayMs: 0 })));
    expect(report.topics).toHaveLength(2);
    expect(report.unfinished).toBeUndefined();
    expect(report.doubts).toEqual([expect.objectContaining({ id: "d1", answer: DOUBT_FALLBACK_ANSWER })]);
  });

  it("every topic failing fails the report, with a retryable error", async () => {
    const llm = scriptedLlm((req) => {
      if (req.purpose === "outline") return outline;
      if (req.purpose === "doubts") return { answers: [] };
      throw new LlmError("finish_reason length", false);
    });
    const events = await collect(analyseSession(requestFrom(segs), { llm, retryDelayMs: 0 }));
    expect(events.at(-1)).toEqual({ type: "error", error: expect.objectContaining({ error: "analysis_failed", retryable: true }) });
  });
});

describe("quotes that are not in the transcript (C1)", () => {
  const segs = segmentsFromLines([TEXT]);
  const outline = { topics: [{ id: "t1", title: "Photosynthesis", segmentIds: ["s0"] }], doubts: [] };
  const point = (evidence: string) => ({ statement: "A fact.", importance: "core", source: "general", rationale: "r", verdict: "solid", evidence, correction: null, needs: needsFor("solid") });
  const romanised = { keyPoints: [point("paudha dhoop se khana banata"), point("hawa se gas leta"), point("patte hare hote"), point("plant sunlight use karke CO2")] };
  const verbatim = { keyPoints: [point("plant sunlight use karke CO2"), point("paani se glucose banata hai"), point("the oxygen goes out")] };

  it("asks once more for verbatim quotes when most are not in the transcript, and keeps the better answer", async () => {
    let topicCalls = 0;
    const nudges: string[] = [];
    const llm = scriptedLlm((req) => {
      if (req.purpose === "outline") return outline;
      topicCalls++;
      nudges.push(JSON.stringify(req.content));
      return topicCalls === 1 ? romanised : verbatim;
    });
    const report = doneReport(await collect(analyseSession(requestFrom(segs), { llm, retryDelayMs: 0 })));
    expect(topicCalls).toBe(2);
    expect(nudges[1]).toContain("character for character");
    expect(report.topics[0]!.keyPoints.map((k) => k.verdict)).toEqual(["solid", "solid", "solid"]);
  });

  it("never shows a silent all-missed: still unmatched after the second ask, the topic is Not checked yet", async () => {
    const llm = scriptedLlm((req) => (req.purpose === "outline" ? outline : romanised));
    const events = await collect(analyseSession(requestFrom(segs), { llm, retryDelayMs: 0 }));
    // The only topic could not be checked: the report fails retryably rather than grade what was said as missed.
    expect(events.at(-1)).toEqual({ type: "error", error: expect.objectContaining({ error: "analysis_failed", retryable: true }) });
  });

  it("one unmatched quote among good ones is just that point missed, with no second ask", async () => {
    let topicCalls = 0;
    const llm = scriptedLlm((req) => {
      if (req.purpose === "outline") return outline;
      topicCalls++;
      return { keyPoints: [...verbatim.keyPoints, point("hawa se gas leta")] };
    });
    const report = doneReport(await collect(analyseSession(requestFrom(segs), { llm, retryDelayMs: 0 })));
    expect(topicCalls).toBe(1);
    expect(report.topics[0]!.keyPoints.map((k) => k.verdict)).toEqual(["solid", "solid", "solid", "missed"]);
  });
});

describe("the report's deadline", () => {
  const segs = segmentsFromLines([TEXT, "Respiration mein glucose todke energy banti hai. Doubt: ATP kya hai?"]);
  const kp = { statement: "A fact.", importance: "core", source: "general", rationale: "r", verdict: "solid", evidence: "plant sunlight use karke CO2", correction: null, needs: needsFor("solid") };
  const outline = {
    topics: [
      { id: "t1", title: "Photosynthesis", segmentIds: ["s0"] },
      { id: "t2", title: "Respiration", segmentIds: ["s1"] },
    ],
    doubts: [{ id: "d1", question: "What is ATP?", quote: "Doubt: ATP kya hai?", topicId: "t2" }],
  };
  const HANG = Symbol("hang");

  /** Answers from `script`, or never (until the call is stopped) when it returns HANG; records every request. */
  function llmFor(script: (request: LlmStructuredRequest<unknown>) => unknown) {
    const requests: Array<LlmStructuredRequest<unknown>> = [];
    const llm: LlmClient = {
      kind: "fake",
      structured: async <T,>(request: LlmStructuredRequest<T>, signal?: AbortSignal): Promise<T> => {
        requests.push(request as LlmStructuredRequest<unknown>);
        const out = script(request as LlmStructuredRequest<unknown>);
        if (out !== HANG) return request.schema.parse(out);
        return new Promise<T>((_resolve, reject) => signal?.addEventListener("abort", () => reject(new LlmError("aborted", false))));
      },
      // eslint-disable-next-line require-yield -- unused here
      async *streamText() {
        throw new Error("unused");
      },
    };
    return { llm, requests };
  }

  it("at the deadline the report is what is done: checked topics, the rest named, doubts with the fallback answer", async () => {
    const { llm } = llmFor((req) => {
      if (req.purpose === "outline") return outline;
      if (req.purpose === "topic" && JSON.stringify(req.content).includes('Topic to check: \\"Photosynthesis\\"')) return { keyPoints: [kp, kp, kp] };
      return HANG; // Respiration's pass and the doubts never come back
    });
    const events = await collect(analyseSession(requestFrom(segs), { llm, deadlineMs: 150 }));
    expect(events.map((e) => e.type)).toEqual(["outline", "topic", "done"]);
    const report = doneReport(events);
    expect(report.status).toBe("complete");
    expect(report.topics.map((t) => t.title)).toEqual(["Photosynthesis"]);
    expect(report.unfinished).toEqual([{ id: "t2", title: "Respiration" }]);
    expect(report.doubts).toEqual([expect.objectContaining({ id: "d1", answer: DOUBT_FALLBACK_ANSWER })]);
  });

  it("an outline not back by the deadline ends with a retryable error, the session kept for another try", async () => {
    const { llm } = llmFor(() => HANG);
    const events = await collect(analyseSession(requestFrom(segs), { llm, deadlineMs: 100 }));
    expect(events).toEqual([
      { type: "error", error: { error: "upstream_unavailable", message: expect.stringMatching(/busy.*saved/), retryable: true } },
    ]);
  });

  it("every pass carries the deadline; the outline's leaves the topics time after it", async () => {
    const { llm, requests } = llmFor((req) => (req.purpose === "outline" ? outline : req.purpose === "topic" ? { keyPoints: [kp, kp, kp] } : { answers: [{ doubtId: "d1", answer: "Energy." }] }));
    const before = Date.now();
    doneReport(await collect(analyseSession(requestFrom(segs), { llm })));
    const at = (purpose: string) => requests.find((r) => r.purpose === purpose)!.deadlineAt!;
    expect(at("topic") - before).toBeGreaterThanOrEqual(REPORT_DEADLINE_MS - 1000);
    expect(at("topic") - before).toBeLessThanOrEqual(REPORT_DEADLINE_MS + 1000);
    expect(at("doubts")).toBe(at("topic"));
    expect(at("topic") - at("outline")).toBeGreaterThan(REPORT_DEADLINE_MS * 0.25);
  });

  it("a hung local model costs a report the outline's share of the deadline, once: the rest goes to Workers AI", async () => {
    vi.useFakeTimers();
    try {
      const hung: LlmClient = {
        kind: "local",
        structured: (_request, signal) => new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new LlmError("aborted", false)))),
        // eslint-disable-next-line require-yield -- unused here
        async *streamText() {
          throw new Error("unused");
        },
      };
      const llm = createFallbackLlm(hung, createFakeLlm({ delayMs: 0 }), { breaker: { openUntil: 0 } });
      const fixture = await loadJson<SegmentFixture>("fixtures/segments/g01-photosynthesis.json");
      const started = Date.now();
      let finishedAt = 0;
      const run = collect(analyseSession(requestFrom(fixture.segments), { llm })).then((events) => ((finishedAt = Date.now()), events));
      await vi.advanceTimersByTimeAsync(REPORT_DEADLINE_MS);
      const report = doneReport(await run);
      expect(report.status).toBe("complete");
      expect(report.unfinished).toBeUndefined();
      // The outline waited its budget on the Studio (about 30 s); the topic and doubt went straight to the backup.
      expect(finishedAt - started).toBeLessThanOrEqual(REPORT_DEADLINE_MS * OUTLINE_SHARE - BACKUP_RESERVE_MS + 1000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("with the deadline near, a topic keeps its first output rather than asking again for more key points", async () => {
    let topicCalls = 0;
    const { llm } = llmFor((req) => {
      if (req.purpose === "outline") return { topics: [outline.topics[0]], doubts: [] };
      topicCalls++;
      return { keyPoints: [kp] }; // fewer than 3: with time, it would be asked once more
    });
    const report = doneReport(await collect(analyseSession(requestFrom(segs), { llm, deadlineMs: 20_000 })));
    expect(topicCalls).toBe(1);
    expect(report.topics[0]!.keyPoints).toHaveLength(1);
    expect(report.unfinished).toBeUndefined();
  });
});

describe("pipeline fix round", () => {
  const segs = segmentsFromLines([TEXT, "Aur ye sab leaves mein hota hai bas itna yaad hai mujhe."]);
  const kp = (over: Record<string, unknown>) => ({
    statement: "A fact.",
    importance: "core",
    source: "general",
    rationale: "r",
    verdict: "solid",
    evidence: "plant sunlight use karke CO2",
    correction: null,
    ...over,
    needs: over.needs ?? needsFor(over.verdict ?? "solid"),
  });

  it("keeps the first output when the 'at least 3 key points' retry throws", async () => {
    let topicCalls = 0;
    const llm = scriptedLlm((req) => {
      if (req.purpose === "outline") return { topics: [{ id: "t1", title: "P", segmentIds: ["s0"] }], doubts: [] };
      topicCalls++;
      if (topicCalls === 1) return { keyPoints: [kp({})] };
      throw new LlmError("down", false);
    });
    const report = doneReport(await collect(analyseSession(requestFrom(segs), { llm })));
    expect(topicCalls).toBe(2);
    expect(report.topics[0]!.keyPoints).toHaveLength(1);
  });

  it("repairs fuzzily only inside the topic's own segments; elsewhere only exact matches survive", async () => {
    const llm = scriptedLlm((req) => {
      if (req.purpose === "outline") return { topics: [{ id: "t1", title: "P", segmentIds: ["s0"] }], doubts: [] };
      return {
        keyPoints: [
          kp({ evidence: "leaves mein hota hai bas itna yaad hai" }), // exact, in another segment
          kp({ evidence: "leaves mein hota hai bas itna yaad nahi hai" }), // fuzzy, other segment: rejected
          kp({ evidence: "plant sunlight use karke CO2 aur paani se glucose banata hai" }),
        ],
      };
    });
    const kps = doneReport(await collect(analyseSession(requestFrom(segs), { llm }))).topics[0]!.keyPoints;
    expect(kps.map((k) => k.verdict)).toEqual(["solid", "missed", "solid"]);
    expect(kps[0]!.evidence).toBe("leaves mein hota hai bas itna yaad hai");
  });

  it("propagates an outside abort to the LLM signal", async () => {
    let seen: AbortSignal | undefined;
    const llm: LlmClient = {
      kind: "fake",
      structured(request, signal) {
        seen = signal;
        return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new LlmError("aborted", false))));
      },
      async *streamText() {},
    };
    const outside = new AbortController();
    const run = collect(analyseSession(requestFrom(segs), { llm }, outside.signal));
    await Promise.resolve();
    outside.abort();
    expect(await run).toEqual([]);
    expect(seen?.aborted).toBe(true);
  });
});

describe("exam-answer word limit", () => {
  const words = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `w${from + i}`);
  /** 260 words in 26 sentences of 10 words, streamed in 7-word-ish chunks. */
  const sentences = Array.from({ length: 26 }, (_, i) => `${words(9, i * 10).join(" ")} end${i}.`);
  const stream = (text: string, state: { signal?: AbortSignal; pulled: number }): LlmClient => ({
    kind: "fake",
    async structured() {
      throw new Error("unused");
    },
    async *streamText(_r, signal) {
      state.signal = signal;
      for (let i = 0; i < text.length; i += 37) {
        state.pulled++;
        yield text.slice(i, i + 37);
      }
    },
  });
  const request = (kind: "exam-answer" | "recap") =>
    ({
      kind,
      level: "class-10",
      transcript: "",
      material: null,
      ...(kind === "exam-answer"
        ? { topic: { id: "t1", title: "T", keyPoints: [], meter: 0, band: 0 } }
        : { report: { sessionId: "s", status: "complete", durationMs: 1, topics: [], doubts: [], gaps: [] } }),
    }) as never;

  it("stops at the last complete sentence within the limit and aborts the LLM stream", async () => {
    const text = sentences.join(" ");
    const state = { pulled: 0, signal: undefined as AbortSignal | undefined };
    let out = "";
    for await (const c of streamResourceText(request("exam-answer"), { llm: stream(text, state) })) out += c;
    expect(out.trim().split(/\s+/).length).toBeLessThanOrEqual(EXAM_ANSWER_MAX_WORDS);
    expect(out.trim().split(/\s+/).length).toBeGreaterThan(EXAM_ANSWER_MAX_WORDS - 10);
    expect(out.trimEnd().endsWith(".")).toBe(true);
    expect(text.startsWith(out)).toBe(true);
    expect(state.pulled).toBeLessThan(Math.ceil(text.length / 37));
    expect(state.signal?.aborted).toBe(true);
  });

  it("cuts at the word limit when there is no sentence boundary", async () => {
    const text = words(260).join(" ");
    let out = "";
    for await (const c of streamResourceText(request("exam-answer"), { llm: stream(text, { pulled: 0 }) })) out += c;
    expect(out.split(/\s+/)).toHaveLength(EXAM_ANSWER_MAX_WORDS);
  });

  it("passes short answers and other kinds through untouched", async () => {
    const short = sentences.slice(0, 5).join(" ");
    let out = "";
    for await (const c of streamResourceText(request("exam-answer"), { llm: stream(short, { pulled: 0 }) })) out += c;
    expect(out).toBe(short);
    let long = "";
    const text = sentences.join(" ");
    for await (const c of streamResourceText(request("recap"), { llm: stream(text, { pulled: 0 }) })) long += c;
    expect(long).toBe(text);
  });

  it("strips markdown the model added, even with markers split across chunks", async () => {
    // 37-character chunks split "**" across a boundary at least once in this text.
    const md = "## Gap fix\n**Chlorophyll** is the green pigment that *traps* sunlight. Yaad rakho: **chlorophyll = light catcher**.";
    const plain = "Gap fix\nChlorophyll is the green pigment that traps sunlight. Yaad rakho: chlorophyll = light catcher.";
    for (const kind of ["recap", "exam-answer"] as const) {
      let out = "";
      for await (const c of streamResourceText(request(kind), { llm: stream(md, { pulled: 0 }) })) out += c;
      expect(out).toBe(plain);
    }
  });
});

describe("the recap's length", () => {
  const para = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ") + ".";
  const recapOf = (...sizes: number[]) => sizes.map((n, i) => para(n, `p${i}w`)).join("\n\n");
  /** Paragraphs of 10-word sentences: sentences[i] is how many in paragraph i. */
  const sentenced = (...sentences: number[]) =>
    sentences.map((count, p) => Array.from({ length: count }, (_, s) => para(10, `p${p}s${s}w`)).join(" ")).join("\n\n");
  /** Answers each streamText call with the next text, and the cut call with `cut`; records what each call asked. */
  const sequence = (texts: Array<string | Error>, cut: number[] | Error = []) => {
    const calls: Array<{ purpose: string; system: string; content: string }> = [];
    const llm: LlmClient = {
      kind: "fake",
      async structured<T>(r: { purpose: string; system: string; content: Array<{ type: string; text?: string }> }) {
        calls.push({ purpose: r.purpose, system: r.system, content: r.content.map((c) => c.text ?? "").join("") });
        if (cut instanceof Error) throw cut;
        return { expendable: cut } as T;
      },
      async *streamText(r) {
        calls.push({ purpose: r.purpose, system: r.system, content: r.content.map((c) => (c.type === "text" ? c.text : "")).join("") });
        const next = texts[calls.filter((c) => c.purpose.startsWith("resource:")).length - 1];
        if (next === undefined) throw new Error("no more texts");
        if (next instanceof Error) throw next;
        yield next;
      },
    } as LlmClient;
    return { llm, calls };
  };
  const recap = {
    kind: "recap",
    level: "class-10",
    transcript: "Photosynthesis mein plant sunlight use karke glucose banata hai aur oxygen bahar nikalti hai, simple hai yaar.",
    material: null,
    report: { sessionId: "s", status: "complete", durationMs: 1, topics: [], doubts: [], gaps: [] },
  } as never;
  const run = async (llm: LlmClient) => {
    let out = "";
    for await (const c of streamResourceText(recap, { llm, retryDelayMs: 0 })) out += c;
    return out;
  };
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length;

  it("plans the parts in code so they add up to the two minutes, and sends a recap in range as it is", async () => {
    const { llm, calls } = sequence([recapOf(30, 120, 80, 50)]);
    expect(words(await run(llm))).toBe(280);
    expect(calls.map((c) => c.purpose)).toEqual(["resource:recap"]);
    expect(calls[0]!.system).toContain("- Length: 260 to 300 words in all, about two minutes read aloud.");
    expect(calls[0]!.system).toContain("Before you finish, check the length");
  });

  it("cuts a long draft by the sentences the model marks expendable, in its order, counted by code", async () => {
    // 2 + 14 + 14 + 4 sentences of 10 words: 340 words, so four sentences go.
    const long = sentenced(2, 14, 14, 4);
    const { llm, calls } = sequence([long], [20, 7, 1, 33, 8, 9, 10]);
    const out = await run(llm);
    expect(words(long)).toBe(340);
    expect(words(out)).toBe(300);
    expect(out).not.toContain("p2s3w0"); // 20: paragraph 3, fourth sentence
    expect(out).not.toContain("p1s4w0"); // 7
    expect(out).toContain("p0s0w0"); // 1 is a paragraph's first sentence: kept
    expect(out).toContain("p3s1w0"); // 33 is in the last paragraph: kept
    expect(out).not.toContain("p1s5w0"); // 8
    expect(out).not.toContain("p1s6w0"); // 9: now 300 words
    expect(out).toContain("p1s7w0"); // 10: the recap was short enough before it
    expect(out.split("\n\n")).toHaveLength(4);
    expect(calls.map((c) => c.purpose)).toEqual(["resource:recap", "recap-cut"]);
    expect(calls[1]!.system).toContain("Never list a sentence that gives a correction, names a point to revise, answers a doubt");
    expect(calls[1]!.content).toContain("[20] (paragraph 3) p2s3w0");
    expect(calls[1]!.content).toContain("(paragraph 4, last)");
  });

  it("never cuts below the minimum: a sentence that would take it under is skipped", async () => {
    const long = sentenced(2, 12, 12, 4); // 300 words: in range, nothing to do
    expect(words(await run(sequence([long], [5]).llm))).toBe(300);
    const over = sentenced(2, 13, 12, 4); // 310
    const out = await run(sequence([over], [5, 6, 7, 8, 9, 10, 11, 12, 13]).llm);
    expect(words(out)).toBe(300);
  });

  it("a cut that finds nothing to drop falls back to an edit, in the student's own language rule", async () => {
    const { llm, calls } = sequence([recapOf(40, 200, 100, 60), recapOf(28, 140, 70, 42)], []);
    expect(words(await run(llm))).toBe(280);
    expect(calls.map((c) => c.purpose)).toEqual(["resource:recap", "recap-cut", "resource:recap-resize"]);
    const edit = calls[2]!.system;
    expect(edit).toContain("It is 400 words now, so it needs about 130 words fewer.");
    expect(edit).toContain("- Paragraph 2: 200 words now, about 135 after.");
    expect(edit).toContain("How the student speaks (measured from their transcript)");
    expect(edit).toContain("Hindi only in Roman script, never in Devanagari");
  });

  it("lengthens a short draft, and edits a second time when the first edit still misses", async () => {
    const { llm, calls } = sequence([recapOf(20, 100, 60, 30), recapOf(25, 120, 70, 35), recapOf(28, 135, 80, 37)]);
    expect(words(await run(llm))).toBe(280);
    expect(calls[1]!.system).toContain("It is 210 words now, so it needs about 75 words more.");
    expect(calls[2]!.system).toContain("It is 250 words now");
  });

  it("keeps the closest version: an edit that does not get closer, loses paragraphs or fails never replaces it", async () => {
    const short = recapOf(20, 100, 60, 30);
    const worse = sequence([short, recapOf(10, 90, 50, 30)]);
    expect(await run(worse.llm)).toBe(short);
    expect(worse.calls).toHaveLength(2);

    expect(await run(sequence([short, new Error("upstream down")]).llm)).toBe(short);

    const lost = sequence([short, recapOf(70, 210)]);
    expect(await run(lost.llm)).toBe(short);
    const merged = sequence([short, recapOf(48, 180, 52)]);
    expect(words(await run(merged.llm))).toBe(280);

    const long = recapOf(40, 200, 100, 60);
    expect(await run(sequence([long], new Error("cut failed")).llm)).not.toBe("");
  });

  it("does not count or edit a recap written without spaces between words (Japanese, Chinese)", async () => {
    const japanese = Array.from({ length: 4 }, () => "光合成では植物が日光を使ってブドウ糖を作ります。酸素は葉の気孔から出ます。").join("\n\n");
    const { llm, calls } = sequence([japanese]);
    expect(await run(llm)).toBe(japanese);
    expect(calls).toHaveLength(1);
  });
});

describe("countPdfPages extras", () => {
  it("uses the larger of leaf objects and /Count", () => {
    const pdf = "<< /Type /Pages /Kids [1 0 R] /Count 7 >> << /Type /Page >>";
    expect(countPdfPages(new TextEncoder().encode(pdf))).toBe(7);
    expect(countPdfPages(new TextEncoder().encode("%PDF-1.7 nothing here"))).toBeNull();
  });

  it("counts the elodea fixture as 1 page", async () => {
    const { loadText } = await import("./test-helpers");
    const raw = await loadText("fixtures/material/elodea-lab-notes.pdf");
    expect(countPdfPages(new TextEncoder().encode(raw))).toBe(1);
  });
});

describe("countPdfPages", () => {
  it("counts /Type /Page but not /Type /Pages", () => {
    const pdf = "%PDF-1.4 /Type /Pages /Kids [..] /Type /Page /A /Type/Page /B /Type /Pages";
    expect(countPdfPages(new TextEncoder().encode(pdf))).toBe(2);
  });
});

describe("hasSplitPrefix", () => {
  it("finds a meaning-flipping prefix split off a word the reference uses", () => {
    expect(hasSplitPrefix("Jab oxygen nahi hoti toh an aerobic respiration hota hai", "Without oxygen, anaerobic respiration makes lactic acid.")).toBe(true);
    expect(hasSplitPrefix("ye un stable hota hai", "The nucleus is unstable.")).toBe(true);
  });

  it("ignores ordinary words and splits whose joined form the reference does not use", () => {
    expect(hasSplitPrefix("oxygen roots se bahar jaati hai", "Oxygen leaves through the stomata.")).toBe(false);
    expect(hasSplitPrefix("in the leaves", "Photosynthesis happens in the leaves.")).toBe(false);
    expect(hasSplitPrefix("an aerobic process", "Aerobic respiration needs oxygen.")).toBe(false);
  });
});

it("a wrong verdict resting on a split prefix becomes partial", async () => {
  const segments = segmentsFromLines([
    "Cellular respiration mein cell glucose ko oxygen ki help se todta hai aur energy nikalta hai.",
    "Jab oxygen nahi hoti toh an aerobic respiration hota hai, muscles mein lactic acid banta hai.",
  ]);
  const evidence = "Jab oxygen nahi hoti toh an aerobic respiration hota hai";
  const point = (statement: string, verdict: string, ev: string | null, correction: string | null) => ({ statement, importance: "core", source: "general", needs: needsFor(verdict), rationale: "r", verdict, evidence: ev, correction });
  const llm = scriptedLlm((req) =>
    req.purpose === "outline"
      ? { topics: [{ id: "t1", title: "Respiration", segmentIds: ["s0", "s1"] }], doubts: [] }
      : {
          keyPoints: [
            point("Without oxygen, anaerobic respiration makes lactic acid in muscles.", "wrong", evidence, "Anaerobic respiration hoti hai."),
            point("Glucose is broken down to release energy.", "missed", null, null),
            point("Energy is stored as ATP.", "missed", null, null),
          ],
        },
  );
  const report = doneReport(await collect(analyseSession(requestFrom(segments), { llm })));
  expect(report.topics[0]!.keyPoints[0]).toMatchObject({ verdict: "partial", correction: null });
});

describe("verdicts worked out from the needs (owner, 2026-12-12: flaky correct, partial and wrong)", () => {
  const n = (...said: Array<"stated" | "vague" | "absent" | "contradicted">) => said.map((x, i) => ({ idea: `idea ${i}`, said: x }));

  it("every need stated is solid, every need absent is missed, anything between is partial, whatever the model graded", () => {
    expect(verdictFromNeeds(n("stated", "stated"), "partial")).toBe("solid");
    expect(verdictFromNeeds(n("absent", "absent"), "partial")).toBe("missed");
    expect(verdictFromNeeds(n("stated", "absent"), "solid")).toBe("partial");
    expect(verdictFromNeeds(n("vague"), "solid")).toBe("partial");
    expect(verdictFromNeeds(n("vague", "absent"), "missed")).toBe("partial");
  });

  it("wrong needs both a contradicted need and the model's own wrong; when they disagree it is partial", () => {
    expect(verdictFromNeeds(n("stated", "contradicted"), "wrong")).toBe("wrong");
    expect(verdictFromNeeds(n("contradicted"), "partial")).toBe("partial");
    expect(verdictFromNeeds(n("stated"), "wrong")).toBe("partial");
  });

  it("without needs, the model's verdict stands", () => {
    expect(verdictFromNeeds([], "wrong")).toBe("wrong");
    expect(verdictFromNeeds(undefined, "solid")).toBe("solid");
  });

  it("a report's verdict follows the needs, not the model's overall grade", async () => {
    const segments = segmentsFromLines([TEXT]);
    const llm = scriptedLlm((req) =>
      req.purpose === "outline"
        ? { topics: [{ id: "t1", title: "Photosynthesis", segmentIds: ["s0"] }], doubts: [] }
        : {
            keyPoints: [
              // Graded solid, but one of its two ideas was never said: partial.
              { statement: "Plants make glucose from CO2 and water.", importance: "core", source: "general", needs: n("stated", "absent"), rationale: "r", verdict: "solid", evidence: "plant sunlight use karke CO2", correction: null },
              { statement: "Chlorophyll absorbs light.", importance: "core", source: "general", needs: n("absent"), rationale: "r", verdict: "missed", evidence: null, correction: null },
              { statement: "Sunlight is the energy source.", importance: "core", source: "general", needs: n("stated"), rationale: "r", verdict: "partial", evidence: "plant sunlight use karke CO2", correction: null },
            ],
          },
    );
    const report = doneReport(await collect(analyseSession(requestFrom(segments), { llm })));
    expect(report.topics[0]!.keyPoints.map((k) => k.verdict)).toEqual(["partial", "missed", "solid"]);
  });

  it("a missed the needs would raise has no quote to show it by: it stays missed, not counted as changed or as a rejected quote", async () => {
    const segments = segmentsFromLines([TEXT]);
    const logged: Array<[string, Record<string, unknown>]> = [];
    const llm = scriptedLlm((req) =>
      req.purpose === "outline"
        ? { topics: [{ id: "t1", title: "Photosynthesis", segmentIds: ["s0"] }], doubts: [] }
        : {
            keyPoints: [
              { statement: "Plants make glucose from CO2 and water.", importance: "core", source: "general", needs: n("stated", "absent"), rationale: "r", verdict: "missed", evidence: null, correction: null },
              { statement: "Sunlight is the energy source.", importance: "core", source: "general", needs: n("stated"), rationale: "r", verdict: "solid", evidence: "plant sunlight use karke CO2", correction: null },
            ],
          },
    );
    const report = doneReport(await collect(analyseSession(requestFrom(segments), { llm, log: (event, data) => logged.push([event, data]) })));
    expect(report.topics[0]!.keyPoints.map((k) => k.verdict)).toEqual(["missed", "solid"]);
    expect(logged.filter(([e]) => e === "topic.verdict_from_needs")).toEqual([]);
    expect(logged.find(([e]) => e === "analysis.done")?.[1]).toMatchObject({ rejected: 0 });
  });

  it("needs left out, or judged in words outside the four, keep the model's own verdict instead of failing the report", async () => {
    const segments = segmentsFromLines([TEXT]);
    const llm = scriptedLlm((req) => {
      if (req.purpose === "outline") return { topics: [{ id: "t1", title: "Photosynthesis", segmentIds: ["s0"] }], doubts: [] };
      const noNeeds: Record<string, unknown> = kp("solid");
      delete noNeeds.needs;
      return {
        keyPoints: [
          noNeeds,
          { ...kp("partial"), needs: [{ idea: "the idea", said: "partially stated" }] },
          { ...kp("solid"), needs: null },
        ],
      };
    });
    const events = await collect(analyseSession(requestFrom(segments), { llm }));
    expect(events.at(-1)?.type).toBe("done");
    expect(doneReport(events).topics[0]!.keyPoints.map((k) => k.verdict)).toEqual(["solid", "partial", "solid"]);
  });

  /** A key point the model graded `verdict`, quoting the transcript. */
  const kp = (verdict: string) => ({
    statement: `A fact graded ${verdict}.`,
    importance: "core",
    source: "general",
    needs: needsFor(verdict),
    rationale: "r",
    verdict,
    evidence: "plant sunlight use karke CO2",
    correction: null,
  });
});

describe("practice verdicts worked out from the needs", () => {
  const n = (...said: Array<"stated" | "vague" | "absent" | "contradicted">) => said.map((x, i) => ({ idea: `idea ${i}`, said: x }));
  it("all stated is correct; all absent or anything contradicted is wrong; the rest, half an answer included, is partly", () => {
    expect(practiceVerdict(n("stated", "stated"), "partly")).toBe("correct");
    expect(practiceVerdict(n("absent", "stated"), "wrong")).toBe("partly");
    expect(practiceVerdict(n("stated", "contradicted"), "partly")).toBe("wrong");
    expect(practiceVerdict(n("stated", "absent"), "correct")).toBe("partly");
    expect(practiceVerdict(n("vague"), "correct")).toBe("partly");
    expect(practiceVerdict(n("absent", "absent"), "partly")).toBe("wrong");
    expect(practiceVerdict(undefined, "correct")).toBe("correct");
  });

  const check = {
    level: "class-10",
    topic: "Electricity",
    type: "short",
    question: "State Ohm's law.",
    modelAnswer: "At constant temperature, the current through a conductor is proportional to the voltage across it.",
    answer: "current is proportional to voltage",
  } as const;
  const ohm = [
    { idea: "Current is proportional to voltage.", said: "stated" },
    { idea: "at constant temperature", said: "absent" },
  ] as const;

  it("a verdict the needs changed gets feedback built from the needs, never the model's feedback for its own verdict", async () => {
    const logged: string[] = [];
    const llm = scriptedLlm(() => ({ needs: ohm, verdict: "correct", feedback: "Well done, you stated the whole law." }));
    const out = await checkPracticeAnswer(check, { llm, log: (event) => logged.push(event) });
    expect(out).toEqual({ verdict: "partly", feedback: "You got this right: Current is proportional to voltage. Still missing: at constant temperature." });
    expect(logged).toContain("practice.verdict_from_needs");
  });

  it("the model's feedback stays when its verdict is the one the needs give, or when it gave no usable needs", async () => {
    const same = scriptedLlm(() => ({ needs: ohm, verdict: "partly", feedback: "You have the main idea; add that it holds at constant temperature." }));
    expect(await checkPracticeAnswer(check, { llm: same })).toEqual({ verdict: "partly", feedback: "You have the main idea; add that it holds at constant temperature." });
    const none = scriptedLlm(() => ({ verdict: "correct", feedback: "Well done." }));
    expect(await checkPracticeAnswer(check, { llm: none })).toEqual({ verdict: "correct", feedback: "Well done." });
    const odd = scriptedLlm(() => ({ needs: [{ idea: "x", said: "mostly" }], verdict: "wrong", feedback: "Not quite." }));
    expect(await checkPracticeAnswer(check, { llm: odd })).toEqual({ verdict: "wrong", feedback: "Not quite." });
  });

  it("feedback from the needs says what was right first, then what is wrong, unclear or missing", () => {
    const needs = [
      { idea: "Mass is the amount of matter", said: "stated" },
      { idea: "Weight is a force", said: "contradicted" },
      { idea: "weight depends on gravity", said: "vague" },
      { idea: "mass stays the same everywhere.", said: "absent" },
    ] as const;
    expect(practiceFeedback(needs, "wrong")).toBe(
      "You got this right: Mass is the amount of matter. The right idea: Weight is a force. Say this more clearly: weight depends on gravity. Still missing: mass stays the same everywhere.",
    );
    expect(practiceFeedback([{ idea: "A", said: "stated" }, { idea: "B", said: "stated" }], "correct")).toBe("You have every idea the question asks for: A; B.");
  });
});

describe("splitText", () => {
  it("returns text that fits as it is", () => {
    expect(splitText(" short text ", 100, 4)).toEqual([" short text "]);
    expect(splitText("   ", 100, 4)).toEqual([]);
  });

  it("cuts at paragraph breaks, else sentence ends, never past the size", () => {
    const text = `${"a".repeat(60)}\n\n${"b".repeat(60)}\n\n${"c".repeat(30)}`;
    expect(splitText(text, 100, 4)).toEqual(["a".repeat(60), `${"b".repeat(60)}\n\n${"c".repeat(30)}`]);
    expect(splitText(text, 70, 4)).toEqual(["a".repeat(60), "b".repeat(60), "c".repeat(30)]);
    const sentences = "One two three. ".repeat(20);
    for (const part of splitText(sentences, 50, 20)) {
      expect(part.length).toBeLessThanOrEqual(50);
      expect(part.endsWith(".")).toBe(true);
    }
  });

  it("stops at maxParts", () => {
    expect(splitText("x ".repeat(500), 100, 3)).toHaveLength(3);
  });
});

describe("digestMaterial: a PDF read from its text", () => {
  const file = { bytes: new TextEncoder().encode("%PDF-1.4 /Type /Page /Type /Page"), mediaType: "application/pdf", fileName: "chapter.pdf" };
  const facts = (part: number, n: number) => Array.from({ length: n }, (_, i) => ({ text: `part ${part} fact ${i + 1}`, topicHint: `Topic ${part}` }));
  const partOf = (text: string): number => Number(/part (\d+) of \d+/.exec(text)?.[1] ?? 1);

  it("a PDF that fits is read in one call, with the same input the model always had", async () => {
    const llm = scriptedLlm(() => ({ title: "Light", topics: ["Light"], facts: facts(1, 3) }));
    const digest = await digestMaterial(file, "class-9", { llm, retryDelayMs: 0, pdfToText: async () => "# Light\nLight travels straight." });
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]!.text).toMatch(/^<document_text>\n# Light\nLight travels straight\.\n<\/document_text>\n/);
    expect(llm.calls[0]!.text).toContain("File: chapter.pdf (pdf). The material follows.");
    expect(digest).toMatchObject({ kind: "pdf", fileName: "chapter.pdf", title: "Light", pages: 2 });
    expect(digest.facts.map((f) => f.id)).toEqual(["f1", "f2", "f3"]);
  });

  it("a long PDF is read in parts, each named, and the facts are shared out fairly", async () => {
    const text = Array.from({ length: 3 }, (_, i) => `Chapter ${i + 1}\n\n${"word ".repeat(PDF_PART_CHARS / 5 - 10)}`).join("\n\n");
    const llm = scriptedLlm((req) => {
      const body = req.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
      const part = partOf(body);
      return { title: `Part ${part}`, topics: [`Topic ${part}`, "Shared"], facts: facts(part, 80) };
    });
    const digest = await digestMaterial(file, "class-9", { llm, retryDelayMs: 0, pdfToText: async () => text });
    expect(llm.calls).toHaveLength(3);
    expect(llm.calls.map((c) => /This is part (\d) of 3 of its text/.exec(c.text)?.[1]).sort()).toEqual(["1", "2", "3"]);
    expect(digest.title).toBe("Part 1");
    expect(digest.topics).toEqual(["Topic 1", "Shared", "Topic 2", "Topic 3"]);
    const budget = pdfFactBudget(text.length);
    expect(digest.facts).toHaveLength(budget);
    for (const part of [1, 2, 3]) {
      expect(digest.facts.filter((f) => f.text.startsWith(`part ${part} `)).length).toBeGreaterThanOrEqual(Math.floor(budget / 3));
    }
    expect(new Set(digest.facts.map((f) => f.id)).size).toBe(digest.facts.length);
  });

  it("every section of a part keeps facts when the model lists more than are kept (owner, 2026-12-13: respiration had none)", async () => {
    const text = `${"a ".repeat(PDF_PART_CHARS / 2 - 10)}\n\n${"b ".repeat(PDF_PART_CHARS / 2 - 10)}`;
    const section = (topicHint: string, n: number) => Array.from({ length: n }, (_, i) => ({ text: `${topicHint} fact ${i + 1}`, topicHint }));
    const llm = scriptedLlm((req) => {
      const part = partOf(req.content.map((c) => (c.type === "text" ? c.text : "")).join("\n"));
      return part === 1
        ? { title: "Biology", topics: ["Photosynthesis", "Respiration", "1857"], facts: [...section("Photosynthesis", 109), ...section("Respiration", 25), ...section("1857", 19)] }
        : { title: "History", topics: ["1857"], facts: section("Aftermath", 131) };
    });
    const digest = await digestMaterial(file, "class-9", { llm, retryDelayMs: 0, pdfToText: async () => text });
    const count = (t: string) => digest.facts.filter((f) => f.topicHint === t).length;
    // About 12 pages keep 80 facts, 40 a part; part 1's go to its three sections in turn.
    expect(digest.facts).toHaveLength(80);
    expect([count("Photosynthesis"), count("Respiration"), count("1857")]).toEqual([14, 13, 13]);
    expect(count("Aftermath")).toBe(40);
  });

  it("a photo's facts are kept the same way: every topic, at most 80", async () => {
    const image = { bytes: new Uint8Array([0xff, 0xd8, 0xff]), mediaType: "image/jpeg", fileName: "page.jpg" };
    const llm = scriptedLlm(() => ({ title: "Page", topics: ["A", "B"], facts: [...facts(1, 90), { text: "the last topic's fact", topicHint: "Last" }] }));
    const digest = await digestMaterial(image, "class-9", { llm, retryDelayMs: 0 });
    expect(digest.facts).toHaveLength(80);
    expect(digest.facts.map((f) => f.text)).toContain("the last topic's fact");
    expect(digest.facts.map((f) => f.id)).toEqual(Array.from({ length: 80 }, (_, i) => `f${i + 1}`));
  });

  it("a PDF keeps as many facts as before, whatever its parts; each part is asked for its share, not 80", async () => {
    expect([10_000, 80_000, 120_000, 153_429, 600_000].map(pdfFactBudget)).toEqual([80, 80, 120, 154, MAX_MATERIAL_FACTS]);
    expect(factsPerPart(20_000, 1)).toBe(80);
    expect(factsPerPart(48_000, 2)).toBe(40);
    expect(factsPerPart(153_429, 7)).toBe(22);
    expect(factsPerPart(600_000, 32)).toBe(10);
    const text = Array.from({ length: 3 }, (_, i) => `Chapter ${i + 1}\n\n${"word ".repeat(PDF_PART_CHARS / 5 - 10)}`).join("\n\n");
    const systems: string[] = [];
    const llm = scriptedLlm((req) => {
      systems.push(req.system);
      return { title: "T", topics: [], facts: facts(1, 1) };
    });
    await digestMaterial(file, "class-9", { llm, retryDelayMs: 0, pdfToText: async () => text });
    expect(systems).toHaveLength(3);
    for (const system of systems) expect(system).toContain(`in English, up to ${factsPerPart(text.length, 3)}.`);
    expect(factsPerPart(text.length, 3)).toBe(Math.ceil(80 / 3));
    await digestMaterial(file, "class-9", { llm, retryDelayMs: 0, pdfToText: async () => "Light travels straight." });
    expect(systems[3]).toContain("in English, up to 80.");
  });

  it(`reads at most ${MAX_PDF_PARTS} parts`, async () => {
    const llm = scriptedLlm(() => ({ title: "T", topics: [], facts: facts(1, 1) }));
    await digestMaterial(file, "class-9", { llm, retryDelayMs: 0, pdfToText: async () => "word ".repeat((PDF_PART_CHARS / 5) * (MAX_PDF_PARTS + 3)) });
    expect(llm.calls).toHaveLength(MAX_PDF_PARTS);
  });

  it("a part that fails is left out; the PDF fails only when every part does", async () => {
    const text = `${"a ".repeat(PDF_PART_CHARS / 2 - 10)}\n\n${"b ".repeat(PDF_PART_CHARS / 2 - 10)}`;
    const failing = (bad: (part: number) => boolean) =>
      scriptedLlm((req) => {
        const part = partOf(req.content.map((c) => (c.type === "text" ? c.text : "")).join("\n"));
        if (bad(part)) throw new LlmError("model refused", false);
        return { title: `Part ${part}`, topics: [], facts: facts(part, 2) };
      });
    const half = await digestMaterial(file, "class-9", { llm: failing((p) => p === 1), retryDelayMs: 0, pdfToText: async () => text });
    expect(half.facts.map((f) => f.text)).toEqual(["part 2 fact 1", "part 2 fact 2"]);
    await expect(digestMaterial(file, "class-9", { llm: failing(() => true), retryDelayMs: 0, pdfToText: async () => text })).rejects.toThrow("model refused");
  });

  it("a PDF with no text fails plainly", async () => {
    const llm = scriptedLlm(() => ({ title: "T", topics: [], facts: [] }));
    await expect(digestMaterial(file, "class-9", { llm, pdfToText: async () => "  \n " })).rejects.toThrow("could not read text from the PDF");
    expect(llm.calls).toHaveLength(0);
  });
});
