import { MAX_SESSION_MS } from "@shared/config";
import type { Gap } from "@shared/report";
import {
  INITIAL_SESSION_STATE,
  type NoVoiceKind,
  type PartialReport,
  type ReducerResult,
  type SessionEffect,
  type SessionEvent,
  type SessionReducer,
  type SessionState,
} from "@shared/session";
import { countParkedDoubts } from "../../core/doubt";

const LISTENING_ANNOUNCEMENT = "Listening. Tap Stop when you're done.";
/** Said once listening has paused and the microphone is let go (the engine), so the screen reader's voice is not recorded. */
export const NO_VOICE_ANNOUNCEMENT: Record<NoVoiceKind, string> = {
  silent: "No voice detected. Are you speaking? Listening is paused. Tap Yes, keep listening to carry on, or Stop.",
  "no-words": "Rewise can't make out any words. Are you speaking? Listening is paused. Tap Yes, keep listening to carry on, or Stop.",
};
const STOPPING_ANNOUNCEMENT = "Stopped. Preparing your report.";

const result = (state: SessionState, effects: SessionEffect[] = []): ReducerResult => ({ state, effects });

const emptyPartial = (): PartialReport => ({ outline: null, topics: [], doubts: [] });

const isCapturing = (s: SessionState) => s.status === "listening" || s.status === "interrupted";

const mergeGaps = (gaps: readonly Gap[], gap: Gap): Gap[] => {
  const sorted = [...gaps, gap].sort((a, b) => a.fromMs - b.fromMs || a.toMs - b.toMs);
  const merged: Gap[] = [];
  for (const g of sorted) {
    const last = merged[merged.length - 1];
    if (last && g.fromMs <= last.toMs) merged[merged.length - 1] = { fromMs: last.fromMs, toMs: Math.max(last.toMs, g.toMs) };
    else merged.push({ ...g });
  }
  return merged;
};

const startListening = (state: SessionState, sessionId: string, nowMs: number): ReducerResult =>
  result(
    {
      ...INITIAL_SESSION_STATE,
      status: "listening",
      sessionId,
      startedAtMs: nowMs,
      permission: "granted",
    },
    [
      { type: "startCapture" },
      { type: "acquireWakeLock" },
      { type: "startSpeech" },
      { type: "persistSession" },
      { type: "announce", message: LISTENING_ANNOUNCEMENT },
    ],
  );

const stop = (state: SessionState, nowMs: number): ReducerResult => {
  const elapsedMs = state.startedAtMs === null ? state.elapsedMs : Math.max(0, nowMs - state.startedAtMs);
  return result({ ...state, status: "stopping", confirmStop: false, elapsedMs, notice: null, noVoice: null }, [
    { type: "stopCapture" },
    { type: "stopSpeech" },
    { type: "releaseWakeLock" },
    { type: "announce", message: STOPPING_ANNOUNCEMENT },
  ]);
};

const startAnalysing = (state: SessionState): ReducerResult =>
  result({ ...state, status: "analysing", partial: null, report: null, error: null }, [{ type: "requestAnalysis" }]);

const reportEvent = (state: SessionState, event: Extract<SessionEvent, { type: "REPORT_EVENT" }>["event"]): ReducerResult => {
  const partial = state.partial ?? emptyPartial();
  switch (event.type) {
    case "outline":
      return result({ ...state, partial: { ...partial, outline: { topics: event.topics, doubts: event.doubts } } });
    case "topic":
      return result({
        ...state,
        partial: { ...partial, topics: [...partial.topics.filter((t) => t.id !== event.topic.id), event.topic] },
      });
    case "doubt":
      return result({
        ...state,
        partial: { ...partial, doubts: [...partial.doubts.filter((d) => d.id !== event.doubt.id), event.doubt] },
      });
    case "done":
      return result({ ...state, status: "report", report: event.report, error: null }, [
        { type: "persistReport", report: event.report },
        { type: "focusReportHeading" },
      ]);
    case "error":
      return result({ ...state, status: "failed", error: event.error }, [{ type: "persistAnalysisPending" }]);
  }
};

export const sessionReducer: SessionReducer = (state, event) => {
  switch (event.type) {
    case "START_TAPPED":
      if (state.status !== "idle") return result(state);
      if (event.permission === "granted") return startListening(state, event.sessionId, event.nowMs);
      return result({ ...state, status: "priming", permission: event.permission });

    case "PRIME_CONTINUE":
      return state.status === "priming" ? result(state, [{ type: "requestMic" }]) : result(state);

    case "MIC_GRANTED":
      return state.status === "priming" ? startListening(state, event.sessionId, event.nowMs) : result(state);

    case "MIC_DENIED":
      return state.status === "priming" ? result({ ...state, permission: "denied" }) : result(state);

    case "PRIME_CANCEL":
      return state.status === "priming" ? result({ ...state, status: "idle" }) : result(state);

    case "SEGMENT": {
      // The recogniser's final flush arrives while stopping: keep it (invariant 3), but never acknowledge.
      const flushing = state.status === "stopping";
      if (!isCapturing(state) && !flushing) return result(state);
      if (state.segments.some((s) => s.id === event.segment.id)) return result(state);
      const segments = [...state.segments, event.segment];
      const doubtCount = countParkedDoubts(segments);
      const effects: SessionEffect[] = [{ type: "persistSegment", segment: event.segment }];
      if (!flushing && doubtCount > state.doubtCount) effects.push({ type: "acknowledgeDoubt" });
      return result({ ...state, segments, doubtCount: Math.max(doubtCount, state.doubtCount) }, effects);
    }

    case "INTERIM":
      return isCapturing(state) ? result({ ...state, interim: event.text }) : result(state);

    case "TICK": {
      if (!isCapturing(state) || state.startedAtMs === null) return result(state);
      const elapsedMs = event.nowMs - state.startedAtMs;
      if (elapsedMs >= MAX_SESSION_MS) return stop(state, event.nowMs);
      return result({ ...state, elapsedMs });
    }

    case "INTERRUPTED":
      return state.status === "listening" ? result({ ...state, status: "interrupted", interruptedAtMs: event.atMs }) : result(state);

    case "NO_VOICE":
      return state.status === "listening"
        ? result({ ...state, status: "interrupted", interruptedAtMs: event.atMs, noVoice: event.kind, notice: null }, [
            { type: "noVoicePause", kind: event.kind },
          ])
        : result(state);

    case "NOTICE":
      return isCapturing(state) && state.notice !== event.notice ? result({ ...state, notice: event.notice }) : result(state);

    case "RESUMED":
      return state.status === "interrupted"
        ? result({ ...state, status: "listening", interruptedAtMs: null, noVoice: null }, [{ type: "acquireWakeLock" }])
        : result(state);

    case "GAP":
      return isCapturing(state) ? result({ ...state, gaps: mergeGaps(state.gaps, event.gap) }) : result(state);

    case "BACK_PRESSED":
      return isCapturing(state) ? result({ ...state, confirmStop: true }) : result(state);

    case "CONFIRM_DISMISSED":
      return isCapturing(state) ? result({ ...state, confirmStop: false }) : result(state);

    case "STOP_TAPPED":
      return isCapturing(state) ? stop(state, event.nowMs) : result(state);

    case "SPEECH_FLUSHED":
      return state.status === "stopping"
        ? result({ ...state, status: "analysing", partial: null }, [{ type: "persistSessionEnded" }, { type: "requestAnalysis" }])
        : result(state);

    case "REPORT_EVENT":
      return state.status === "analysing" ? reportEvent(state, event.event) : result(state);

    case "ANALYSIS_FAILED":
      return state.status === "analysing"
        ? result({ ...state, status: "failed", error: event.error }, [{ type: "persistAnalysisPending" }])
        : result(state);

    case "RETRY":
      return state.status === "failed" ? startAnalysing(state) : result(state);

    case "ONLINE":
      return state.status === "failed" && state.error?.retryable ? startAnalysing(state) : result(state);

    case "REANALYSE":
      return state.status === "report" ? startAnalysing(state) : result(state);

    case "CLOSE":
      // analysing → idle too: the session is already saved as pending-analysis; the engine finishes it in the background.
      return state.status === "report" || state.status === "failed" || state.status === "analysing"
        ? result(INITIAL_SESSION_STATE)
        : result(state);

    case "RECOVER_ORPHAN":
      if (state.status !== "idle") return result(state);
      return result(
        {
          ...state,
          status: "analysing",
          sessionId: event.sessionId,
          startedAtMs: event.startedAtMs,
          elapsedMs: event.durationMs,
          segments: [...event.segments],
          doubtCount: countParkedDoubts(event.segments),
          gaps: [...event.gaps],
          partial: null,
          report: null,
          error: null,
        },
        [{ type: "persistSessionEnded" }, { type: "requestAnalysis" }],
      );

    case "OPEN_REPORT":
      if (state.status !== "idle") return result(state);
      return result({
        ...state,
        status: "report",
        sessionId: event.report.sessionId,
        elapsedMs: event.report.durationMs,
        gaps: [...event.report.gaps],
        report: event.report,
      });
  }
};
