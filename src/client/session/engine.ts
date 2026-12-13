/**
 * Session engine: implements SessionController (src/shared/controller.ts).
 * State lives in the pure `sessionReducer`; this module executes its effects, owns the 1 s tick,
 * speech provider selection, persistence, analysis streaming, the pending-analysis queue, orphan
 * recovery and material attachment. Everything impure is injected (`EngineDeps`) so the whole
 * thing runs in node with fakes.
 */
import type { AnalyseRequest, ConfigResponse, LiveTalkResponse, PracticeCheckRequest, PracticeCheckResponse, RecapSpeechRequest, ResourceRequest, TutorEvent, TutorRequest } from "@shared/api";
import { DOUBT_VIBRATE_MS, NO_VOICE_VIBRATE, REPORT_DEADLINE_MS, TALK_MAX_TURNS_SENT, TALK_TRANSCRIPT_WORDS, TALK_TURN_MAX_CHARS } from "@shared/config";
import { DEFAULT_LEVEL, LEVELS, type Level } from "@shared/level";
import { attachedMaterial, type MaterialAttachState, type RecapVoice, type SessionController, type TalkListener, type TalkListenOptions, type TalkTurnRequest } from "@shared/controller";
import { keepNewestTurns, type Conversation } from "@shared/talk";
import { MAX_MATERIALS, combineMaterials, materialForRequest, materialParts, type MaterialDigest } from "@shared/material";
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
import {
  DEFAULT_SETTINGS,
  type LibraryRepository,
  type MemoryRepository,
  type SessionRecord,
  type Settings,
  type StudyRepository,
  type StudyToolsRepository,
  type TalkRepository,
} from "@shared/storage";
import type { SessionTools } from "@shared/study-tools";
import { createStudyTools } from "./study-tools";
import { EMPTY_LIBRARY, type SessionLibrary } from "@shared/library";
import { MIN_PROFILE_WORDS, type LanguageProfile } from "@shared/language";
import { joinTranscript } from "@shared/segment";
import { languageProfile, languageProfileOfText, sumProfiles } from "../../core/language";
import { overlapCheck } from "../../core/practice";
import { CONNECTION_GRACE_MS, ListenHealth, frameRms } from "../../core/listen-health";
import type { SpeechConnectionState, SpeechProvider } from "@shared/speech";
import type { ApiClient } from "../api";
import { toApiError } from "../api/errors";
import { normaliseLinkInput } from "../api/link";
import type { Capture, CaptureOptions, PreparedAudio } from "../capture/capture";
import type { WakeLockController } from "../capture/wake-lock";
import { analysingNow, NO_VOICE_ANNOUNCEMENT, sessionReducer } from "./reducer";
import { SAMPLE_RECAP_SPEECH_FILE, sampleResourceFile } from "./sample-resources";
import { splitParagraphs } from "../audio/recap-player";
import { createMemoryEngine } from "./memory";
import { createLibraryEngine } from "./library";
import { DEVICE_OWNER } from "@shared/memory";
import { sessionListenLanguages, type BoardId, type SpeakingLanguage, type SyncedReport, type SyncedReportMeta } from "@shared/account";

export interface EngineDeps {
  repo: StudyRepository;
  /** Notes about the student (memory). The browser passes the same IndexedDB repository as `repo`. */
  memories: MemoryRepository;
  /**
   * How the student organises their sessions (the library). The browser passes the IndexedDB repository (wrapped to
   * sync when signed in). Absent: kept in memory for this run only.
   */
  library?: LibraryRepository;
  api: ApiClient;
  createCapture(options: CaptureOptions): Capture;
  /**
   * `languages`: what the recogniser listens for, or a promise of it (read before the speech token is asked for).
   * `silent`: a fake that hears nothing (Talk it through in mock mode: the student types instead).
   */
  createSpeech(
    kind: "deepgram" | "fake",
    options?: { languages: readonly SpeakingLanguage[] | Promise<readonly SpeakingLanguage[]>; silent?: boolean },
  ): SpeechProvider;
  /** Talk it through's conversations (the IndexedDB repository). Absent: kept in memory for this run only. */
  talk?: TalkRepository;
  /** The study tools made for each session (the IndexedDB repository). Absent: kept in memory for this run only. */
  tools?: StudyToolsRepository;
  clock: {
    now(): number;
    every(fn: () => void, ms: number): () => void;
    /** One-shot timer; returns a canceller. */
    after(fn: () => void, ms: number): () => void;
  };
  /** Writes into #rewise-announcer. The only live-region write in the app. */
  announce(message: string): void;
  focusReportHeading(): void;
  vibrate(pattern: number | readonly number[]): void;
  online: { isOnline(): boolean; subscribe(listener: () => void): () => void };
  wakeLock: WakeLockController;
  /** Current microphone permission without prompting; "unknown" when unsupported. */
  queryMicPermission(): Promise<MicPermission>;
  /**
   * Calls back whenever the browser's microphone permission changes (allowed in the sound check or the browser's
   * settings, or taken away); returns an unsubscribe. Optional: not every browser reports changes.
   */
  watchMicPermission?(listener: (permission: MicPermission) => void): () => void;
  /** Triggers the browser prompt (getUserMedia). Resolves with the granted stream (kept for capture) or null. Rejects when refused. */
  requestMic(): Promise<MediaStream | null>;
  /** Called inside the PRIME_CONTINUE tap: creates the AudioContext and starts loading the worklet (iOS gesture rule). */
  prepareAudio(): PreparedAudio | null;
  randomId(): string;
  loadSampleReport(): Promise<Report>;
  /** Canned text for a bundled-sample resource (file name from sample-resources.ts); null when missing. */
  loadSampleResource(file: string): Promise<string | null>;
  /** Last successful /api/config, kept across launches so an offline Start knows the speech mode. */
  configCache: { load(): ConfigResponse | null; save(config: ConfigResponse): void };
  sleep(ms: number): Promise<void>;
  log(message: string, error?: unknown): void;
  /**
   * Who is using the app (src/client/account). `owner` stamps new sessions and picks whose history and memory show;
   * `keepHistory` is false without an account: no history, no memory, and reports from earlier visits are removed
   * at launch. Default: the device, keeping history (as before accounts existed).
   */
  account?: { owner: string; keepHistory: boolean };
  /**
   * Marks this visit as started and says whether it is a new one: false for a reload of the same tab (pull to
   * refresh, an update, a discarded tab coming back), whose guest report must not vanish. Absent: every start is new.
   */
  startVisit?(): boolean;
  /** A signed-in account's saved reports (src/client/account/api.ts). Absent without an account. */
  remote?: RemoteHistory;
}

/** What a signed-in account keeps of the history (src/server/accounts). Transcripts never leave the phone. */
export interface RemoteHistory {
  list(): Promise<SyncedReportMeta[]>;
  get(sessionId: string): Promise<SyncedReport>;
  put(report: SyncedReport): Promise<void>;
  delete(sessionId: string): Promise<void>;
  /** The study tools the account keeps for a session (null: none). Absent: tools stay on this phone. */
  getTools?(sessionId: string): Promise<SessionTools | null>;
  /** Sends a session's study tools; the account keeps the newer copy of each. */
  putTools?(tools: SessionTools): Promise<void>;
}

/** Reports deleted while the account could not be reached: deleted there at the next launch, never pulled back. */
const SYNC_DELETED_KEY = "rewise:sync-deleted";
function readTombstones(): string[] {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(SYNC_DELETED_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function writeTombstones(ids: string[]): void {
  try {
    if (ids.length) globalThis.localStorage?.setItem(SYNC_DELETED_KEY, JSON.stringify(ids.slice(-500)));
    else globalThis.localStorage?.removeItem(SYNC_DELETED_KEY);
  } catch {
    /* storage unavailable */
  }
}

export type EngineController = SessionController & {
  /** Resolves when startup work (settings, config, orphan scan, pending queue) has finished. */
  ready: Promise<void>;
  dispose(): void;
};

/**
 * With a live model, learning from a new report waits this long, or until its Talk it through sheet closes: the
 * learning call (up to 34 s on the Mac Studio) would otherwise start just as the student taps Talk it through, and
 * queue in front of the opening reply (F3). The report's "What Rewise learned" card shows once it has run. A learning
 * that never runs (the app closed first) is retried at the next launch (retryPending). Demo mode has no model to
 * share: it learns at once.
 */
export const LEARN_AFTER_REPORT_MS = 90_000;
const SAMPLE_CHUNK_CHARS = 30;
/** The resource route's transcript cap (src/server/app.ts MAX_RESOURCE_WORDS). */
const MAX_RESOURCE_WORDS = 6000;
const SAMPLE_CHUNK_DELAY_MS = 25;
const MIN_GAP_MS = 1000;
const MAX_PENDING_FRAMES = 300;
const CONFIG_TIMEOUT_MS = 3000;
/**
 * The server ends every report by its deadline (REPORT_DEADLINE_MS), with what is done: a report stream quiet for
 * longer than that, and some slack, has lost its connection. Never less than the deadline, or the phone would give up
 * on a report the server is about to finish.
 */
export const ANALYSIS_IDLE_MS = REPORT_DEADLINE_MS + 20_000;
const FRAME_MS = 100;
/** No audio frame this long after Start/Resume means capture never came up: treat it as an interruption. */
const CAPTURE_START_TIMEOUT_MS = 3000;
/**
 * Stop never waits longer than this on the speech provider. Deepgram's own stop window is 5 s to reconnect plus 5 s
 * to drain; past that the report goes ahead with what was heard, rather than "Stopping…" with no way out.
 */
export const SPEECH_STOP_LIMIT_MS = 15_000;

const mergeGaps = (gaps: readonly Gap[]): Gap[] => {
  const sorted = [...gaps].sort((a, b) => a.fromMs - b.fromMs || a.toMs - b.toMs);
  const out: Gap[] = [];
  for (const g of sorted) {
    const last = out[out.length - 1];
    if (last && g.fromMs <= last.toMs) out[out.length - 1] = { fromMs: last.fromMs, toMs: Math.max(last.toMs, g.toMs) };
    else out.push({ ...g });
  }
  return out;
};

/** Yields items; throws `IdleTimeout` if the source is silent for `ms`. */
class IdleTimeout extends Error {}
async function* withIdleTimeout<T>(
  source: AsyncIterable<T>,
  ms: number,
  after: (fn: () => void, ms: number) => () => void,
): AsyncGenerator<T> {
  const it = source[Symbol.asyncIterator]();
  try {
    for (;;) {
      let cancel = (): void => undefined;
      const timeout = new Promise<never>((_, reject) => {
        cancel = after(() => reject(new IdleTimeout("idle")), ms);
      });
      timeout.catch(() => undefined);
      let result: IteratorResult<T>;
      try {
        result = await Promise.race([it.next(), timeout]);
      } finally {
        cancel();
      }
      if (result.done) return;
      yield result.value;
    }
  } finally {
    void Promise.resolve(it.return?.()).catch(() => undefined);
  }
}

/** A library kept for this run only, when EngineDeps has no library repository. */
function runOnlyLibrary(): LibraryRepository {
  const kept = new Map<string, SessionLibrary>();
  return {
    getLibrary: async (owner) => kept.get(owner) ?? EMPTY_LIBRARY,
    saveLibrary: async (owner, value) => void kept.set(owner, value),
  };
}

const SETTINGS_MIRROR_KEY = "rewise:settings-mirror";
/** Conversations kept for this run only (tests, and any setup without the IndexedDB repository). */
function runOnlyTools(repo: StudyRepository): StudyToolsRepository {
  const kept = new Map<string, SessionTools>();
  return {
    getTools: async (id) => kept.get(id) ?? null,
    async saveTools(tools) {
      if (await repo.getSession(tools.sessionId).catch(() => null)) kept.set(tools.sessionId, tools);
    },
  };
}

function runOnlyTalk(repo: StudyRepository): TalkRepository {
  const kept = new Map<string, Conversation>();
  return {
    getConversation: async (id) => kept.get(id) ?? null,
    async saveConversation(conversation) {
      if (!(await repo.getSession(conversation.sessionId).catch(() => null))) return;
      const learnedUntil = Math.max(kept.get(conversation.sessionId)?.learnedUntil ?? 0, conversation.learnedUntil ?? 0);
      kept.set(conversation.sessionId, { ...conversation, ...(learnedUntil > 0 ? { learnedUntil } : {}) });
    },
    async markLearned(sessionId, until) {
      const c = kept.get(sessionId);
      if (c && until > (c.learnedUntil ?? 0)) kept.set(sessionId, { ...c, learnedUntil: until });
    },
  };
}

/** Student turns whose language mix decides how Rewise answers in a conversation (the newest). */
const TALK_LANGUAGE_TURNS = 8;
/** Frames (100 ms each) held while the speech recogniser connects at the start of a conversation. */
const TALK_EARLY_FRAMES = 300;

/** A plain sentence for a microphone that would not open. */
function micMessage(e: unknown): string {
  const name = (e as { name?: unknown } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Rewise can't use the microphone: it's blocked for this site. You can still type your questions.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found. You can still type your questions.";
  return "The microphone didn't start. You can still type your questions.";
}

function readSettingsMirror(): Partial<Settings> | null {
  try {
    const raw = globalThis.localStorage?.getItem(SETTINGS_MIRROR_KEY);
    const v = raw ? (JSON.parse(raw) as Partial<Settings>) : null;
    return v && typeof v === "object" && (LEVELS as readonly unknown[]).includes(v.level) ? { level: v.level as Level } : null;
  } catch {
    return null;
  }
}
function writeSettingsMirror(level: Level | null): void {
  try {
    if (level) globalThis.localStorage?.setItem(SETTINGS_MIRROR_KEY, JSON.stringify({ level }));
    else globalThis.localStorage?.removeItem(SETTINGS_MIRROR_KEY);
  } catch {
    /* storage unavailable */
  }
}
/** The stored settings, with the synchronous class mirror filling in a level IndexedDB has not flushed yet. */
function withMirror(stored: Settings): Settings {
  if (stored.level !== null) return stored;
  const mirrored = readSettingsMirror();
  return mirrored ? { ...stored, ...mirrored } : stored;
}

/** Notes being read (attach), and whose they are: the screen open when they were added (`gen`, `sid`). */
interface NotesRead {
  gen: number;
  sid: string | null;
  /** Taken over by a session started while they were read: its report waits for them. */
  joined: boolean;
  /** That session was closed before they were read: they are only saved with it. */
  detached: boolean;
  done: Promise<void>;
}

export function createSessionController(deps: EngineDeps): EngineController {
  let state: SessionState = INITIAL_SESSION_STATE;
  const listeners = new Set<() => void>();
  const orphanListeners = new Set<() => void>();
  const materialListeners = new Set<() => void>();

  let config: ConfigResponse | null = null;
  /** True once `config` came from the server this launch (not from the cache). */
  let configFresh = false;
  let cancelWatchdog: () => void = () => undefined;
  let cancelNoVoiceEnd: () => void = () => undefined;
  let lastResumedNow = 0;
  // The class from this phone's synchronous mirror, so a Start before init finishes (the Start shortcut on a slow
  // network) is never marked against the default class.
  let settings: Settings = withMirror(DEFAULT_SETTINGS);
  let permission: MicPermission = "unknown";
  let orphan: SessionRecord | null = null;
  let orphanQueue: SessionRecord[] = [];
  let material: MaterialAttachState = { status: "none" };
  const uploadSessionId = deps.randomId();

  let capture: Capture | null = null;
  let speech: SpeechProvider | null = null;
  let speechStart: Promise<void> = Promise.resolve();
  /** Bumped at every Stop: a provider whose start lands after its session stopped is closed at once. */
  let speechGeneration = 0;
  let pendingFrames: Array<{ frame: Int16Array; atMs: number }> = [];
  let pendingDropped: Gap | null = null;
  let prepared: PreparedAudio | null = null;
  let sessionLive = false;
  let firstFrameSeen = false;
  let writeFailureLogged = false;
  let stopTick: (() => void) | null = null;
  let analysisAbort: AbortController | null = null;
  let writeChain: Promise<unknown> = Promise.resolve();
  let lateGaps: Gap[] = [];
  let interruption: { reason: InterruptionReason; frames: number } | null = null;
  /** What is going wrong with listening (network, connection, a faint voice, nothing heard at the start). */
  let health: ListenHealth | null = null;
  const historyListeners = new Set<() => void>();
  /**
   * Bumped when the screen the material belongs to goes away (leave, a session started, a report opened); late uploads
   * are dropped, except notes a session took over at its Start (`reading`).
   */
  let materialGen = 0;
  /**
   * The notes being read for the open screen. A session started while they are read takes them over (`joined`): they
   * go on being read, join it, and its report waits for them (requestAnalysis).
   */
  let reading: NotesRead | null = null;
  /** A closed session's notes still being read; its background report waits for them (analyseInBackground). */
  const sessionReads = new Map<string, Promise<void>>();
  const deleted = new Set<string>();
  let loggedSpeechFailure = false;
  const backgroundInFlight = new Map<string, { abort: AbortController; done: Promise<void> }>();
  const unsubscribers: Array<() => void> = [];
  const talkRepo: TalkRepository = deps.talk ?? runOnlyTalk(deps.repo);
  const memory = createMemoryEngine({
    repo: deps.repo,
    memories: deps.memories,
    learn: (request) => deps.api.learnMemory(request),
    now: () => deps.clock.now(),
    isOnline: () => deps.online.isOnline(),
    randomId: () => deps.randomId(),
    log: (message, error) => deps.log(message, error),
    settled: () => writeChain,
    isDeleted: (id) => deleted.has(id),
    owner: deps.account?.owner ?? DEVICE_OWNER,
    keepNothing: deps.account?.keepHistory === false,
    talk: talkRepo,
  });
  const owner = deps.account?.owner ?? DEVICE_OWNER;
  const keepHistory = deps.account?.keepHistory !== false;
  const library = createLibraryEngine({
    repo: deps.library ?? runOnlyLibrary(),
    owner,
    keepNothing: !keepHistory,
    now: () => deps.clock.now(),
    randomId: () => deps.randomId(),
    log: (message, error) => deps.log(message, error),
  });
  const ownedBy = (r: SessionRecord): boolean => (r.owner ?? DEVICE_OWNER) === owner;
  /** The student's board as a request field, when they chose one. */
  const curriculum = (): { curriculum?: { board: BoardId } } => (settings.board ? { curriculum: { board: settings.board } } : {});

  const notify = (set: Set<() => void>) => {
    for (const l of [...set]) l();
  };

  /** All repo writes go through one chain: ordered, and awaitable before analysis. */
  const write = (fn: () => Promise<unknown>, changesHistory = false): void => {
    writeChain = writeChain
      .then(fn)
      .catch((e: unknown) => {
        if (writeFailureLogged) return;
        writeFailureLogged = true;
        deps.log("storage write failed", e);
      })
      .then(() => {
        if (changesHistory) notify(historyListeners);
      });
  };

  /** Notes announcements live here (not in components) so they survive the screen unmounting. Never mid-session. */
  const announceNotes = (message: string): void => {
    const s = state.status;
    if (s === "idle" || s === "report" || s === "failed") deps.announce(message);
  };

  const isCapturing = (s: SessionState) => s.status === "listening" || s.status === "interrupted";

  // ------------------------------------------------------------------ dispatch

  function dispatch(event: SessionEvent): void {
    if (event.type === "INTERIM" && event.text === state.interim) return;
    if (event.type === "PRIME_CONTINUE" && state.status === "priming" && !prepared) {
      // Inside the tap: create the AudioContext now (iOS), before the permission prompt.
      prepared = deps.prepareAudio();
    }
    if (event.type === "PRIME_CANCEL") discardPrepared();
    const prev = state;
    const result = sessionReducer(state, event);
    state = result.state;
    if (event.type === "REANALYSE" && prev.recheck !== "checking" && analysingNow(state) && state.sessionId) {
      // Saved as pending first, so a CLOSE during the re-check (or the app closing) leaves it to processPending. The
      // library shows a pending session that has a report as updating, and still opens that report meanwhile.
      const id = state.sessionId;
      write(() => deps.repo.updateSession(id, { status: "pending-analysis" }), true);
    }
    // A new session is listening (from Start, or Start again after the microphone check).
    if (state.status === "listening" && prev.sessionId !== state.sessionId) {
      // Notes still being read go on being read and join this session (a long PDF takes a minute or two on the
      // model; the student should not have to wait for it to start). The report waits for them.
      materialGen++;
      if (reading && material.status === "uploading") {
        reading.gen = materialGen;
        reading.sid = state.sessionId;
        reading.joined = true;
      }
    }
    if (prev.sessionId && state.status === "idle" && event.type !== "CLOSE" && reading?.joined && reading.sid === prev.sessionId) {
      // The session was not kept (it ended unheard, with too little for a report): notes it took over at Start go back
      // to home, attached for the next one, as they were before it.
      reading.gen = materialGen;
      reading.sid = null;
      reading.joined = false;
    }
    if (event.type === "OPEN_REPORT" || (prev.status === "idle" && state.status === "report")) {
      // A different report is now on screen: an upload that began elsewhere must not attach to it, and its own
      // notes (the ones it was checked against) are the ones shown and added to.
      materialGen++;
      void showSessionMaterial(state.sessionId);
    }
    if (event.type === "CLOSE" && prev.status !== state.status) {
      const notes = reading;
      if (notes?.joined && notes.sid && notes.sid === prev.sessionId) {
        // Leaving while the report waits for the notes the session took over: they read on and are saved with it, and
        // its background report waits for them. (Notes added on a report are dropped: it was not checked against them.)
        const sid = notes.sid;
        notes.detached = true;
        reading = null;
        sessionReads.set(sid, notes.done);
        void notes.done
          .catch(() => undefined)
          .finally(() => {
            if (sessionReads.get(sid) === notes.done) sessionReads.delete(sid);
          });
      }
      materialGen++;
      analysisAbort?.abort();
      if (material.status !== "none") setMaterial({ status: "none" });
      lateGaps = [];
      sessionLive = false;
      void processPending();
    }
    if (state.noVoiceEndsAtMs !== prev.noVoiceEndsAtMs) armNoVoiceEnd();
    if (state !== prev) {
      syncTicker();
      notify(listeners);
    }
    for (const effect of result.effects) run(effect);
  }

  /** Paused to ask whether the student is speaking: the session ends by itself at noVoiceEndsAtMs unless answered. */
  function armNoVoiceEnd(): void {
    cancelNoVoiceEnd();
    cancelNoVoiceEnd = () => undefined;
    const endsAt = state.noVoiceEndsAtMs;
    if (endsAt === null) return;
    cancelNoVoiceEnd = deps.clock.after(
      () => {
        if (state.noVoiceEndsAtMs === endsAt) {
          deps.log("no answer while paused for no voice: ending the session");
          dispatch({ type: "NO_VOICE_END", nowMs: deps.clock.now() });
        }
      },
      Math.max(0, endsAt - deps.clock.now()),
    );
  }

  /** Once a second while capturing: shows what is going wrong, and pauses to ask when nothing is heard at the start. */
  function checkHealth(): void {
    if (!health || !isCapturing(state)) return;
    const now = deps.clock.now();
    const listening = state.status === "listening" && capture !== null;
    const { notice, noVoice } = health.check(now, deps.online.isOnline(), listening);
    if (noVoice && state.status === "listening") {
      deps.log(`no voice for 15 s ${state.segments.length ? "part-way through" : "at the start"} (${noVoice})`);
      dispatch({ type: "NO_VOICE", atMs: now, kind: noVoice });
      return;
    }
    if (notice !== state.notice) dispatch({ type: "NOTICE", notice });
  }

  function discardPrepared(): void {
    prepared?.dispose();
    prepared = null;
  }

  function syncTicker(): void {
    if (isCapturing(state) && !stopTick) {
      stopTick = deps.clock.every(() => {
        checkHealth();
        dispatch({ type: "TICK", nowMs: deps.clock.now() });
      }, 1000);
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
          .then((stream) => {
            if (state.status !== "priming") {
              stream?.getTracks().forEach((t) => t.stop());
              return;
            }
            if (prepared) prepared.stream = stream;
            else if (stream) stream.getTracks().forEach((t) => t.stop());
            permission = "granted";
            dispatch({ type: "MIC_GRANTED", sessionId: deps.randomId(), nowMs: deps.clock.now() });
          })
          .catch(() => {
            discardPrepared();
            permission = "denied";
            dispatch({ type: "MIC_DENIED" });
          });
        return;
      case "startCapture":
        lateGaps = [];
        interruption = null;
        health = new ListenHealth(deps.clock.now(), !(configFresh && config?.speech === "mock"));
        sessionLive = true;
        firstFrameSeen = false;
        pendingDropped = null;
        startCapture(0, prepared);
        prepared = null;
        return;
      case "stopCapture": {
        health = null;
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
          material: attachedMaterial(material),
          doubtCount: 0,
          title: null,
          owner: memory.owner(),
        };
        write(() => deps.repo.createSession(record));
        return;
      }
      case "persistSegment":
        persistSegment(effect.segment, state.sessionId);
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
          ...(attachedMaterial(material) ? { material: attachedMaterial(material) } : {}),
          language: languageProfile(state.segments),
          learning: memory.learningAtStop(),
        };
        write(() => deps.repo.updateSession(id, patch), true);
        return;
      }
      case "persistReport":
        write(() => deps.repo.saveReport(effect.report), true);
        learnLater(effect.report.sessionId);
        void writeChain.then(() => pushReport(effect.report.sessionId));
        return;
      case "persistAnalysisPending": {
        const id = state.sessionId;
        if (id) write(() => deps.repo.updateSession(id, { status: "pending-analysis" }), true);
        return;
      }
      case "keepEarlierReport": {
        // Its saved report is the one still on screen: the session is analysed again, not left waiting to update.
        const id = state.sessionId;
        if (id) write(() => deps.repo.updateSession(id, { status: "analysed" }), true);
        return;
      }
      case "requestAnalysis":
        void requestAnalysis();
        return;
      case "acknowledgeDoubt":
        deps.vibrate(DOUBT_VIBRATE_MS);
        return;
      case "noVoicePause": {
        // Nothing more goes to the recogniser from here. A ping through the microphone's own audio (which iOS lets play
        // because the Start tap unlocked it), then the microphone is let go, and only then is it said aloud, so a screen
        // reader's voice is never recorded. Yes, keep listening starts a fresh capture (resume()).
        deps.vibrate(NO_VOICE_VIBRATE);
        cancelWatchdog();
        const c = capture;
        capture = null;
        interruption = null;
        const sessionId = state.sessionId;
        const ping = c?.ping?.() ?? Promise.resolve();
        void ping
          .catch(() => undefined)
          .then(() => c?.stop().catch(() => undefined))
          .then(() => {
            // Still paused for this: a quick "Yes, keep listening" has opened the microphone again by now.
            if (state.sessionId === sessionId && state.status === "interrupted" && state.noVoice === effect.kind && capture === null) {
              deps.announce(NO_VOICE_ANNOUNCEMENT[effect.kind]);
            }
          });
        return;
      }
      case "discardSession": {
        // A session that ends without a report is not kept: its recogniser is closed without waiting for its last
        // words, and what was saved of it is deleted.
        const id = effect.sessionId;
        deleted.add(id);
        cancelWatchdog();
        const c = capture;
        capture = null;
        interruption = null;
        void c?.stop().catch(() => undefined);
        const s = speech;
        speech = null;
        speechGeneration++; // a recogniser still starting is closed as soon as it opens
        pendingFrames = [];
        pendingDropped = null;
        lateGaps = [];
        sessionLive = false;
        void s?.stop().catch(() => undefined);
        write(() => deps.repo.deleteSession(id), true);
        return;
      }
      case "announce":
        deps.announce(effect.message);
        return;
      case "focusReportHeading":
        deps.focusReportHeading();
        return;
    }
  }

  const persistSegment = (segment: Segment, id: string | null): void => {
    // A discarded session's recogniser may still hand over its last words: they are not kept.
    if (id && !deleted.has(id)) write(() => deps.repo.appendSegment(id, segment));
  };

  /** Recorded gaps plus unheard time that never got a gap event (stopped while interrupted, or no frame ever arrived). */
  const allGaps = (): Gap[] => {
    const extra: Gap[] = [...lateGaps];
    const stopped = state.status === "stopping" || state.status === "analysing";
    if (stopped && state.startedAtMs !== null) {
      if (state.interruptedAtMs !== null) {
        extra.push({ fromMs: Math.max(0, state.interruptedAtMs - state.startedAtMs), toMs: Math.max(0, state.elapsedMs) });
      } else if (sessionLive && !firstFrameSeen && state.elapsedMs >= MIN_GAP_MS) {
        extra.push({ fromMs: 0, toMs: state.elapsedMs });
      }
    }
    return mergeGaps([...state.gaps, ...extra.filter((g) => g.toMs > g.fromMs)]);
  };

  // ------------------------------------------------------------------ capture

  function startCapture(clockOffsetMs: number, preparedAudio: PreparedAudio | null = null): void {
    let gotFrame = false;
    const startedNow = deps.clock.now();
    let stalledAtStart = false;
    let cancelStartWatchdog: () => void = () => undefined;
    cancelWatchdog();
    const armWatchdog = (): void => {
      cancelStartWatchdog();
      // Demo mode (the server's own answer, never the cache) does not need audio frames; the mode is
      // re-checked when the timer fires because the config may still be loading at Start.
      cancelStartWatchdog = deps.clock.after(() => {
        if (capture !== mine || gotFrame) return;
        if (configFresh && config?.speech === "mock") return;
        deps.log("capture produced no audio within 3 s of starting");
        stalledAtStart = true;
        if (state.status === "listening") {
          interruption = { reason: "track-ended", frames: 0 };
          // From when capture started: nothing was heard since then.
          dispatch({ type: "INTERRUPTED", atMs: startedNow, reason: "track-ended" });
        }
      }, CAPTURE_START_TIMEOUT_MS);
      cancelWatchdog = cancelStartWatchdog;
    };
    const mine: Capture = deps.createCapture({
      clockOffsetMs,
      prepared: preparedAudio,
      onFrame: (frame, frameAtMs, rms) => {
        if (capture !== mine) return;
        let atMs = frameAtMs;
        if (!gotFrame) {
          gotFrame = true;
          cancelStartWatchdog();
        }
        firstFrameSeen = true;
        health?.frame(rms ?? frameRms(frame), deps.clock.now());
        if (stalledAtStart) {
          // Audio finally arrived after the start watchdog fired: recover in place (records the gap).
          // This frame is stamped at the end of the gap and the capture clock moves one frame past it,
          // so frames stay in order and outside every gap.
          stalledAtStart = false;
          if (state.status === "interrupted") {
            const at = completeRecovery(undefined, true);
            if (at !== null) atMs = at;
          }
        }
        if (interruption) interruption.frames++;
        if (speech) speech.pushAudio(frame, atMs);
        else {
          pendingFrames.push({ frame, atMs });
          while (pendingFrames.length > MAX_PENDING_FRAMES) {
            // Keep the newest 30 s; the dropped stretch is reported as a gap when speech is ready.
            const old = pendingFrames.shift() as { frame: Int16Array; atMs: number };
            const to = Math.round(old.atMs + FRAME_MS);
            pendingDropped = pendingDropped
              ? { fromMs: pendingDropped.fromMs, toMs: to }
              : { fromMs: Math.round(old.atMs), toMs: to };
          }
        }
      },
      onMediaReady: () => {
        // A permission re-prompt can take a while: the 3 s are counted from when the stream arrives.
        if (capture === mine && !gotFrame) armWatchdog();
      },
      onInterrupted: (reason, backdateMs = 0) => {
        if (capture !== mine || state.status !== "listening") return;
        interruption = { reason, frames: 0 };
        // Back-dated (digital silence): the zeros began `backdateMs` ago, but never before the last resume.
        const floor = Math.max(lastResumedNow, state.startedAtMs ?? 0);
        dispatch({ type: "INTERRUPTED", atMs: Math.max(floor, deps.clock.now() - backdateMs), reason });
      },
      onRecovered: () => {
        if (capture === mine) completeRecovery();
      },
    });
    capture = mine;
    // Registered before awaiting setup, so a start that hangs (AudioContext, worklet, getUserMedia) is still caught.
    armWatchdog();
    mine.start().then(
      () => {
        if (clockOffsetMs > 0 && capture === mine) completeRecovery(clockOffsetMs);
      },
      (e: unknown) => {
        cancelStartWatchdog();
        deps.log("capture failed", e);
        if (capture !== mine) return;
        if (state.status === "listening") {
          interruption = { reason: "track-ended", frames: 0 };
          dispatch({ type: "INTERRUPTED", atMs: deps.clock.now(), reason: "track-ended" });
        }
      },
    );
  }

  /**
   * Back to listening. `resumeAtMs` is the session-clock offset a fresh capture started at
   * (tap-driven resume); for an in-place recovery it is omitted and the capture is rebased so
   * later frames never land inside the recorded gap.
   */
  function completeRecovery(resumeAtMs?: number, withFrame = false): number | null {
    if (state.status !== "interrupted" || state.startedAtMs === null || state.interruptedAtMs === null) return null;
    const now = deps.clock.now();
    const fromMs = Math.max(0, state.interruptedAtMs - state.startedAtMs);
    const toMs = resumeAtMs ?? Math.max(0, now - state.startedAtMs);
    const lostMs = toMs - fromMs;
    // Hidden pages on some platforms keep capturing: only call it a gap if frames really stopped.
    const framesMs = (interruption?.frames ?? 0) * FRAME_MS;
    const audioContinued = resumeAtMs === undefined && interruption?.reason === "page-hidden" && framesMs >= lostMs * 0.5;
    if (!audioContinued) {
      if (lostMs >= MIN_GAP_MS) dispatch({ type: "GAP", gap: { fromMs, toMs } });
      if (resumeAtMs === undefined) capture?.rebase(withFrame ? toMs + FRAME_MS : toMs);
    }
    interruption = null;
    lastResumedNow = now;
    health?.resumed(now);
    dispatch({ type: "RESUMED", atMs: now });
    return audioContinued ? null : toMs;
  }

  // ------------------------------------------------------------------ speech

  async function fetchConfig(timeoutMs: number = CONFIG_TIMEOUT_MS): Promise<ConfigResponse | null> {
    const abort = new AbortController();
    const cancel = deps.clock.after(() => abort.abort(), timeoutMs);
    try {
      const c = await Promise.race([
        deps.api.getConfig(abort.signal),
        new Promise<never>((_, reject) => abort.signal.addEventListener("abort", () => reject(new Error("config timeout")))),
      ]);
      config = c;
      configFresh = true;
      deps.configCache.save(c);
      return c;
    } catch {
      return null;
    } finally {
      cancel();
    }
  }

  async function startSpeech(): Promise<void> {
    const sessionId = state.sessionId as string;
    const generation = speechGeneration;
    speech = null;
    // Fake speech ONLY when the server explicitly said "mock" (now, or last known). With no
    // config at all we use Deepgram: it buffers, reports a gap and keeps retrying, so a session
    // never contains fixture text.
    const cfg = config ?? deps.configCache.load() ?? (await fetchConfig());
    if (cfg) config = cfg;
    const current = () => state.sessionId === sessionId;
    const events = {
      onSegment: (segment: Segment) => {
        // A straggler from a session that is no longer on screen: save it to ITS session only.
        if (!current()) return persistSegment(segment, sessionId);
        if (segment.text.trim()) health?.heard(deps.clock.now());
        dispatch({ type: "SEGMENT", segment });
        // The reducer keeps finals while listening/stopping (and emits persistSegment). A final
        // arriving later (e.g. after the 5 s flush wait) is not in state: save it directly.
        // appendSegment is idempotent on id, so overlap never double-counts.
        if (!state.segments.some((x) => x.id === segment.id)) persistSegment(segment, sessionId);
      },
      onInterim: (text: string) => {
        if (!current()) return;
        if (text.trim()) health?.heard(deps.clock.now());
        dispatch({ type: "INTERIM", text });
      },
      onConnectionState: (connection: SpeechConnectionState) => {
        if (current()) health?.connection(connection, deps.clock.now());
      },
      onGap: (gap: Gap) => {
        if (!current()) return;
        if (isCapturing(state)) dispatch({ type: "GAP", gap });
        else lateGaps.push(gap);
      },
      onError: (e: { code: string; message: string }) => deps.log(`speech ${e.code}: ${e.message}`),
    };
    const kind = cfg?.speech === "mock" ? "fake" : "deepgram";
    // The demo recogniser replays a fixture whatever the microphone hears: silence there means nothing.
    health?.checkNoVoice(kind === "deepgram");
    const provider = deps.createSpeech(kind, { languages: settings.speakingLanguages });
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
    if (generation !== speechGeneration) {
      // Stop gave up waiting for this start: nothing will ever stop it, and an open stream costs credit.
      void provider.stop().catch(() => undefined);
      return;
    }
    speech = provider;
    if (pendingDropped) {
      events.onGap(pendingDropped);
      pendingDropped = null;
    }
    for (const f of pendingFrames) provider.pushAudio(f.frame, f.atMs);
    pendingFrames = [];
  }

  async function stopSpeech(): Promise<void> {
    let cancel = (): void => undefined;
    try {
      const flush = async () => {
        await speechStart.catch(() => undefined);
        await speech?.stop();
      };
      const limit = new Promise<void>((resolve) => {
        cancel = deps.clock.after(() => {
          deps.log("speech stop timed out");
          resolve();
        }, SPEECH_STOP_LIMIT_MS);
      });
      await Promise.race([flush(), limit]);
    } catch (e) {
      deps.log("speech stop failed", e);
    } finally {
      cancel();
      speechGeneration++;
      speech = null;
      dispatch({ type: "SPEECH_FLUSHED" });
    }
  }

  // ------------------------------------------------------------------ analysis

  async function buildRequest(
    sessionId: string,
    fallback: { durationMs: number; gaps: Gap[]; segments?: Segment[] },
  ): Promise<AnalyseRequest> {
    const [stored, record] = await Promise.all([
      deps.repo.getSegments(sessionId).catch((): Segment[] => []),
      deps.repo.getSession(sessionId).catch(() => null),
    ]);
    // IndexedDB can be unavailable (private mode): the on-screen session still has its segments.
    const segments = fallback.segments && fallback.segments.length > stored.length ? fallback.segments : stored;
    return {
      sessionId,
      level: record?.level ?? settings.level ?? DEFAULT_LEVEL,
      durationMs: Math.round(fallback.durationMs || record?.durationMs || 0),
      segments,
      gaps: fallback.gaps,
      material: materialForRequest(attachedMaterial(material) ?? record?.material ?? null),
      ...(await studentFor(sessionId)),
      ...curriculum(),
    };
  }

  /** The `student` field of an analyse request: notes only (earlier results are for resources). */
  async function studentFor(sessionId: string): Promise<{ student?: NonNullable<AnalyseRequest["student"]> }> {
    const student = await memory.studentContext(sessionId, null).catch(() => undefined);
    return student ? { student } : {};
  }

  async function requestAnalysis(): Promise<void> {
    const sessionId = state.sessionId;
    if (!sessionId) return;
    analysisAbort?.abort();
    const abort = new AbortController();
    analysisAbort = abort;
    try {
      // Notes still being read when the session started are part of it: the report waits for them.
      const notes = reading;
      if (notes && notes.sid === sessionId) {
        await notes.done;
        if (abort.signal.aborted || state.sessionId !== sessionId) return;
      }
      await writeChain;
      if (!deps.online.isOnline()) {
        throw { error: "upstream_unavailable", message: "You seem to be offline. Your session is saved and will be analysed when you are back online.", retryable: true };
      }
      const request = await buildRequest(sessionId, { durationMs: state.elapsedMs, gaps: allGaps(), segments: state.segments });
      for await (const event of withIdleTimeout(deps.api.analyse(request, abort.signal), ANALYSIS_IDLE_MS, deps.clock.after)) {
        if (abort.signal.aborted || state.sessionId !== sessionId) return;
        dispatch({ type: "REPORT_EVENT", event });
      }
    } catch (e) {
      if (e instanceof IdleTimeout) {
        abort.abort();
        if (state.sessionId === sessionId && analysingNow(state)) {
          dispatch({
            type: "ANALYSIS_FAILED",
            error: { error: "upstream_unavailable", message: "The report is taking too long. Try again.", retryable: true },
          });
        }
        return;
      }
      if (abort.signal.aborted || state.sessionId !== sessionId || !analysingNow(state)) return;
      dispatch({ type: "ANALYSIS_FAILED", error: toApiError(e) });
    }
  }

  /** Analyses a saved session that is not on screen and stores its report silently. */
  function analyseInBackground(record: SessionRecord): Promise<void> {
    const existing = backgroundInFlight.get(record.id);
    if (existing) return existing.done;
    if (deleted.has(record.id)) return Promise.resolve();
    const abort = new AbortController();
    const run = async (): Promise<void> => {
      try {
        // Notes it took over at Start, still being read when it was closed: saved with it once read.
        const notes = sessionReads.get(record.id);
        const saved = notes ? await notes.then(() => deps.repo.getSession(record.id)).catch(() => null) : null;
        if (abort.signal.aborted || deleted.has(record.id)) return;
        const request = await buildRequest(record.id, { durationMs: record.durationMs, gaps: record.gaps });
        request.material = materialForRequest((saved ?? record).material);
        for await (const event of withIdleTimeout(deps.api.analyse(request, abort.signal), ANALYSIS_IDLE_MS, deps.clock.after)) {
          if (abort.signal.aborted || deleted.has(record.id)) return;
          if (event.type === "done") {
            await deps.repo.saveReport(event.report);
            notify(historyListeners);
            learnLater(record.id);
            void pushReport(record.id);
          }
        }
      } catch (e) {
        if (!abort.signal.aborted) deps.log("background analysis failed", e);
      } finally {
        backgroundInFlight.delete(record.id);
      }
    };
    const done = run();
    backgroundInFlight.set(record.id, { abort, done });
    return done;
  }

  async function processPending(): Promise<void> {
    await writeChain;
    const pending = await deps.repo.listPendingAnalysis().catch(() => [] as SessionRecord[]);
    const onScreen =
      analysingNow(state) || state.status === "failed" || state.status === "stopping" ? state.sessionId : null;
    for (const record of pending) {
      if (record.id === onScreen) continue;
      if (!deps.online.isOnline()) return;
      await analyseInBackground(record);
    }
    await memory.retryPending();
  }

  function onBackOnline(): void {
    if (state.status === "failed" || state.recheck === "failed") dispatch({ type: "ONLINE" });
    void fetchConfig();
    void processPending();
  }

  // ------------------------------------------------------------------ material

  function setMaterial(next: MaterialAttachState): void {
    material = next;
    notify(materialListeners);
  }

  const settledMaterial = (digest: MaterialDigest | null): MaterialAttachState =>
    digest ? { status: "ready", digest } : { status: "none" };

  /**
   * A report's own notes, read from its saved session, once it is the one on screen: a report opened again shows the
   * notes it was checked against, its tools and Talk it through use them, and notes added to it join them (C10,
   * 2026-12-13: a reopened notes-backed report said it was "made from what you said alone").
   */
  async function showSessionMaterial(sessionId: string | null): Promise<void> {
    const gen = materialGen;
    const record = sessionId && !isSampleId(sessionId) ? await deps.repo.getSession(sessionId).catch(() => null) : null;
    if (gen !== materialGen || state.sessionId !== sessionId) return;
    const next = settledMaterial(record?.material ?? null);
    if (next.status !== material.status || attachedMaterial(next) !== attachedMaterial(material)) setMaterial(next);
  }

  interface AttachJob {
    /** File name, or a link's address. */
    label: string;
    run: () => Promise<MaterialDigest>;
  }

  const fileJob = (file: File): AttachJob => ({
    label: file.name,
    run: () => deps.api.uploadMaterial(file, state.sessionId ?? uploadSessionId, settings.level ?? DEFAULT_LEVEL),
  });

  /**
   * Shared lifecycle for files and links: each is read in turn ("uploading", with how many wait behind it) and added to
   * the notes already attached, up to MAX_MATERIALS; then "ready", or "error" naming the last one that failed (the rest
   * stay attached). On an open report, one REANALYSE once anything was added.
   */
  async function attach(jobs: readonly AttachJob[]): Promise<void> {
    if (jobs.length === 0 || material.status === "uploading") return;
    const owner: NotesRead = { gen: materialGen, sid: state.sessionId, joined: false, detached: false, done: Promise.resolve() };
    owner.done = readNotes(jobs, owner);
    reading = owner;
    try {
      await owner.done;
    } finally {
      if (reading === owner) reading = null;
    }
  }

  async function readNotes(jobs: readonly AttachJob[], owner: NotesRead): Promise<void> {
    // The screen the notes belong to is still the one open. A session's notes read on after it is closed (detached)
    // are only saved with it.
    const onScreen = (): boolean => !owner.detached && owner.gen === materialGen && state.sessionId === owner.sid;
    let digest = attachedMaterial(material);
    const room = Math.max(0, MAX_MATERIALS - materialParts(digest).length);
    const taken = jobs.slice(0, room);
    let failure: { fileName: string; message: string } | null =
      taken.length < jobs.length
        ? { fileName: jobs[taken.length]!.label, message: `A session can have up to ${MAX_MATERIALS} notes.` }
        : null;
    let added = 0;
    if (taken.length > 0) announceNotes(taken.length > 1 ? `Reading ${taken.length} notes.` : "Reading your notes.");
    for (const [i, job] of taken.entries()) {
      if (onScreen()) setMaterial({ status: "uploading", fileName: job.label, waiting: taken.length - i - 1, digest });
      try {
        const read = await job.run();
        if (!onScreen() && !owner.detached) return; // the student left, or a different screen is open
        digest = combineMaterials([digest, read]);
        added++;
      } catch (e) {
        if (!onScreen() && !owner.detached) return;
        failure = { fileName: job.label, message: toApiError(e).message };
      }
    }
    if (owner.detached) {
      // Its session was closed while its report waited for these notes: they are saved with it, and the background
      // report (analyseInBackground) waited for them too.
      const sid = owner.sid;
      const saved = digest;
      if (added > 0 && sid) write(() => deps.repo.updateSession(sid, { material: saved }).catch(() => undefined));
      await writeChain;
      return;
    }
    setMaterial(failure ? { status: "error", ...failure, digest } : settledMaterial(digest));
    const id = state.sessionId;
    // Saved with the session they belong to: a report's, or one being recorded or checked that took them over at Start.
    if (added > 0 && id && state.status !== "idle" && state.status !== "priming") {
      const saved = digest;
      write(() => deps.repo.updateSession(id, { material: saved }).catch(() => undefined));
    }
    const recheck = added > 0 && state.status === "report" && !isSample();
    if (failure) {
      // One upload: its message is the whole story (the panel names the file). Several: say which one failed.
      const which = jobs.length > 1 ? `Couldn't use ${failure.fileName}. ` : "";
      announceNotes(`${which}${failure.message}${recheck ? " Checking your report again with the others." : ""}`);
    }
    else announceNotes(recheck ? "Notes ready. Checking your report again." : "Notes ready.");
    if (recheck) dispatch({ type: "REANALYSE" });
  }

  // ------------------------------------------------------------------ startup

  async function init(): Promise<void> {
    const [, , c] = await Promise.all([
      // Each applied as soon as it is known, not after the config request (up to 3 s on a slow network): a Start in
      // that window uses the student's class, board and languages, and skips the microphone screen when allowed.
      deps.repo
        .getSettings()
        .catch(() => DEFAULT_SETTINGS)
        .then((s) => {
          settings = withMirror(s);
        }),
      deps
        .queryMicPermission()
        .catch((): MicPermission => "unknown")
        .then((p) => {
          if (permission === "unknown") permission = p;
        }),
      // Read once at load, the permission would go stale: allowed later in the sound check, Start would still show
      // the microphone screen; taken away in the browser's settings, Start would skip it and fail.
      Promise.resolve().then(() => {
        const stop = deps.watchMicPermission?.((p) => {
          if (p !== "unknown") permission = p;
        });
        if (stop) unsubscribers.push(stop);
      }),
      fetchConfig(),
      memory.load(),
    ]);
    config ??= c ?? deps.configCache.load();
    // A guest's reports go at the next visit, not at a reload of this one (C7, 2026-12-13: pull to refresh wiped the
    // report the student had just got).
    const newVisit = deps.startVisit?.() ?? true;
    if (!keepHistory && newVisit) await forgetEarlierVisits();
    await rescanOrphans();
    await processPending();
  }

  /**
   * Without an account nothing is kept: reports finished on an earlier visit are removed at launch (a reload is the
   * same visit). Sessions still recording or waiting for analysis stay, so a crash or an offline stop never loses the
   * session in progress.
   */
  async function forgetEarlierVisits(): Promise<void> {
    try {
      const earlier = (await deps.repo.listSessions()).filter((r) => ownedBy(r) && r.status === "analysed");
      for (const r of earlier) await deps.repo.deleteSession(r.id);
    } catch (e) {
      deps.log("could not clear earlier sessions", e);
    }
  }

  /** Re-reads the "recording" sessions (a queue: several may exist) once pending writes settle. */
  async function rescanOrphans(): Promise<void> {
    await writeChain;
    try {
      const found = await deps.repo.findOrphans();
      // The session being recorded right now is not an orphan.
      orphanQueue = found.filter((r) => !(state.status !== "idle" && r.id === state.sessionId));
    } catch (e) {
      deps.log("orphan scan failed", e);
      orphanQueue = [];
    }
    const next = orphanQueue[0] ?? null;
    if (next?.id !== orphan?.id) {
      orphan = next;
      notify(orphanListeners);
    }
  }

  // ------------------------------------------------------------------ account sync (signed in only)

  /** Uploads one saved report to the account. Quietly retried at the next launch if it fails. */
  async function pushReport(sessionId: string): Promise<void> {
    const remote = deps.remote;
    if (!remote || sessionId.startsWith("sample-")) return;
    try {
      const [record, report] = await Promise.all([deps.repo.getSession(sessionId), deps.repo.getReport(sessionId)]);
      if (!record || !report || report.status === "failed" || !ownedBy(record)) return;
      await remote.put({
        sessionId,
        startedAt: record.startedAt,
        durationMs: Math.round(record.durationMs),
        level: record.level,
        title: record.title,
        updatedAt: deps.clock.now(),
        report,
      });
    } catch (e) {
      deps.log("could not save the report to the account", e);
    }
  }

  async function deleteRemote(sessionId: string): Promise<void> {
    if (!deps.remote) return;
    try {
      await deps.remote.delete(sessionId);
    } catch {
      writeTombstones([...readTombstones(), sessionId]);
    }
  }

  /**
   * At launch when signed in: finish deletions made offline, take in reports this phone made before sign-in, bring
   * down the account's reports this phone does not have, and send up the ones the account does not have.
   */
  async function syncWithAccount(): Promise<void> {
    const remote = deps.remote;
    if (!remote) return;
    try {
      const tombstones = readTombstones();
      const stillDeleted: string[] = [];
      for (const id of tombstones) await remote.delete(id).catch(() => stillDeleted.push(id));
      writeTombstones(stillDeleted);

      await writeChain;
      const local = await deps.repo.listSessions();
      // Reports made on this phone before signing in (no account yet) join the account.
      for (const r of local) {
        if (r.status === "analysed" && (r.owner ?? DEVICE_OWNER) === DEVICE_OWNER && owner !== DEVICE_OWNER) {
          await deps.repo.updateSession(r.id, { owner });
          r.owner = owner;
        }
      }
      const remoteList = await remote.list();
      const remoteIds = new Set(remoteList.map((m) => m.sessionId));
      const localIds = new Set(local.map((r) => r.id));
      let imported = 0;
      for (const meta of remoteList) {
        if (localIds.has(meta.sessionId) || stillDeleted.includes(meta.sessionId) || deleted.has(meta.sessionId)) continue;
        const saved = await remote.get(meta.sessionId);
        await deps.repo.createSession({
          id: saved.sessionId,
          startedAt: saved.startedAt,
          endedAt: saved.startedAt + saved.durationMs,
          durationMs: saved.durationMs,
          level: saved.level,
          status: "pending-analysis",
          gaps: saved.report.gaps,
          material: null,
          doubtCount: saved.report.doubts.length,
          title: saved.title,
          owner,
          learning: "done",
        });
        await deps.repo.saveReport(saved.report);
        imported++;
      }
      for (const r of local) if (r.status === "analysed" && ownedBy(r) && !remoteIds.has(r.id)) await pushReport(r.id);
      if (imported > 0) notify(historyListeners);
    } catch (e) {
      deps.log("account sync failed", e);
    }
  }

  unsubscribers.push(deps.online.subscribe(onBackOnline));
  const ready = init().then(() => {
    void syncWithAccount();
  });

  // ------------------------------------------------------------------ resources

  const isSample = (): boolean => state.sessionId?.startsWith("sample-") === true;

  function streamResource(request: ResourceRequest, signal?: AbortSignal): AsyncGenerator<string> {
    return streamFor(state.sessionId, request, signal);
  }

  /** A resource for a given session: a study tool made in the background stays with its session when another opens. */
  async function* streamFor(sessionId: string | null, request: ResourceRequest, signal?: AbortSignal): AsyncGenerator<string> {
    const sample = sessionId?.startsWith("sample-") === true;
    const file = sample ? sampleResourceFile(request) : null;
    const text = file ? await deps.loadSampleResource(file).catch(() => null) : null;
    if (sample && !text) throw new Error("This works with your own sessions."); // the sample never reaches the network
    if (text) {
      for (let i = 0; i < text.length; i += SAMPLE_CHUNK_CHARS) {
        if (signal?.aborted) return;
        yield text.slice(i, i + SAMPLE_CHUNK_CHARS);
        await deps.sleep(SAMPLE_CHUNK_DELAY_MS);
      }
      return;
    }
    try {
      yield* deps.api.streamResource({ ...(await withStudent(sessionId, request)), ...curriculum() }, signal);
    } catch (e) {
      if (signal?.aborted) return;
      throw new Error(toApiError(e).message);
    }
  }

  async function checkPractice(request: PracticeCheckRequest, signal?: AbortSignal): Promise<PracticeCheckResponse> {
    if (isSample()) return overlapCheck(request.answer, request.modelAnswer);
    try {
      return await deps.api.checkPractice(request, signal);
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new Error(toApiError(e).message);
    }
  }

  /**
   * A resource request with what Rewise knows about the student (notes, earlier results on its topics) and, for a
   * reopened report (its segments are not on screen), the session's own words and language mix from the phone.
   */
  async function withStudent(sessionId: string | null, request: ResourceRequest): Promise<ResourceRequest> {
    const topics = request.kind === "recap" ? request.report.topics : [request.topic];
    let { transcript, language } = request;
    const thin = (l: typeof language) => !l || l.words < MIN_PROFILE_WORDS;
    if (sessionId && !transcript.trim()) {
      const segments = await deps.repo.getSegments(sessionId).catch((): Segment[] => []);
      transcript = (joinTranscript(segments).match(/\S+/g) ?? []).slice(0, MAX_RESOURCE_WORDS).join(" ");
      if (thin(language) && segments.length) language = languageProfile(segments);
    }
    if (thin(language)) language = (await memory.sessionLanguage(sessionId)) ?? language;
    const student = await memory.studentContext(sessionId, topics).catch(() => undefined);
    return { ...request, transcript, ...(language ? { language } : {}), ...(student ? { student } : {}) };
  }

  /** True when `b` has as many paragraphs as `a`, each with as many sentences. */
  const sameShape = (a: readonly string[][], b: readonly string[][]): boolean =>
    a.length === b.length && a.every((p, i) => p.length === b[i]?.length);

  async function prepareRecapVoice(request: RecapSpeechRequest, signal?: AbortSignal): Promise<RecapVoice> {
    const asShown: RecapVoice = { lang: "en", paragraphs: request.paragraphs };
    if (isSample()) {
      const text = await deps.loadSampleResource(SAMPLE_RECAP_SPEECH_FILE).catch(() => null);
      const paragraphs = text ? splitParagraphs(text) : [];
      return sameShape(request.paragraphs, paragraphs) ? { lang: "hi", paragraphs } : asShown;
    }
    try {
      const { lang, paragraphs } = await deps.api.recapSpeech(request, signal);
      return sameShape(request.paragraphs, paragraphs) ? { lang, paragraphs } : asShown;
    } catch (e) {
      if (signal?.aborted) throw e;
      deps.log("recap speech script failed", e);
      return asShown;
    }
  }

  const remoteTools = deps.remote?.getTools && deps.remote.putTools ? deps.remote : null;
  const tools = createStudyTools({
    stream: (sessionId, request, signal) => streamFor(sessionId, request, signal),
    local: deps.tools ?? runOnlyTools(deps.repo),
    remote: remoteTools
      ? { getTools: (id) => remoteTools.getTools!(id), putTools: (doc) => remoteTools.putTools!(doc) }
      : null,
    now: () => deps.clock.now(),
    keeps: (sessionId) => !sessionId.startsWith("sample-") && !deleted.has(sessionId),
    log: (message, error) => deps.log(message, error),
  });

  // ------------------------------------------------------------------ Talk it through

  const isSampleId = (sessionId: string): boolean => sessionId.startsWith("sample-");

  /** What a tutor request carries about its session that never changes between turns, read once per session. */
  interface TalkBase {
    level: Level;
    transcript: string;
    language?: LanguageProfile;
    material: MaterialDigest | null;
  }
  const talkBases = new Map<string, Promise<TalkBase>>();
  function talkBase(sessionId: string): Promise<TalkBase> {
    let base = talkBases.get(sessionId);
    if (!base) {
      base = (async (): Promise<TalkBase> => {
        const record = await deps.repo.getSession(sessionId).catch(() => null);
        const segments =
          state.sessionId === sessionId && state.segments.length > 0
            ? state.segments
            : await deps.repo.getSegments(sessionId).catch((): Segment[] => []);
        const transcript = (joinTranscript(segments).match(/\S+/g) ?? []).slice(0, TALK_TRANSCRIPT_WORDS).join(" ");
        const measured = segments.length > 0 ? languageProfile(segments) : undefined;
        const language = measured && measured.words >= MIN_PROFILE_WORDS ? measured : (record?.language ?? measured);
        return {
          level: record?.level ?? settings.level ?? DEFAULT_LEVEL,
          transcript,
          ...(language ? { language } : {}),
          material: record?.material ?? null,
        };
      })();
      base.catch(() => talkBases.delete(sessionId));
      talkBases.set(sessionId, base);
    }
    return base;
  }

  /** What a tutor turn, or a live conversation, sends: the conversation so far with the session and the student. */
  async function tutorBody(request: TalkTurnRequest): Promise<TutorRequest> {
    const base = await talkBase(request.sessionId);
    const student = await memory.studentContext(request.sessionId, request.report.topics).catch(() => undefined);
    const spoken = request.turns.filter((t) => t.role === "student").slice(-TALK_LANGUAGE_TURNS);
    const talkLanguage = sumProfiles(spoken.map((t) => t.language ?? languageProfileOfText(t.text)));
    // Their newest turn alone: when they switch language partway, the reply follows it (owner, 2026-12-12).
    const newest = spoken[spoken.length - 1];
    const latestLanguage = newest ? (newest.language ?? languageProfileOfText(newest.text)) : null;
    // Notes attached on the report (Check against my notes) are what the report now rests on.
    const attached = attachedMaterial(material);
    const notes = attached && state.sessionId === request.sessionId ? attached : base.material;
    const body: TutorRequest = {
      level: base.level,
      report: request.report,
      transcript: base.transcript,
      material: materialForRequest(notes),
      ...(base.language ? { language: base.language } : {}),
      ...(talkLanguage.words > 0 ? { talkLanguage } : {}),
      ...(latestLanguage && latestLanguage.words > 0 ? { latestLanguage } : {}),
      ...(student ? { student } : {}),
      ...curriculum(),
      turns: request.turns
        .slice(-TALK_MAX_TURNS_SENT)
        .filter((t) => t.text.trim())
        .map((t) => ({
          role: t.role,
          text: t.text.slice(0, TALK_TURN_MAX_CHARS),
          ...(t.interrupted ? { interrupted: true } : {}),
          ...(t.interrupted && t.said !== undefined ? { said: Math.min(t.said, TALK_TURN_MAX_CHARS) } : {}),
        })),
    };
    return body;
  }

  /** A failed tutor request in plain words. */
  function talkFailure(e: unknown, what: string): Error {
    const error = toApiError(e);
    deps.log(what, error.error);
    return new Error(
      !deps.online.isOnline()
        ? "You're offline. Rewise can talk it through again when you're back online."
        : error.error === "rate_limited"
          ? error.message
          : "Rewise couldn't answer just now. Try again.",
    );
  }

  async function* talkTurn(request: TalkTurnRequest, signal?: AbortSignal): AsyncGenerator<TutorEvent> {
    if (isSampleId(request.sessionId)) throw new Error("Talking it through works with your own sessions.");
    const body = await tutorBody(request);
    try {
      yield* deps.api.tutor(body, signal);
    } catch (e) {
      if (signal?.aborted) return;
      throw talkFailure(e, "tutor turn failed");
    }
  }

  async function talkLive(request: TalkTurnRequest, signal?: AbortSignal): Promise<LiveTalkResponse | null> {
    if (isSampleId(request.sessionId)) return null;
    if (config?.talk !== "live" && deps.configCache.load()?.talk !== "live") return null;
    const body = await tutorBody(request);
    try {
      return await deps.api.talkLive(body, signal);
    } catch (e) {
      if (signal?.aborted) throw e;
      throw talkFailure(e, "live talk token failed");
    }
  }

  /**
   * Conversations holding the screen awake, counted: a listener stopped after a pause can take seconds to close (the
   * speech stream's last words), and must not release the lock a new one, opened by a quick Resume, has just taken.
   */
  let talkWakeHolds = 0;
  const holdWake = (): void => {
    if (talkWakeHolds++ === 0) void deps.wakeLock.acquire().catch(() => undefined);
  };
  const dropWake = (): void => {
    if (talkWakeHolds > 0 && --talkWakeHolds === 0) void deps.wakeLock.release().catch(() => undefined);
  };

  function talkListen(options: TalkListenOptions): TalkListener {
    let muted = false;
    let stopped = false;
    let speechReady = false;
    const early: Array<{ frame: Int16Array; atMs: number }> = [];
    const cfg = config ?? deps.configCache.load();
    // Always the code-switching model, listening for the languages of this session (src/shared/account.ts
    // sessionListenLanguages): a Hindi and English session for those two, not every language the student has chosen,
    // so Hindi is not heard as Gujarati; an English one for English and the student's own languages, so they can
    // switch partway (owner, 2026-12-12).
    const chosen = settings.speakingLanguages;
    const languages: Promise<readonly SpeakingLanguage[]> = options.sessionId
      ? talkBase(options.sessionId).then(
          (base) => sessionListenLanguages(base.language, chosen),
          () => chosen,
        )
      : Promise.resolve(chosen);
    // The live voice hears the audio itself: no recogniser (its stand-in never connects, so nothing is shown as lost).
    const raw = options.onAudio;
    const provider = raw ? null : deps.createSpeech(cfg?.speech === "mock" ? "fake" : "deepgram", { languages, silent: true });
    const live = () => !stopped && !muted;
    let lost = false;
    const markLost = (): void => {
      if (stopped || lost) return;
      lost = true;
      options.events.onConnection?.("lost");
    };
    // A recogniser that never connects (a token or socket that hangs) is shown too, after the same grace.
    let cancelLost: () => void = provider ? deps.clock.after(markLost, CONNECTION_GRACE_MS) : () => undefined;
    const cap = deps.createCapture({
      prepared: (options.prepared as PreparedAudio | null | undefined) ?? null,
      // Another tab or window in front is not a reason to stop: the student may read while they talk.
      hiddenInterrupts: false,
      onFrame(frame, atMs) {
        if (!live()) return;
        if (!provider) raw?.(frame);
        else if (speechReady) provider.pushAudio(frame, atMs);
        else if (early.length < TALK_EARLY_FRAMES) early.push({ frame, atMs });
      },
      onInterrupted: (reason) => {
        if (!stopped) options.events.onInterrupted(reason);
      },
      onRecovered: () => {
        if (!stopped) options.events.onRecovered();
      },
    });
    // Started now, inside the caller's call stack: with the tap's prepared audio, or inside a tap (iOS).
    const opened = cap.start();
    holdWake();
    void provider
      ?.start({
        sessionId: `talk-${deps.randomId()}`,
        events: {
          onSegment: (segment) => {
            if (live()) options.events.onSegment(segment);
          },
          onInterim: (text) => {
            if (live()) options.events.onInterim(text);
          },
          onConnectionState: (connection) => {
            if (stopped) return;
            if (connection === "open") {
              cancelLost();
              cancelLost = () => undefined;
              if (lost) options.events.onConnection?.("ok");
              lost = false;
            } else if (connection === "reconnecting" && !lost) {
              cancelLost();
              // A drop shorter than this is not worth a word on screen: it usually comes back in a second or two.
              cancelLost = deps.clock.after(markLost, CONNECTION_GRACE_MS);
            }
          },
          onGap: () => undefined,
          onError: (e) => deps.log(`talk speech ${e.code}: ${e.message}`),
        },
      })
      .then(
        () => {
          if (stopped) return;
          speechReady = true;
          for (const f of early.splice(0)) provider.pushAudio(f.frame, f.atMs);
        },
        (e: unknown) => deps.log("talk speech failed to start", e),
      );
    const stop = async (): Promise<void> => {
      if (stopped) return;
      stopped = true;
      cancelLost();
      early.length = 0;
      dropWake();
      await Promise.allSettled([cap.stop(), provider?.stop()]);
    };
    const ready = opened.catch((e: unknown) => {
      deps.log("talk microphone failed", e);
      // Nothing to listen with: the speech stream and the wake lock go now, whatever the caller does.
      void stop();
      throw new Error(micMessage(e));
    });
    ready.catch(() => undefined);
    return {
      ready,
      setMuted(next) {
        muted = next;
        if (next) {
          early.length = 0;
          options.events.onInterim("");
        }
      },
      getLevel: () => (live() ? cap.getLevel() : 0),
      stop,
    };
  }

  /** Report learnings waiting their turn (LEARN_AFTER_REPORT_MS), by session: each one's canceller. */
  const learnWaits = new Map<string, () => void>();
  function learnLater(sessionId: string): void {
    if (config?.analysis !== "live") {
      void memory.learnFrom(sessionId);
      return;
    }
    learnWaits.get(sessionId)?.();
    learnWaits.set(
      sessionId,
      deps.clock.after(() => {
        learnWaits.delete(sessionId);
        void memory.learnFrom(sessionId);
      }, LEARN_AFTER_REPORT_MS),
    );
  }
  /** A waiting learning for the session runs now. */
  function learnNow(sessionId: string): void {
    const cancel = learnWaits.get(sessionId);
    if (!cancel) return;
    cancel();
    learnWaits.delete(sessionId);
    void memory.learnFrom(sessionId);
  }

  const talk: SessionController["talk"] = {
    async load(sessionId) {
      if (isSampleId(sessionId)) return null;
      const conversation = await talkRepo.getConversation(sessionId);
      return conversation && conversation.owner === owner ? conversation : null;
    },
    async save(conversation) {
      if (isSampleId(conversation.sessionId) || deleted.has(conversation.sessionId)) return;
      // The repository keeps the larger learnedUntil in the same transaction: a save from the screen never takes back
      // how far memory has learned.
      await talkRepo.saveConversation({ ...conversation, owner, turns: keepNewestTurns(conversation.turns) });
    },
    turn: talkTurn,
    listen: talkListen,
    live: talkLive,
    learn: (sessionId) => {
      // The sheet closed: the report's own learning, if it is still waiting, goes first.
      learnNow(sessionId);
      return memory.learnFromTalk(sessionId);
    },
  };

  // ------------------------------------------------------------------ controller

  return {
    ready,
    dispose() {
      unsubscribers.forEach((u) => u());
      cancelWatchdog();
      cancelNoVoiceEnd();
      // Learnings still waiting run at the next launch (retryPending), under whoever is signed in then.
      learnWaits.forEach((cancel) => cancel());
      learnWaits.clear();
      const c = capture;
      capture = null;
      void c?.stop().catch(() => undefined);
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
    noVoiceCheck(open) {
      dispatch({ type: "NO_VOICE_CHECK", open, nowMs: deps.clock.now() });
    },
    endUnheard() {
      dispatch({ type: "NO_VOICE_END", nowMs: deps.clock.now() });
    },
    restart() {
      // Synchronous, inside the tap: the new session's getUserMedia runs in this call stack (as Start's does).
      dispatch({ type: "RESTART", sessionId: deps.randomId(), nowMs: deps.clock.now() });
    },
    resume() {
      if (state.status !== "interrupted" || state.startedAtMs === null) return;
      const old = capture;
      capture = null;
      void old?.stop().catch(() => undefined);
      startCapture(Math.max(1, deps.clock.now() - state.startedAtMs));
      void deps.wakeLock.acquire().catch(() => undefined);
    },
    micAllowed() {
      permission = "granted";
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
    async attachLink(input) {
      const url = normaliseLinkInput(input);
      await attach([{ label: url, run: () => deps.api.attachLinkMaterial(url, state.sessionId ?? uploadSessionId, settings.level ?? DEFAULT_LEVEL) }]);
    },
    async attachMaterial(file) {
      await attach([fileJob(file)]);
    },
    async attachMaterials(files) {
      await attach(files.map(fileJob));
    },
    removeMaterial(id) {
      if (material.status === "uploading") return;
      const rest = materialParts(attachedMaterial(material)).filter((p) => p.id !== id);
      setMaterial(settledMaterial(combineMaterials(rest)));
    },
    clearMaterial() {
      setMaterial({ status: "none" });
    },

    getConfig: () => config,

    settings: {
      async get() {
        // A synchronous mirror written at Save time covers a reload before IndexedDB has flushed.
        return withMirror(await deps.repo.getSettings());
      },
      async save(patch) {
        const previous = readSettingsMirror()?.level ?? null;
        if (patch.level) writeSettingsMirror(patch.level);
        try {
          await deps.repo.saveSettings(patch);
        } catch (e) {
          if (patch.level) writeSettingsMirror(previous); // the write failed: do not pretend it stuck
          throw e;
        }
        settings = { ...settings, ...patch };
      },
    },
    history: {
      // Only the current owner's sessions. Without an account, this visit's: earlier visits' are removed at launch
      // (forgetEarlierVisits), waited for here so none shows for a moment, and a reload must not lose the report the
      // student just got (C7).
      list: async () => {
        if (!keepHistory) await ready.catch(() => undefined);
        return (await deps.repo.listSessions()).filter((r) => ownedBy(r) && (r.status === "analysed" || r.status === "pending-analysis"));
      },
      getReport: (id) => deps.repo.getReport(id),
      getLatestReport: () => deps.repo.getLatestReport(),
      async delete(id) {
        deleted.add(id);
        const running = backgroundInFlight.get(id);
        running?.abort.abort();
        try {
          await running?.done;
          await writeChain;
          await deps.repo.deleteSession(id);
          tools.forget(id);
          await memory.forgetSession(id);
          await library.forgetSession(id);
          void deleteRemote(id);
        } catch (e) {
          deleted.delete(id); // still stored: background analysis may use it again
          throw e;
        }
        if (state.sessionId === id && (state.status === "report" || state.status === "failed" || state.status === "analysing")) {
          dispatch({ type: "CLOSE" });
        }
        notify(historyListeners);
      },
      subscribe(listener) {
        historyListeners.add(listener);
        return () => historyListeners.delete(listener);
      },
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
      deps.repo
        .getSegments(record.id)
        .then((segments) => {
          const last = segments[segments.length - 1];
          dispatch({
            type: "RECOVER_ORPHAN",
            sessionId: record.id,
            startedAtMs: record.startedAt,
            durationMs: Math.max(record.durationMs, last ? last.endMs + 1000 : 0),
            segments,
            gaps: record.gaps,
          });
          void rescanOrphans();
        })
        .catch((e: unknown) => {
          deps.log("could not read the saved session", e);
          orphan = record;
          notify(orphanListeners);
        });
    },
    discardOrphan() {
      const record = orphan;
      if (!record) return;
      orphan = null;
      notify(orphanListeners);
      write(() => deps.repo.deleteSession(record.id));
      void rescanOrphans();
    },

    openSampleReport() {
      void deps.loadSampleReport().then((report) => {
        dispatch({ type: "OPEN_REPORT", report });
      });
    },

    streamResource,
    tools,
    checkPractice,
    prepareRecapVoice,
    talk,

    memory: {
      get: memory.get,
      subscribe: memory.subscribe,
      setEnabled: memory.setEnabled,
      add: memory.add,
      forget: memory.forget,
      forgetAll: memory.forgetAll,
      earlierResults: memory.earlierResults,
    },

    library: {
      get: library.get,
      subscribe: library.subscribe,
      addCategory: library.addCategory,
      renameCategory: library.renameCategory,
      deleteCategory: library.deleteCategory,
      move: library.move,
      setPinned: library.setPinned,
      rename: library.rename,
    },
  };
}
