import { describe, expect, it } from "vitest";
import { MAX_SESSION_MS, NO_VOICE_END_MS } from "@shared/config";
import type { ApiError } from "@shared/api";
import type { Report, Topic } from "@shared/report";
import type { Segment } from "@shared/segment";
import {
  INITIAL_SESSION_STATE,
  type InterruptionReason,
  type SessionEffect,
  type SessionEvent,
  type SessionState,
} from "@shared/session";
import { ENDED_NOT_SAVED_ANNOUNCEMENT, ENDED_WITH_REPORT_ANNOUNCEMENT, sessionReducer } from "./reducer";

const deepFreeze = <T,>(value: T): T => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
};

const seg = (i: number, text: string): Segment => ({ id: `s${i}`, seq: i, text, startMs: i * 1000, endMs: i * 1000 + 900 });
const step = (state: SessionState, event: SessionEvent) => sessionReducer(deepFreeze(state), deepFreeze(event));
const run = (state: SessionState, ...events: SessionEvent[]) => events.reduce((s, e) => step(s, e).state, state);
const types = (effects: SessionEffect[]) => effects.map((e) => e.type);

const START_EFFECTS = ["startCapture", "acquireWakeLock", "startSpeech", "persistSession", "announce"];
const granted: SessionEvent = { type: "START_TAPPED", permission: "granted", sessionId: "sess", nowMs: 1000 };
const listening = () => run(INITIAL_SESSION_STATE, granted);
const stopped = () => run(listening(), { type: "STOP_TAPPED", nowMs: 5000 });
const analysing = () => run(stopped(), { type: "SPEECH_FLUSHED" });

const retryable: ApiError = { error: "upstream_unavailable", message: "x", retryable: true };
const fatal: ApiError = { ...retryable, retryable: false };
const topic: Topic = {
  id: "t1",
  title: "T",
  meter: 1,
  band: 3,
  keyPoints: [{ id: "k", statement: "s", importance: "core", verdict: "solid", evidence: "e", correction: null, source: "general" }],
};
const report: Report = { sessionId: "sess", status: "complete", durationMs: 4000, topics: [topic], doubts: [], gaps: [] };

describe("idle", () => {
  it("START_TAPPED with granted permission starts listening with the capture effects", () => {
    const r = step(INITIAL_SESSION_STATE, granted);
    expect(r.state).toMatchObject({ status: "listening", sessionId: "sess", startedAtMs: 1000, permission: "granted" });
    expect(types(r.effects)).toEqual(START_EFFECTS);
    expect(r.effects[4]).toEqual({ type: "announce", message: "Listening. Tap Stop when you're done." });
  });

  it.each(["prompt", "unknown", "denied"] as const)("START_TAPPED with %s permission goes to priming", (permission) => {
    const r = step(INITIAL_SESSION_STATE, { type: "START_TAPPED", permission, sessionId: "s", nowMs: 1 });
    expect(r.state).toMatchObject({ status: "priming", permission });
    expect(r.effects).toEqual([]);
  });

  it("RECOVER_ORPHAN goes to analysing with that session's data", () => {
    const segments = [seg(0, "doubt stomata kya karte hain")];
    const r = step(INITIAL_SESSION_STATE, {
      type: "RECOVER_ORPHAN",
      sessionId: "old",
      startedAtMs: 10,
      durationMs: 2000,
      segments,
      gaps: [{ fromMs: 1, toMs: 2 }],
    });
    expect(r.state).toMatchObject({ status: "analysing", sessionId: "old", startedAtMs: 10, elapsedMs: 2000, doubtCount: 1 });
    expect(r.state.segments).toEqual(segments);
    expect(r.state.gaps).toEqual([{ fromMs: 1, toMs: 2 }]);
    expect(types(r.effects)).toEqual(["persistSessionEnded", "requestAnalysis"]);
  });

  it("OPEN_REPORT shows a saved report with no effects", () => {
    const r = step(INITIAL_SESSION_STATE, { type: "OPEN_REPORT", report });
    expect(r.state).toMatchObject({ status: "report", report });
    expect(r.effects).toEqual([]);
  });

  it("ignores events that do not apply", () => {
    const r = step(INITIAL_SESSION_STATE, { type: "STOP_TAPPED", nowMs: 5 });
    expect(r).toEqual({ state: INITIAL_SESSION_STATE, effects: [] });
  });
});

describe("priming", () => {
  const priming = () => run(INITIAL_SESSION_STATE, { type: "START_TAPPED", permission: "prompt", sessionId: "s", nowMs: 1 });

  it("PRIME_CONTINUE requests the mic", () => {
    const r = step(priming(), { type: "PRIME_CONTINUE" });
    expect(r.state.status).toBe("priming");
    expect(r.effects).toEqual([{ type: "requestMic" }]);
  });
  it("MIC_GRANTED starts listening with the same effects as a granted start", () => {
    const r = step(priming(), { type: "MIC_GRANTED", sessionId: "sess", nowMs: 7 });
    expect(r.state).toMatchObject({ status: "listening", sessionId: "sess", startedAtMs: 7, permission: "granted" });
    expect(types(r.effects)).toEqual(START_EFFECTS);
  });
  it("MIC_DENIED stays in priming with permission denied", () => {
    expect(step(priming(), { type: "MIC_DENIED" }).state).toMatchObject({ status: "priming", permission: "denied" });
  });
  it("PRIME_CANCEL returns to idle", () => {
    expect(step(priming(), { type: "PRIME_CANCEL" }).state.status).toBe("idle");
  });
});

describe("listening", () => {
  it("SEGMENT appends and persists, with no acknowledgement when no doubt is parked", () => {
    const s = seg(0, "photosynthesis mein plant sunlight leta hai");
    const r = step(listening(), { type: "SEGMENT", segment: s });
    expect(r.state.segments).toEqual([s]);
    expect(r.state.doubtCount).toBe(0);
    expect(r.effects).toEqual([{ type: "persistSegment", segment: s }]);
  });

  it("SEGMENT acknowledges a doubt only when the count rises", () => {
    const a = seg(0, "doubt stomata kya karte hain");
    const first = step(listening(), { type: "SEGMENT", segment: a });
    expect(first.state.doubtCount).toBe(1);
    expect(types(first.effects)).toEqual(["persistSegment", "acknowledgeDoubt"]);
    const second = step(first.state, { type: "SEGMENT", segment: seg(1, "phir transpiration dekha") });
    expect(second.state.doubtCount).toBe(1);
    expect(types(second.effects)).toEqual(["persistSegment"]);
  });

  it("a doubt completed by the next segment is acknowledged on that segment", () => {
    const s1 = step(listening(), { type: "SEGMENT", segment: seg(0, "chalo ek doubt.") });
    expect(s1.state.doubtCount).toBe(0);
    const s2 = step(s1.state, { type: "SEGMENT", segment: seg(1, "valves kyun zaroori hain?") });
    expect(s2.state.doubtCount).toBe(1);
    expect(types(s2.effects)).toContain("acknowledgeDoubt");
  });

  it("INTERIM updates interim only", () => {
    const r = step(listening(), { type: "INTERIM", text: "abhi bol raha" });
    expect(r.state.interim).toBe("abhi bol raha");
    expect(r.effects).toEqual([]);
  });

  it("TICK updates elapsedMs below the cap", () => {
    const r = step(listening(), { type: "TICK", nowMs: 4000 });
    expect(r.state).toMatchObject({ status: "listening", elapsedMs: 3000 });
    expect(r.effects).toEqual([]);
  });

  it("TICK at MAX_SESSION_MS auto-stops exactly like STOP_TAPPED", () => {
    const nowMs = 1000 + MAX_SESSION_MS;
    const tick = step(listening(), { type: "TICK", nowMs });
    const stop = step(listening(), { type: "STOP_TAPPED", nowMs });
    expect(tick).toEqual(stop);
    expect(tick.state).toMatchObject({ status: "stopping", elapsedMs: MAX_SESSION_MS });
  });

  it("INTERRUPTED moves to interrupted and RESUMED comes back", () => {
    const i = step(listening(), { type: "INTERRUPTED", atMs: 3000, reason: "track-muted" });
    expect(i.state).toMatchObject({ status: "interrupted", interruptedAtMs: 3000 });
    expect(i.effects).toEqual([]);
    const r = step(i.state, { type: "RESUMED", atMs: 4000 });
    expect(r.state.status).toBe("listening");
    expect(r.effects).toEqual([{ type: "acquireWakeLock" }]);
  });

  it("interrupted handles SEGMENT, INTERIM and TICK like listening", () => {
    const i = run(listening(), { type: "INTERRUPTED", atMs: 3000, reason: "page-hidden" });
    expect(step(i, { type: "SEGMENT", segment: seg(0, "ek do teen chaar") }).state.segments).toHaveLength(1);
    expect(step(i, { type: "INTERIM", text: "x" }).state.interim).toBe("x");
    expect(step(i, { type: "TICK", nowMs: 9000 }).state.elapsedMs).toBe(8000);
    expect(step(i, { type: "TICK", nowMs: 1000 + MAX_SESSION_MS }).state.status).toBe("stopping");
  });

  it("GAP appends, sorts and merges overlapping gaps", () => {
    const s = run(
      listening(),
      { type: "GAP", gap: { fromMs: 500, toMs: 800 } },
      { type: "GAP", gap: { fromMs: 100, toMs: 200 } },
      { type: "GAP", gap: { fromMs: 150, toMs: 600 } },
    );
    expect(s.gaps).toEqual([{ fromMs: 100, toMs: 800 }]);
    const apart = run(listening(), { type: "GAP", gap: { fromMs: 900, toMs: 950 } }, { type: "GAP", gap: { fromMs: 1, toMs: 2 } });
    expect(apart.gaps).toEqual([{ fromMs: 1, toMs: 2 }, { fromMs: 900, toMs: 950 }]);
  });

  it("BACK_PRESSED opens the stop sheet and CONFIRM_DISMISSED closes it, session keeps going", () => {
    const b = step(listening(), { type: "BACK_PRESSED" });
    expect(b.state).toMatchObject({ status: "listening", confirmStop: true });
    expect(b.effects).toEqual([]);
    expect(step(b.state, { type: "CONFIRM_DISMISSED" }).state.confirmStop).toBe(false);
  });

  it("STOP_TAPPED from listening stops with the stop effects", () => {
    const r = step(run(listening(), { type: "BACK_PRESSED" }), { type: "STOP_TAPPED", nowMs: 5000 });
    expect(r.state).toMatchObject({ status: "stopping", confirmStop: false, elapsedMs: 4000 });
    expect(r.effects).toEqual([
      { type: "stopCapture" },
      { type: "stopSpeech" },
      { type: "releaseWakeLock" },
      { type: "announce", message: "Stopped. Preparing your report." },
    ]);
  });

  it("STOP_TAPPED from interrupted also stops", () => {
    const i = run(listening(), { type: "INTERRUPTED", atMs: 3000, reason: "socket-down" });
    expect(step(i, { type: "STOP_TAPPED", nowMs: 6000 }).state).toMatchObject({ status: "stopping", elapsedMs: 5000 });
  });
});

describe("stopping and analysing", () => {
  it("SPEECH_FLUSHED goes to analysing and requests analysis", () => {
    const r = step(stopped(), { type: "SPEECH_FLUSHED" });
    expect(r.state.status).toBe("analysing");
    expect(types(r.effects)).toEqual(["persistSessionEnded", "requestAnalysis"]);
  });

  it("REPORT_EVENT outline, topic and doubt fill partial", () => {
    const doubt = { id: "d1", question: "q", quote: "q", answer: "a", topicId: null };
    const s = run(
      analysing(),
      { type: "REPORT_EVENT", event: { type: "outline", topics: [{ id: "t1", title: "T" }], doubts: [{ id: "d1", question: "q", quote: "q", topicId: null }] } },
      { type: "REPORT_EVENT", event: { type: "topic", topic } },
      { type: "REPORT_EVENT", event: { type: "doubt", doubt } },
    );
    expect(s.status).toBe("analysing");
    expect(s.partial?.outline?.topics).toEqual([{ id: "t1", title: "T" }]);
    expect(s.partial?.topics).toEqual([topic]);
    expect(s.partial?.doubts).toEqual([doubt]);
  });

  it("REPORT_EVENT done goes to report, persists it and focuses the heading", () => {
    const r = step(analysing(), { type: "REPORT_EVENT", event: { type: "done", report } });
    expect(r.state).toMatchObject({ status: "report", report });
    expect(r.effects).toEqual([{ type: "persistReport", report }, { type: "focusReportHeading" }]);
  });

  it("REPORT_EVENT error goes to failed and persists pending analysis", () => {
    const r = step(analysing(), { type: "REPORT_EVENT", event: { type: "error", error: retryable } });
    expect(r.state).toMatchObject({ status: "failed", error: retryable });
    expect(r.effects).toEqual([{ type: "persistAnalysisPending" }]);
  });

  it("ANALYSIS_FAILED goes to failed and persists pending analysis", () => {
    const r = step(analysing(), { type: "ANALYSIS_FAILED", error: fatal });
    expect(r.state).toMatchObject({ status: "failed", error: fatal });
    expect(r.effects).toEqual([{ type: "persistAnalysisPending" }]);
  });
});

describe("failed and report", () => {
  const failed = (error: ApiError) => run(analysing(), { type: "ANALYSIS_FAILED", error });

  it("RETRY goes back to analysing with partial cleared", () => {
    const withPartial = run(analysing(), { type: "REPORT_EVENT", event: { type: "topic", topic } }, { type: "ANALYSIS_FAILED", error: fatal });
    const r = step(withPartial, { type: "RETRY" });
    expect(r.state).toMatchObject({ status: "analysing", partial: null, error: null });
    expect(r.effects).toEqual([{ type: "requestAnalysis" }]);
  });

  it("ONLINE retries only when the error is retryable", () => {
    expect(step(failed(retryable), { type: "ONLINE" }).state.status).toBe("analysing");
    expect(types(step(failed(retryable), { type: "ONLINE" }).effects)).toEqual(["requestAnalysis"]);
    const stay = step(failed(fatal), { type: "ONLINE" });
    expect(stay.state.status).toBe("failed");
    expect(stay.effects).toEqual([]);
  });

  describe("checking a report again (notes added on it, or Check again)", () => {
    const onReport = () => run(analysing(), { type: "REPORT_EVENT", event: { type: "done", report } });
    const checking = () => run(onReport(), { type: "REANALYSE" });
    const newer: Report = { ...report, durationMs: 9000 };

    it("REANALYSE keeps the report on screen while it is checked again", () => {
      const r = step(onReport(), { type: "REANALYSE" });
      expect(r.state).toMatchObject({ status: "report", report, recheck: "checking", partial: null, error: null });
      expect(r.effects).toEqual([{ type: "requestAnalysis" }]);
    });

    it("the new report's partial events change nothing on screen; done replaces the report and says so", () => {
      const mid = run(checking(), { type: "REPORT_EVENT", event: { type: "outline", topics: [{ id: "t1", title: "T" }], doubts: [] } });
      expect(mid).toMatchObject({ status: "report", report, recheck: "checking" });
      const r = step(mid, { type: "REPORT_EVENT", event: { type: "done", report: newer } });
      expect(r.state).toMatchObject({ status: "report", report: newer, recheck: null, partial: null });
      expect(r.effects).toEqual([
        { type: "persistReport", report: newer },
        { type: "announce", message: "Your report is updated." },
      ]);
    });

    it.each([
      ["a report stream error", { type: "REPORT_EVENT", event: { type: "error", error: fatal } }],
      ["a failed request", { type: "ANALYSIS_FAILED", error: fatal }],
    ] as const)("%s keeps the earlier report on screen and saved, and says it couldn't update it", (_, event) => {
      const r = step(checking(), event);
      expect(r.state).toMatchObject({ status: "report", report, recheck: "failed", error: fatal });
      expect(types(r.effects)).toEqual(["keepEarlierReport", "announce"]);
      expect(r.effects[1]).toEqual({ type: "announce", message: "Couldn't update your report. Your earlier report is still here." });
    });

    it("Try again checks it again; a second REANALYSE while checking is ignored", () => {
      const failedOnce = run(checking(), { type: "ANALYSIS_FAILED", error: fatal });
      expect(step(failedOnce, { type: "REANALYSE" }).state).toMatchObject({ report, recheck: "checking", error: null });
      expect(step(checking(), { type: "REANALYSE" }).effects).toEqual([]);
    });

    it("back online retries a check that failed for being offline, not one that failed for good", () => {
      const offline = run(checking(), { type: "ANALYSIS_FAILED", error: retryable });
      const back = step(offline, { type: "ONLINE" });
      expect(back.state).toMatchObject({ status: "report", report, recheck: "checking" });
      expect(back.effects).toEqual([{ type: "requestAnalysis" }]);
      expect(step(run(checking(), { type: "ANALYSIS_FAILED", error: fatal }), { type: "ONLINE" }).effects).toEqual([]);
    });

    it("closing while it is checked again leaves no trace of the check", () => {
      expect(step(checking(), { type: "CLOSE" }).state).toEqual(INITIAL_SESSION_STATE);
    });
  });

  it("CLOSE from report or failed resets to the initial state", () => {
    expect(step(run(analysing(), { type: "REPORT_EVENT", event: { type: "done", report } }), { type: "CLOSE" })).toEqual({
      state: INITIAL_SESSION_STATE,
      effects: [],
    });
    expect(step(failed(fatal), { type: "CLOSE" }).state).toEqual(INITIAL_SESSION_STATE);
  });
});

describe("purity", () => {
  it("never mutates its input state (frozen) across a whole session", () => {
    const events: SessionEvent[] = [
      granted,
      { type: "SEGMENT", segment: seg(0, "doubt stomata kya karte hain") },
      { type: "INTERIM", text: "x" },
      { type: "GAP", gap: { fromMs: 1, toMs: 5 } },
      { type: "GAP", gap: { fromMs: 3, toMs: 9 } },
      { type: "INTERRUPTED", atMs: 10, reason: "track-ended" },
      { type: "RESUMED", atMs: 20 },
      { type: "BACK_PRESSED" },
      { type: "STOP_TAPPED", nowMs: 5000 },
      { type: "SPEECH_FLUSHED" },
      { type: "REPORT_EVENT", event: { type: "topic", topic } },
      { type: "REPORT_EVENT", event: { type: "done", report } },
      { type: "REANALYSE" },
      { type: "ANALYSIS_FAILED", error: retryable },
      { type: "RETRY" },
      { type: "ANALYSIS_FAILED", error: retryable },
      { type: "CLOSE" },
    ];
    expect(() => run(INITIAL_SESSION_STATE, ...events)).not.toThrow();
  });
});

/** Invariant 2: no announce between listening and stopping. */
describe("invariant 2", () => {
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const TEXTS = [
    "doubt stomata kya karte hain",
    "ek doubt.",
    "valves kyun zaroori hain?",
    "koi doubt nahi hai",
    "photosynthesis mein sunlight lagta hai",
    "Doubt.",
  ];
  const REASONS: InterruptionReason[] = ["track-muted", "track-ended", "audio-context-interrupted", "page-hidden", "socket-down"];

  it("never announces across long random sequences of non-stopping events", () => {
    for (let seed = 1; seed <= 25; seed++) {
      const next = rng(seed);
      const pick = <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!;
      let state = listening();
      for (let i = 0; i < 400; i++) {
        const kind = Math.floor(next() * 8);
        const event: SessionEvent =
          kind === 0 ? { type: "SEGMENT", segment: seg(state.segments.length, pick(TEXTS)) }
          : kind === 1 ? { type: "INTERIM", text: pick(TEXTS) }
          : kind === 2 ? { type: "TICK", nowMs: 1000 + Math.floor(next() * (MAX_SESSION_MS - 1)) }
          : kind === 3 ? { type: "INTERRUPTED", atMs: i, reason: pick(REASONS) }
          : kind === 4 ? { type: "RESUMED", atMs: i }
          : kind === 5 ? { type: "GAP", gap: { fromMs: Math.floor(next() * 1000), toMs: 1000 + Math.floor(next() * 1000) } }
          : kind === 6 ? { type: "BACK_PRESSED" }
          : { type: "CONFIRM_DISMISSED" };
        const r = step(state, event);
        expect(r.effects.some((e) => e.type === "announce")).toBe(false);
        expect(["listening", "interrupted"]).toContain(r.state.status);
        state = r.state;
      }
    }
  });
});

describe("orchestrator regression: final flush while stopping", () => {
  it("keeps a segment that arrives while stopping, without acknowledging", () => {
    const listening = sessionReducer(INITIAL_SESSION_STATE, {
      type: "START_TAPPED",
      permission: "granted",
      sessionId: "s",
      nowMs: 0,
    }).state;
    const stopping = sessionReducer(listening, { type: "STOP_TAPPED", nowMs: 5000 }).state;
    const seg = { id: "s9", seq: 0, startMs: 4000, endMs: 4900, text: "Doubt: stomata kya karte hain?" };
    const out = sessionReducer(stopping, { type: "SEGMENT", segment: seg });
    expect(out.state.segments).toHaveLength(1);
    expect(out.state.doubtCount).toBe(1);
    expect(out.effects).toEqual([{ type: "persistSegment", segment: seg }]);
  });
});

describe("orchestrator: CLOSE while analysing", () => {
  it("returns to idle (the engine finishes the saved session in the background)", () => {
    const analysing = { ...INITIAL_SESSION_STATE, status: "analysing" as const, sessionId: "s1" };
    expect(sessionReducer(analysing, { type: "CLOSE" }).state).toEqual(INITIAL_SESSION_STATE);
  });
});

describe("no voice: asking, the check, ending by itself (owner, 2026-12-13)", () => {
  const TWENTY_TWO = "photosynthesis is how plants make food from light water and carbon dioxide in the leaves using chlorophyll and the sun every day";
  const asking = (...before: SessionEvent[]) => run(listening(), ...before, { type: "NO_VOICE", atMs: 20_000, kind: "silent" });

  it("asking sets when it ends by itself; RESUMED clears it", () => {
    const s = asking();
    expect(s).toMatchObject({ status: "interrupted", noVoice: "silent", noVoiceEndsAtMs: 20_000 + NO_VOICE_END_MS });
    expect(step(s, { type: "RESUMED", atMs: 21_000 }).state).toMatchObject({ status: "listening", noVoice: null, noVoiceEndsAtMs: null });
  });

  it("the microphone check holds the clock; closing it gives another 30 s", () => {
    const open = step(asking(), { type: "NO_VOICE_CHECK", open: true, nowMs: 25_000 }).state;
    expect(open.noVoiceEndsAtMs).toBeNull();
    expect(step(open, { type: "NO_VOICE_CHECK", open: false, nowMs: 40_000 }).state.noVoiceEndsAtMs).toBe(40_000 + NO_VOICE_END_MS);
    // Not asking: nothing to hold.
    expect(step(listening(), { type: "NO_VOICE_CHECK", open: true, nowMs: 2000 }).state.noVoiceEndsAtMs).toBeNull();
  });

  it("ending with too little heard: back to idle, the session deleted, nothing kept", () => {
    const r = step(asking({ type: "SEGMENT", segment: seg(0, "ek do teen") }), { type: "NO_VOICE_END", nowMs: 50_000 });
    expect(r.state).toMatchObject({ status: "idle", sessionId: null, segments: [], endedBy: "inaudible", permission: "granted" });
    expect(r.effects).toEqual([
      { type: "stopCapture" },
      { type: "releaseWakeLock" },
      { type: "discardSession", sessionId: "sess" },
      { type: "announce", message: ENDED_NOT_SAVED_ANNOUNCEMENT },
    ]);
  });

  it("ending with enough heard: stops for a report of what was heard, ending where listening paused", () => {
    const r = step(asking({ type: "SEGMENT", segment: seg(0, TWENTY_TWO) }), { type: "NO_VOICE_END", nowMs: 50_000 });
    expect(r.state).toMatchObject({ status: "stopping", endedBy: "inaudible", elapsedMs: 19_000, noVoiceEndsAtMs: null });
    expect(types(r.effects)).toEqual(["stopCapture", "stopSpeech", "releaseWakeLock", "announce"]);
    expect(r.effects.at(-1)).toEqual({ type: "announce", message: ENDED_WITH_REPORT_ANNOUNCEMENT });
    // The report keeps the mark until it is closed.
    const report = run(r.state, { type: "SPEECH_FLUSHED" });
    expect(report.endedBy).toBe("inaudible");
    expect(step({ ...report, status: "report" }, { type: "CLOSE" }).state.endedBy).toBeNull();
  });

  it("NO_VOICE_END does nothing unless it is asking", () => {
    const l = listening();
    expect(step(l, { type: "NO_VOICE_END", nowMs: 50_000 }).state).toBe(l);
    const i = run(l, { type: "INTERRUPTED", atMs: 3000, reason: "page-hidden" });
    expect(step(i, { type: "NO_VOICE_END", nowMs: 50_000 }).state).toBe(i);
  });

  it("RESTART at the start: the empty session goes and a new one starts; part-way through it does nothing", () => {
    const r = step(asking(), { type: "RESTART", sessionId: "sess2", nowMs: 60_000 });
    expect(r.state).toMatchObject({ status: "listening", sessionId: "sess2", startedAtMs: 60_000, noVoice: null, noVoiceEndsAtMs: null });
    expect(types(r.effects)).toEqual(["discardSession", ...START_EFFECTS]);
    expect(r.effects[0]).toEqual({ type: "discardSession", sessionId: "sess" });
    const partWay = asking({ type: "SEGMENT", segment: seg(0, "ek do") });
    expect(step(partWay, { type: "RESTART", sessionId: "sess2", nowMs: 60_000 }).state).toBe(partWay);
  });

  it("DISMISS_ENDED clears the note; starting again clears it too", () => {
    const ended = step(asking(), { type: "NO_VOICE_END", nowMs: 50_000 }).state;
    expect(step(ended, { type: "DISMISS_ENDED" }).state.endedBy).toBeNull();
    expect(step(ended, { ...granted, sessionId: "next" }).state.endedBy).toBeNull();
  });
});
