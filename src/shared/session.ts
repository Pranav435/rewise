/**
 * Session state machine contract (prompt.md §6 `session`). Owned by the orchestrator.
 * Implementation: `sessionReducer` in src/client/session/reducer.ts, a PURE reducer:
 *   (state, event) => { state, effects }
 * No I/O, no timers, no Date.now() inside: time arrives in events. Effects are executed by the
 * session engine (src/client/session/engine.ts), which feeds results back as events.
 *
 * Transition table (anything not listed leaves state unchanged and emits no effects):
 *
 * idle        START_TAPPED{permission:"granted", sessionId, nowMs}
 *               → listening; effects: startCapture, acquireWakeLock, startSpeech, persistSession,
 *                 announce("Listening. Tap Stop when you're done.")
 * idle        START_TAPPED{permission:"prompt"|"unknown"|"denied"} → priming (permission copied)
 * priming     PRIME_CONTINUE → priming; effects: requestMic
 * priming     MIC_GRANTED{sessionId, nowMs} → listening; same effects as the granted START_TAPPED
 * priming     MIC_DENIED → priming with permission "denied" (UI shows the recovery screen)
 * priming     PRIME_CANCEL → idle
 * listening   SEGMENT{segment} → listening; segments appended; effects: persistSegment;
 *               if the parked-doubt count (src/core/doubt.ts over all segments) went up:
 *               doubtCount updated + effect acknowledgeDoubt (vibrate only; never announce)
 * listening   INTERIM{text} → listening; interim updated (Peek only, never announced)
 * listening   TICK{nowMs} → elapsedMs = nowMs - startedAtMs; if elapsedMs >= MAX_SESSION_MS
 *               behave exactly as STOP_TAPPED
 * listening   INTERRUPTED{atMs, reason} → interrupted; interruptedAtMs = atMs
 * listening   NO_VOICE{atMs, kind} → interrupted; interruptedAtMs = atMs, noVoice = kind, notice cleared,
 *               noVoiceEndsAtMs = atMs + NO_VOICE_END_MS (15 s without a word, at the start or part-way through);
 *               effects: noVoicePause(kind) (nothing heard at the start: the engine pings, lets go of the
 *               microphone, then asks whether they are speaking)
 * listening|interrupted NOTICE{notice} → notice set (a listening problem shown while it lasts; no effects)
 * interrupted RESUMED{atMs} → listening; noVoice and noVoiceEndsAtMs cleared; effects: acquireWakeLock
 * interrupted NO_VOICE_CHECK{open, nowMs} (paused for no voice) → the microphone check opened from the question:
 *               open clears noVoiceEndsAtMs (it never ends by itself during a check); closed sets it to
 *               nowMs + NO_VOICE_END_MS again
 * interrupted NO_VOICE_END{nowMs} (paused for no voice: no answer in time, or End session) → endedBy = "inaudible";
 *               with at least MIN_WORDS_FOR_ANALYSIS words heard: as STOP_TAPPED, ending when listening paused, so
 *               the report covers what was heard; with fewer: idle, the session discarded (effects: stopCapture,
 *               releaseWakeLock, discardSession, announce), nothing saved
 * interrupted RESTART{sessionId, nowMs} (paused for no voice, nothing heard yet: Start again after the microphone
 *               check) → listening as a new session; effects: discardSession(the old one), then as START_TAPPED
 * idle        DISMISS_ENDED → endedBy cleared (the note on home that the last session ended unheard)
 * interrupted SEGMENT / INTERIM / TICK → same as in listening
 * listening|interrupted GAP{gap} → gaps appended (sorted, merged if overlapping)
 * listening|interrupted BACK_PRESSED → confirmStop = true (the "stop session?" sheet; session keeps going)
 * listening|interrupted CONFIRM_DISMISSED → confirmStop = false
 * listening|interrupted STOP_TAPPED{nowMs} → stopping; confirmStop false, notice and noVoice cleared; elapsedMs final;
 *               effects: stopCapture, stopSpeech, releaseWakeLock,
 *               announce("Stopped. Preparing your report.")
 * stopping    SEGMENT{segment} → stopping; appended + persistSegment + doubtCount updated, never acknowledgeDoubt
 *               (the recogniser's final flush; a duplicate segment id is ignored in every state)
 * stopping    SPEECH_FLUSHED → analysing; effects: persistSessionEnded, requestAnalysis
 * analysing   REPORT_EVENT{event} → analysing; partial updated (outline/topic/doubt);
 *               on event.type "done": → report; report set; effects: persistReport, focusReportHeading
 *               on event.type "error": → failed; error set; effects: persistAnalysisPending
 * analysing   ANALYSIS_FAILED{error} → failed; effects: persistAnalysisPending
 *               (network off at Stop, timeout, 5xx; the session and its segments are already saved)
 * failed      RETRY → analysing; partial cleared; effects: requestAnalysis
 * failed      ONLINE → same as RETRY when error.retryable
 * report      REANALYSE → report; the report stays on screen while it is checked again, recheck = "checking",
 *               partial cleared; effects: requestAnalysis (after notes are added on the report, or Check again on
 *               topics it could not finish; owner, 2026-12-13: the report must never vanish while that happens)
 * report      REPORT_EVENT while recheck = "checking": outline/topic/doubt update partial (not shown);
 *               "done" → the new report replaces the old, recheck cleared; effects: persistReport,
 *               announce("Your report is updated.")
 *               "error", or ANALYSIS_FAILED → recheck = "failed", error set, the old report kept;
 *               effects: keepEarlierReport, announce(...)
 * report      ONLINE while recheck = "failed" and error.retryable → checks again, as REANALYSE
 * report|failed|analysing CLOSE → idle (fresh context). From analysing, the session is already saved as
 *               pending-analysis; the engine aborts the on-screen stream and its pending queue finishes it.
 * idle        RECOVER_ORPHAN{session, segments, gaps, nowMs} → analysing with that session's data;
 *               effects: persistSessionEnded, requestAnalysis
 * idle        OPEN_REPORT{report} → report (reading a saved report; no effects)
 *
 * Invariant 2: between `listening` and `stopping` the only effects allowed are
 * persistSegment, acknowledgeDoubt, acquireWakeLock, noVoicePause and the transitions above. Never announce: the
 * one thing said in that time, noVoicePause's question, is said by the engine after the microphone is let go.
 */
import type { Gap, Report } from "./report";
import type { Segment } from "./segment";
import type { ApiError, OutlineDoubt, OutlineTopic, ReportEvent } from "./api";
import type { Doubt, Topic } from "./report";

export const SESSION_STATUSES = [
  "idle",
  "priming",
  "listening",
  "interrupted",
  "stopping",
  "analysing",
  "report",
  "failed",
] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export type MicPermission = "unknown" | "prompt" | "granted" | "denied";

export type InterruptionReason =
  | "track-muted"
  | "track-ended"
  | "audio-context-interrupted"
  | "page-hidden"
  | "socket-down";

/** A problem shown on the listening screen while it lasts (src/core/listen-health.ts). */
export type ListenNotice = "offline" | "offline-losing" | "reconnecting" | "reconnecting-losing" | "quiet";

/** Why listening paused to ask whether the student is speaking: hardly any sound, or sound but no words. */
export type NoVoiceKind = "silent" | "no-words";

/** Report as it streams in, before `done`. */
export interface PartialReport {
  outline: { topics: OutlineTopic[]; doubts: OutlineDoubt[] } | null;
  topics: Topic[];
  doubts: Doubt[];
}

export interface SessionState {
  status: SessionStatus;
  sessionId: string | null;
  /** Epoch ms of the Start tap that began capture. */
  startedAtMs: number | null;
  elapsedMs: number;
  permission: MicPermission;
  segments: Segment[];
  interim: string;
  doubtCount: number;
  gaps: Gap[];
  interruptedAtMs: number | null;
  /** Paused after nothing was heard at the start, to ask whether they are speaking; null otherwise. */
  noVoice: NoVoiceKind | null;
  /** A problem with listening right now (no internet, the connection dropped, a faint voice); null when all is well. */
  notice: ListenNotice | null;
  confirmStop: boolean;
  partial: PartialReport | null;
  report: Report | null;
  error: ApiError | null;
  /**
   * The report on screen being checked again (notes added to it, or Check again): it stays shown meanwhile. "failed"
   * when that did not work: the report shown is still the earlier one. Null otherwise.
   */
  recheck: "checking" | "failed" | null;
  /**
   * Paused to ask whether the student is speaking: when the session ends by itself unless they answer (session clock,
   * as startedAtMs). Null otherwise, and while the microphone check opened from that question is open.
   */
  noVoiceEndsAtMs: number | null;
  /** The session ended because Rewise could not hear the student: said on its report, or on home when not saved. */
  endedBy: "inaudible" | null;
}

export const INITIAL_SESSION_STATE: SessionState = {
  status: "idle",
  sessionId: null,
  startedAtMs: null,
  elapsedMs: 0,
  permission: "unknown",
  segments: [],
  interim: "",
  doubtCount: 0,
  gaps: [],
  interruptedAtMs: null,
  noVoice: null,
  notice: null,
  confirmStop: false,
  partial: null,
  report: null,
  error: null,
  recheck: null,
  noVoiceEndsAtMs: null,
  endedBy: null,
};

export type SessionEvent =
  | { type: "START_TAPPED"; permission: MicPermission; sessionId: string; nowMs: number }
  | { type: "PRIME_CONTINUE" }
  | { type: "PRIME_CANCEL" }
  | { type: "MIC_GRANTED"; sessionId: string; nowMs: number }
  | { type: "MIC_DENIED" }
  | { type: "SEGMENT"; segment: Segment }
  | { type: "INTERIM"; text: string }
  | { type: "TICK"; nowMs: number }
  | { type: "INTERRUPTED"; atMs: number; reason: InterruptionReason }
  | { type: "RESUMED"; atMs: number }
  /** Nothing heard at the start: pause and ask whether they are speaking. */
  | { type: "NO_VOICE"; atMs: number; kind: NoVoiceKind }
  | { type: "NO_VOICE_CHECK"; open: boolean; nowMs: number }
  | { type: "NO_VOICE_END"; nowMs: number }
  | { type: "RESTART"; sessionId: string; nowMs: number }
  | { type: "DISMISS_ENDED" }
  | { type: "NOTICE"; notice: ListenNotice | null }
  | { type: "GAP"; gap: Gap }
  | { type: "BACK_PRESSED" }
  | { type: "CONFIRM_DISMISSED" }
  | { type: "STOP_TAPPED"; nowMs: number }
  | { type: "SPEECH_FLUSHED" }
  | { type: "REPORT_EVENT"; event: ReportEvent }
  | { type: "ANALYSIS_FAILED"; error: ApiError }
  | { type: "RETRY" }
  | { type: "REANALYSE" }
  | { type: "ONLINE" }
  | { type: "CLOSE" }
  | {
      type: "RECOVER_ORPHAN";
      sessionId: string;
      startedAtMs: number;
      durationMs: number;
      segments: Segment[];
      gaps: Gap[];
    }
  | { type: "OPEN_REPORT"; report: Report };

export type SessionEffect =
  | { type: "requestMic" }
  | { type: "startCapture" }
  | { type: "stopCapture" }
  | { type: "acquireWakeLock" }
  | { type: "releaseWakeLock" }
  | { type: "startSpeech" }
  | { type: "stopSpeech" }
  | { type: "persistSession" }
  | { type: "persistSegment"; segment: Segment }
  | { type: "persistSessionEnded" }
  | { type: "persistReport"; report: Report }
  | { type: "persistAnalysisPending" }
  /** A session that ends without a report: stop listening to it and delete what was saved of it. */
  | { type: "discardSession"; sessionId: string }
  /** Checking a report again failed: its saved session goes back to the report it already had. */
  | { type: "keepEarlierReport" }
  | { type: "requestAnalysis" }
  | { type: "acknowledgeDoubt" }
  /** Ping, buzz and let go of the microphone, then say so: listening paused because nothing was heard. */
  | { type: "noVoicePause"; kind: NoVoiceKind }
  | { type: "announce"; message: string }
  | { type: "focusReportHeading" };

export interface ReducerResult {
  state: SessionState;
  effects: SessionEffect[];
}

export type SessionReducer = (state: SessionState, event: SessionEvent) => ReducerResult;
