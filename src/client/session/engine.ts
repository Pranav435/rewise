/**
 * Session engine: implements SessionController (src/shared/controller.ts).
 * State lives in the pure `sessionReducer`; this module executes its effects, owns the 1 s tick,
 * speech provider selection, persistence, analysis streaming, the pending-analysis queue, orphan
 * recovery and material attachment. Everything impure is injected (`EngineDeps`) so the whole
 * thing runs in node with fakes.
 */
import type { AnalyseRequest, ConfigResponse, ResourceRequest } from "@shared/api";
import { DOUBT_VIBRATE_MS } from "@shared/config";
import { DEFAULT_LEVEL } from "@shared/level";
import type { MaterialAttachState, SessionController } from "@shared/controller";
import type { MaterialDigest } from "@shared/material";
import type { Gap, Report } from "@shared/report";
import type { Segment } from "@shared/segment";
import {
  INITIAL_SESSION_STATE,
  type InterruptionReason,
  type MicPermission,
  type SessionEffect,
  type SessionEvent,
  type SessionState,
} from "@shared/session";
import { DEFAULT_SETTINGS, type SessionRecord, type Settings, type StudyRepository } from "@shared/storage";
import type { SpeechProvider } from "@shared/speech";
import type { ApiClient } from "../api";
import { toApiError } from "../api/errors";
import type { Capture, CaptureOptions } from "../capture/capture";
import type { WakeLockController } from "../capture/wake-lock";
import { sessionReducer } from "./reducer";

export interface EngineDeps {
  repo: StudyRepository;
  api: ApiClient;
  createCapture(options: CaptureOptions): Capture;
  createSpeech(kind: "deepgram" | "fake"): SpeechProvider;
  clock: { now(): number; every(fn: () => void, ms: number): () => void };
  /** Writes into #rewise-announcer. The only live-region write in the app. */
  announce(message: string): void;
  focusReportHeading(): void;
  vibrate(ms: number): void;
  online: { isOnline(): boolean; subscribe(listener: () => void): () => void };
  wakeLock: WakeLockController;
  /** Current microphone permission without prompting; "unknown" when unsupported. */
  queryMicPermission(): Promise<MicPermission>;
  /** Triggers the browser prompt (getUserMedia, tracks stopped at once). Rejects when refused. */
  requestMic(): Promise<void>;
  randomId(): string;
  loadSampleReport(): Promise<Report>;
  loadSampleExamAnswer(): Promise<string>;
  /** Last successful /api/config, kept across launches so an offline Start knows the speech mode. */
  configCache: { load(): ConfigResponse | null; save(config: ConfigResponse): void };
  sleep(ms: number): Promise<void>;
  log(message: string, error?: unknown): void;
}

export type EngineController = SessionController & {
  /** Resolves when startup work (settings, config, orphan scan, pending queue) has finished. */
  ready: Promise<void>;
  dispose(): void;
};

const SAMPLE_CHUNK_CHARS = 24;
const SAMPLE_CHUNK_DELAY_MS = 30;
const MIN_GAP_MS = 1000;
const MAX_PENDING_FRAMES = 300;

export function createSessionController(deps: EngineDeps): EngineController {
  let state: SessionState = INITIAL_SESSION_STATE;
  const listeners = new Set<() => void>();
  const orphanListeners = new Set<() => void>();
  const materialListeners = new Set<() => void>();

  let config: ConfigResponse | null = null;
  let settings: Settings = DEFAULT_SETTINGS;
  let permission: MicPermission = "unknown";
  let orphan: SessionRecord | null = null;
  let material: MaterialAttachState = { status: "none" };
  const uploadSessionId = deps.randomId();

  let capture: Capture | null = null;
  let speech: SpeechProvider | null = null;
  let speechStart: Promise<void> = Promise.resolve();
  let pendingFrames: Array<{ frame: Int16Array; atMs: number }> = [];
  let stopTick: (() => void) | null = null;
  let analysisAbort: AbortController | null = null;
  let writeChain: Promise<unknown> = Promise.resolve();
  let lateGaps: Gap[] = [];
  let interruption: { reason: InterruptionReason; frames: number } | null = null;
  let sample: Report | null = null;
  let loggedSpeechFailure = false;
  const backgroundInFlight = new Set<string>();
  const unsubscribers: Array<() => void> = [];

  const notify = (set: Set<() => void>) => {
    for (const l of [...set]) l();
  };

  /** All repo writes go through one chain: ordered, and awaitable before analysis. */
  const write = (fn: () => Promise<unknown>): void => {
    writeChain = writeChain.then(fn).catch((e: unknown) => deps.log("storage write failed", e));
  };

  const isCapturing = (s: SessionState) => s.status === "listening" || s.status === "interrupted";

  // ------------------------------------------------------------------ dispatch

  function dispatch(event: SessionEvent): void {
    const prev = state;
    const result = sessionReducer(state, event);
    state = result.state;
    if (event.type === "CLOSE" && prev.status !== state.status) {
      analysisAbort?.abort();
      if (material.status !== "none") setMaterial({ status: "none" });
      lateGaps = [];
    }
    if (state !== prev) {
      syncTicker();
      notify(listeners);
    }
    for (const effect of result.effects) run(effect);
  }

  function syncTicker(): void {
    if (isCapturing(state) && !stopTick) {
      stopTick = deps.clock.every(() => dispatch({ type: "TICK", nowMs: deps.clock.now() }), 1000);
    } else if (!isCapturing(state) && stopTick) {
      stopTick();
      stopTick = null;
    }
  }

  // ------------------------------------------------------------------ effects

  function run(effect: SessionEffect): void {
    switch (effect.type) {
      case "requestMic":
        deps
          .requestMic()
          .then(() => {
            if (state.status !== "priming") return;
            permission = "granted";
            dispatch({ type: "MIC_GRANTED", sessionId: deps.randomId(), nowMs: deps.clock.now() });
          })
          .catch(() => {
            permission = "denied";
            dispatch({ type: "MIC_DENIED" });
          });
        return;
      case "startCapture":
        lateGaps = [];
        interruption = null;
        startCapture(0);
        return;
      case "stopCapture": {
        const c = capture;
        capture = null;
        void c?.stop().catch(() => undefined);
        return;
      }
      case "acquireWakeLock":
        void deps.wakeLock.acquire().catch(() => undefined);
        return;
      case "releaseWakeLock":
        void deps.wakeLock.release().catch(() => undefined);
        return;
      case "startSpeech":
        speechStart = startSpeech();
        return;
      case "stopSpeech":
        void stopSpeech();
        return;
      case "persistSession": {
        const record: SessionRecord = {
          id: state.sessionId as string,
          startedAt: state.startedAtMs ?? deps.clock.now(),
          endedAt: null,
          durationMs: 0,
          level: settings.level ?? DEFAULT_LEVEL,
          status: "recording",
          gaps: [],
          material: material.status === "ready" ? material.digest : null,
          doubtCount: 0,
          title: null,
        };
        write(() => deps.repo.createSession(record));
        return;
      }
      case "persistSegment":
        persistSegment(effect.segment);
        return;
      case "persistSessionEnded": {
        const id = state.sessionId;
        if (!id) return;
        const patch = {
          endedAt: deps.clock.now(),
          durationMs: state.elapsedMs,
          status: "pending-analysis" as const,
          gaps: allGaps(),
          doubtCount: state.doubtCount,
          ...(material.status === "ready" ? { material: material.digest } : {}),
        };
        write(() => deps.repo.updateSession(id, patch));
        return;
      }
      case "persistReport":
        write(() => deps.repo.saveReport(effect.report));
        return;
      case "persistAnalysisPending": {
        const id = state.sessionId;
        if (id) write(() => deps.repo.updateSession(id, { status: "pending-analysis" }));
        return;
      }
      case "requestAnalysis":
        void requestAnalysis();
        return;
      case "acknowledgeDoubt":
        deps.vibrate(DOUBT_VIBRATE_MS);
        return;
      case "announce":
        deps.announce(effect.message);
        return;
      case "focusReportHeading":
        deps.focusReportHeading();
        return;
    }
  }

  const persistSegment = (segment: Segment): void => {
    const id = state.sessionId;
    if (id) write(() => deps.repo.appendSegment(id, segment));
  };

  const allGaps = (): Gap[] => [...state.gaps, ...lateGaps].sort((a, b) => a.fromMs - b.fromMs);

  // ------------------------------------------------------------------ capture

  function startCapture(clockOffsetMs: number): void {
    const mine: Capture = deps.createCapture({
      clockOffsetMs,
      onFrame: (frame, atMs) => {
        if (capture !== mine) return;
        if (interruption) interruption.frames++;
        if (speech) speech.pushAudio(frame, atMs);
        else if (pendingFrames.length < MAX_PENDING_FRAMES) pendingFrames.push({ frame, atMs });
      },
      onInterrupted: (reason) => {
        if (capture !== mine || state.status !== "listening") return;
        interruption = { reason, frames: 0 };
        dispatch({ type: "INTERRUPTED", atMs: deps.clock.now(), reason });
      },
      onRecovered: () => {
        if (capture === mine) completeRecovery();
      },
    });
    capture = mine;
    mine.start().then(
      () => {
        if (clockOffsetMs > 0 && capture === mine) completeRecovery();
      },
      (e: unknown) => {
        deps.log("capture failed", e);
        if (capture !== mine) return;
        if (state.status === "listening") {
          interruption = { reason: "track-ended", frames: 0 };
          dispatch({ type: "INTERRUPTED", atMs: deps.clock.now(), reason: "track-ended" });
        }
      },
    );
  }

  function completeRecovery(): void {
    if (state.status !== "interrupted" || state.startedAtMs === null || state.interruptedAtMs === null) return;
    const now = deps.clock.now();
    const fromMs = Math.max(0, state.interruptedAtMs - state.startedAtMs);
    const toMs = Math.max(0, now - state.startedAtMs);
    const lostMs = toMs - fromMs;
    // Hidden pages on some platforms keep capturing: only call it a gap if frames really stopped.
    const framesMs = (interruption?.frames ?? 0) * 100;
    const audioContinued = interruption?.reason === "page-hidden" && framesMs >= lostMs * 0.5;
    if (lostMs >= MIN_GAP_MS && !audioContinued) dispatch({ type: "GAP", gap: { fromMs, toMs } });
    interruption = null;
    dispatch({ type: "RESUMED", atMs: now });
  }

  // ------------------------------------------------------------------ speech

  async function fetchConfig(): Promise<ConfigResponse | null> {
    try {
      const c = await deps.api.getConfig();
      config = c;
      deps.configCache.save(c);
      return c;
    } catch {
      return null;
    }
  }

  async function startSpeech(): Promise<void> {
    const sessionId = state.sessionId as string;
    speech = null;
    pendingFrames = [];
    // Fake speech ONLY when the server explicitly said "mock" (now, or last known). With no
    // config at all we use Deepgram: it buffers, reports a gap and keeps retrying, so a session
    // never contains fixture text.
    const cfg = config ?? deps.configCache.load() ?? (await fetchConfig());
    if (cfg) config = cfg;
    const events = {
      onSegment: (segment: Segment) => {
        dispatch({ type: "SEGMENT", segment });
        // The reducer keeps finals while listening/stopping (and emits persistSegment). A final
        // arriving later (e.g. after the 5 s flush wait) is not in state: save it directly.
        // appendSegment is idempotent on id, so overlap never double-counts.
        if (!state.segments.some((x) => x.id === segment.id)) persistSegment(segment);
      },
      onInterim: (text: string) => dispatch({ type: "INTERIM", text }),
      onConnectionState: () => undefined,
      onGap: (gap: Gap) => {
        if (isCapturing(state)) dispatch({ type: "GAP", gap });
        else lateGaps.push(gap);
      },
      onError: (e: { code: string; message: string }) => deps.log(`speech ${e.code}: ${e.message}`),
    };
    const provider = deps.createSpeech(cfg?.speech === "mock" ? "fake" : "deepgram");
    try {
      await provider.start({ sessionId, events });
    } catch (e) {
      // Deepgram's start() retries by itself; reaching here is unexpected. Log once, keep the
      // session (frames are dropped, which the report will show as an insufficient session).
      if (!loggedSpeechFailure) {
        loggedSpeechFailure = true;
        deps.log("speech provider failed to start", e);
      }
      return;
    }
    speech = provider;
    for (const f of pendingFrames) provider.pushAudio(f.frame, f.atMs);
    pendingFrames = [];
  }

  async function stopSpeech(): Promise<void> {
    try {
      await speechStart.catch(() => undefined);
      await speech?.stop();
    } catch (e) {
      deps.log("speech stop failed", e);
    } finally {
      speech = null;
      dispatch({ type: "SPEECH_FLUSHED" });
    }
  }

  // ------------------------------------------------------------------ analysis

  async function buildRequest(sessionId: string, fallback: { durationMs: number; gaps: Gap[] }): Promise<AnalyseRequest> {
    const [segments, record] = await Promise.all([deps.repo.getSegments(sessionId), deps.repo.getSession(sessionId)]);
    return {
      sessionId,
      level: record?.level ?? settings.level ?? DEFAULT_LEVEL,
      durationMs: Math.round(fallback.durationMs || record?.durationMs || 0),
      segments,
      gaps: fallback.gaps,
      material: material.status === "ready" ? material.digest : (record?.material ?? null),
    };
  }

  async function requestAnalysis(): Promise<void> {
    const sessionId = state.sessionId;
    if (!sessionId) return;
    analysisAbort?.abort();
    const abort = new AbortController();
    analysisAbort = abort;
    try {
      await writeChain;
      if (!deps.online.isOnline()) {
        throw { error: "upstream_unavailable", message: "You seem to be offline. Your session is saved and will be analysed when you are back online.", retryable: true };
      }
      const request = await buildRequest(sessionId, { durationMs: state.elapsedMs, gaps: allGaps() });
      for await (const event of deps.api.analyse(request, abort.signal)) {
        if (abort.signal.aborted || state.sessionId !== sessionId) return;
        dispatch({ type: "REPORT_EVENT", event });
      }
    } catch (e) {
      if (abort.signal.aborted || state.sessionId !== sessionId || state.status !== "analysing") return;
      dispatch({ type: "ANALYSIS_FAILED", error: toApiError(e) });
    }
  }

  /** Analyses a saved session that is not on screen and stores its report silently. */
  async function analyseInBackground(record: SessionRecord): Promise<void> {
    if (backgroundInFlight.has(record.id)) return;
    backgroundInFlight.add(record.id);
    try {
      const request = await buildRequest(record.id, { durationMs: record.durationMs, gaps: record.gaps });
      request.material = record.material;
      for await (const event of deps.api.analyse(request)) {
        if (event.type === "done") await deps.repo.saveReport(event.report);
      }
    } catch (e) {
      deps.log("background analysis failed", e);
    } finally {
      backgroundInFlight.delete(record.id);
    }
  }

  async function processPending(): Promise<void> {
    const pending = await deps.repo.listPendingAnalysis().catch(() => [] as SessionRecord[]);
    const onScreen = state.status === "analysing" || state.status === "failed" || state.status === "stopping" ? state.sessionId : null;
    for (const record of pending) {
      if (record.id === onScreen) continue;
      if (!deps.online.isOnline()) return;
      await analyseInBackground(record);
    }
  }

  function onBackOnline(): void {
    if (state.status === "failed") dispatch({ type: "ONLINE" });
    void fetchConfig();
    void processPending();
  }

  // ------------------------------------------------------------------ material

  function setMaterial(next: MaterialAttachState): void {
    material = next;
    notify(materialListeners);
  }

  // ------------------------------------------------------------------ startup

  async function init(): Promise<void> {
    const [s, p, c] = await Promise.all([
      deps.repo.getSettings().catch(() => DEFAULT_SETTINGS),
      deps.queryMicPermission().catch((): MicPermission => "unknown"),
      fetchConfig(),
    ]);
    settings = s;
    if (permission === "unknown") permission = p;
    config ??= c ?? deps.configCache.load();
    try {
      const orphans = await deps.repo.findOrphans();
      orphan = orphans[0] ?? null;
      if (orphan) notify(orphanListeners);
    } catch (e) {
      deps.log("orphan scan failed", e);
    }
    await processPending();
  }

  unsubscribers.push(deps.online.subscribe(onBackOnline));
  const ready = init();

  // ------------------------------------------------------------------ resources

  async function* streamResource(request: ResourceRequest, signal?: AbortSignal): AsyncGenerator<string> {
    if (sample && request.kind === "exam-answer" && state.report === sample) {
      const topic = request.topic;
      if (sample.topics.some((t) => t.id === topic.id && t.title === topic.title)) {
        const text = await deps.loadSampleExamAnswer();
        for (let i = 0; i < text.length; i += SAMPLE_CHUNK_CHARS) {
          if (signal?.aborted) return;
          yield text.slice(i, i + SAMPLE_CHUNK_CHARS);
          await deps.sleep(SAMPLE_CHUNK_DELAY_MS);
        }
        return;
      }
    }
    try {
      yield* deps.api.streamResource(request, signal);
    } catch (e) {
      if (signal?.aborted) return;
      throw new Error(toApiError(e).message);
    }
  }

  // ------------------------------------------------------------------ controller

  return {
    ready,
    dispose() {
      unsubscribers.forEach((u) => u());
      stopTick?.();
      stopTick = null;
    },

    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispatch,

    start() {
      performance.mark("rewise:start-tapped");
      // Must stay synchronous: with permission already granted the reducer's startCapture effect
      // runs getUserMedia inside this call stack (invariant 1).
      dispatch({
        type: "START_TAPPED",
        permission: permission === "unknown" ? "prompt" : permission,
        sessionId: deps.randomId(),
        nowMs: deps.clock.now(),
      });
    },
    stop() {
      dispatch({ type: "STOP_TAPPED", nowMs: deps.clock.now() });
    },
    resume() {
      if (state.status !== "interrupted" || state.startedAtMs === null) return;
      const old = capture;
      capture = null;
      void old?.stop().catch(() => undefined);
      startCapture(Math.max(1, deps.clock.now() - state.startedAtMs));
      void deps.wakeLock.acquire().catch(() => undefined);
    },
    retryAnalysis() {
      dispatch({ type: "RETRY" });
    },

    getInputLevel: () => capture?.getLevel() ?? 0,

    getMaterial: () => material,
    subscribeMaterial(listener) {
      materialListeners.add(listener);
      return () => materialListeners.delete(listener);
    },
    async attachMaterial(file) {
      setMaterial({ status: "uploading", fileName: file.name });
      try {
        const digest: MaterialDigest = await deps.api.uploadMaterial(
          file,
          state.sessionId ?? uploadSessionId,
          settings.level ?? DEFAULT_LEVEL,
        );
        setMaterial({ status: "ready", digest });
        const id = state.sessionId;
        if (id && (state.status === "report" || state.status === "failed")) {
          write(() => deps.repo.updateSession(id, { material: digest }).catch(() => undefined));
        }
        if (state.status === "report" && state.report !== sample) dispatch({ type: "REANALYSE" });
      } catch (e) {
        setMaterial({ status: "error", fileName: file.name, message: toApiError(e).message });
      }
    },
    clearMaterial() {
      setMaterial({ status: "none" });
    },

    getConfig: () => config,

    settings: {
      get: () => deps.repo.getSettings(),
      async save(patch) {
        await deps.repo.saveSettings(patch);
        settings = { ...settings, ...patch };
      },
    },
    history: {
      list: () => deps.repo.listSessions(),
      getReport: (id) => deps.repo.getReport(id),
      getLatestReport: () => deps.repo.getLatestReport(),
    },

    getOrphan: () => orphan,
    subscribeOrphan(listener) {
      orphanListeners.add(listener);
      return () => orphanListeners.delete(listener);
    },
    finishOrphan() {
      const record = orphan;
      if (!record || state.status !== "idle") return;
      orphan = null;
      notify(orphanListeners);
      void deps.repo.getSegments(record.id).then((segments) => {
        const last = segments[segments.length - 1];
        dispatch({
          type: "RECOVER_ORPHAN",
          sessionId: record.id,
          startedAtMs: record.startedAt,
          durationMs: Math.max(record.durationMs, last ? last.endMs + 1000 : 0),
          segments,
          gaps: record.gaps,
        });
      });
    },
    discardOrphan() {
      const record = orphan;
      if (!record) return;
      orphan = null;
      notify(orphanListeners);
      write(() => deps.repo.deleteSession(record.id));
    },

    openSampleReport() {
      void deps.loadSampleReport().then((report) => {
        sample = report;
        dispatch({ type: "OPEN_REPORT", report });
      });
    },

    streamResource,
  };
}
