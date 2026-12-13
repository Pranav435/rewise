/**
 * The seam between the UI and the session engine. Owned by the orchestrator.
 * Implementation: `createSessionController(deps)` in src/client/session/engine.ts.
 * UI reads it through React context: `SessionControllerContext` + `useSessionController()` /
 * `useSessionState()` in src/client/session/context.tsx (owned by the engine package).
 * UI component tests use a fake controller built against this interface.
 */
import type { ConfigResponse, LiveTalkResponse, PracticeCheckRequest, PracticeCheckResponse, PracticeType, RecapSpeechRequest, ResourceRequest, TutorEvent } from "./api";
import type { SavedTool } from "./study-tools";
import type { Segment } from "./segment";
import type { Conversation, TalkTurn } from "./talk";
import type { MaterialDigest } from "./material";
import type { LanguageProfile } from "./language";
import type { EarlierResult, Memory } from "./memory";
import type { Category, LibrarySnapshot } from "./library";
import type { Report } from "./report";
import type { SessionEvent, SessionState } from "./session";
import type { Settings, SessionRecord } from "./storage";

/**
 * A screen's notes: `digest` is everything attached and read so far (several uploads combined, combineMaterials in
 * src/shared/material.ts); the status is about the newest upload. "uploading": `fileName` is being read and `waiting`
 * more are queued behind it. "error": the last upload failed, and the notes read before it stay attached.
 */
export type MaterialAttachState =
  | { status: "none" }
  | { status: "uploading"; fileName: string; waiting: number; digest: MaterialDigest | null }
  | { status: "ready"; digest: MaterialDigest }
  | { status: "error"; fileName: string; message: string; digest: MaterialDigest | null };

/** The notes attached, whatever is happening to the next upload. */
export function attachedMaterial(state: MaterialAttachState): MaterialDigest | null {
  return state.status === "none" ? null : state.digest;
}

export interface SessionController {
  /** Snapshot; same object until something changes (useSyncExternalStore-safe). */
  getState(): SessionState;
  subscribe(listener: () => void): () => void;
  dispatch(event: SessionEvent): void;

  /**
   * The Start tap. Must call getUserMedia synchronously inside the tap's call stack when
   * permission is already granted, so capture begins within 1 s (invariant 1).
   */
  start(): void;
  /** The Stop tap (also used by the "stop session?" sheet's confirm button). */
  stop(): void;
  /**
   * The Resume tap on the interrupted banner: re-acquires the mic (a fresh getUserMedia inside
   * the tap, as iOS requires), re-acquires the wake lock, then dispatches RESUMED.
   */
  resume(): void;
  /**
   * Paused to ask whether the student is speaking: the microphone check opened from that question is open (the session
   * does not end by itself meanwhile) or closed (the 30 s start again).
   */
  noVoiceCheck(open: boolean): void;
  /** End session, on that question: a report of what was heard if there is enough for one, otherwise nothing saved. */
  endUnheard(): void;
  /**
   * Start again, on that question when nothing was heard yet: a fresh session in place of this empty one. Calls
   * getUserMedia synchronously, so it must run inside the tap.
   */
  restart(): void;
  /**
   * The microphone was allowed outside a session (the sound check opened it): the next Start skips the microphone
   * screen, as it would had the permission been granted when the app loaded.
   */
  micAllowed(): void;
  /** Retry analysis of a failed (saved) session. */
  retryAnalysis(): void;

  /** Smoothed RMS input level 0..1 for the live mic indicator; 0 when not capturing. Poll per frame. */
  getInputLevel(): number;

  /** Material to ground the next analysis (attached on home before a session, or on the report). */
  getMaterial(): MaterialAttachState;
  subscribeMaterial(listener: () => void): () => void;
  /**
   * Downscales images client-side, uploads, and adds the digest to the notes already attached (up to MAX_MATERIALS).
   * Resolves when ready or errored. On a report, the report is checked again once, against all of them.
   */
  attachMaterial(file: File): Promise<void>;
  /** Several files picked at once: read one after another, then (on a report) one re-check. */
  attachMaterials(files: readonly File[]): Promise<void>;
  /** P1: adds a web page or a YouTube video's captions to the notes; same states as attachMaterial. */
  attachLink(url: string): Promise<void>;
  /** Takes one upload (a part's id, from materialParts) off the notes for the next session. */
  removeMaterial(id: string): void;
  clearMaterial(): void;

  /** Provider modes from /api/config; null until loaded or when offline. */
  getConfig(): ConfigResponse | null;

  settings: {
    get(): Promise<Settings>;
    save(patch: Partial<Settings>): Promise<void>;
  };
  history: {
    /** Newest first: analysed and pending-analysis sessions (not the one recording now). */
    list(): Promise<SessionRecord[]>;
    getReport(sessionId: string): Promise<Report | null>;
    getLatestReport(): Promise<Report | null>;
    /** Removes the session, its segments and its report from the phone. */
    delete(sessionId: string): Promise<void>;
    /** Fires after any session is saved, analysed or deleted (for live lists). */
    subscribe(listener: () => void): () => void;
  };

  /**
   * A session left in "recording" by a crash or kill, found at launch (null if none).
   * Home offers: "Finish your last session" → finishOrphan() (dispatches RECOVER_ORPHAN with its
   * saved segments, producing its report) or "Discard" → discardOrphan().
   */
  getOrphan(): SessionRecord | null;
  subscribeOrphan(listener: () => void): () => void;
  finishOrphan(): void;
  discardOrphan(): void;

  /**
   * What Rewise knows about the student (src/shared/memory.ts). The memories belong to the current owner: this device
   * today, a signed-in account once sign-in exists; the UI never needs to know which.
   */
  memory: {
    /** Snapshot; same object until something changes (useSyncExternalStore-safe). */
    get(): MemorySnapshot;
    subscribe(listener: () => void): () => void;
    setEnabled(enabled: boolean): Promise<void>;
    /** Adds a note in the student's own words. Rejects with a plain-language message when it cannot. */
    add(text: string): Promise<void>;
    forget(id: string): Promise<void>;
    forgetAll(): Promise<void>;
    /** For each topic of `report` (by topic id), the student's newest earlier result on the same topic. */
    earlierResults(report: Report): Promise<Record<string, EarlierResult>>;
  };

  /**
   * How the student organises their sessions (src/shared/library.ts): categories, pins and their own names for
   * sessions. Every change rejects with a LibraryError whose message can be shown as it is (a name already used, a
   * save that failed). Deleting a session forgets its place, pin and name on its own.
   */
  library: {
    /** Snapshot; same object until something changes (useSyncExternalStore-safe). */
    get(): LibrarySnapshot;
    subscribe(listener: () => void): () => void;
    addCategory(name: string): Promise<Category>;
    renameCategory(id: string, name: string): Promise<void>;
    /** Its sessions go back to uncategorised; no session is deleted. */
    deleteCategory(id: string): Promise<void>;
    /** Into a category, or (null) out of any. */
    move(sessionId: string, categoryId: string | null): Promise<void>;
    setPinned(sessionId: string, pinned: boolean): Promise<void>;
    /** The student's own name for the session; blank or null goes back to the one Rewise gave it. */
    rename(sessionId: string, name: string | null): Promise<void>;
  };

  /** Opens the bundled sample report (fixture 1): works with no keys, no mic, no network. */
  openSampleReport(): void;

  /**
   * Streams a resource (exam-ready answer, gap fix, practice questions, recap) as text deltas.
   * In mock mode it yields a canned answer for the sample/fixture topics in small chunks.
   * Throws an Error with a plain-language message on failure (offline, server error).
   */
  streamResource(request: ResourceRequest, signal?: AbortSignal): AsyncIterable<string>;

  /**
   * The study tools made for each session (src/shared/study-tools.ts): made in the background, kept with the session
   * (and the account) once whole, shown again instead of made again, and made again only when asked.
   */
  tools: StudyToolsController;

  /**
   * Checks a written answer to a practice question against its model answer. The sample report is checked on the
   * phone (it never reaches the network). Throws an Error with a plain-language message on failure.
   */
  checkPractice(request: PracticeCheckRequest, signal?: AbortSignal): Promise<PracticeCheckResponse>;

  /**
   * Talk it through (src/shared/talk.ts): a spoken conversation with Rewise about a report. The conversation itself
   * (turn-taking, the voice) runs in the UI's talk module (src/client/talk); this is what it needs from the engine.
   */
  talk: {
    /** The session's saved conversation (this owner's only), or null. The sample report has none. */
    load(sessionId: string): Promise<Conversation | null>;
    /** Saves the conversation with its session on this phone (never the sample's). Rejects when the write fails. */
    save(conversation: Conversation): Promise<void>;
    /**
     * One tutor turn: the conversation so far (empty to open it) goes to Rewise with the report, the session's words
     * and language mix, and what Rewise knows about the student. Yields the server's events; throws an Error with a
     * plain-language message when the request fails (offline, server error).
     */
    turn(request: TalkTurnRequest, signal?: AbortSignal): AsyncIterable<TutorEvent>;
    /**
     * Opens the microphone and the speech recogniser for a conversation. Call inside a tap (iOS), or with audio
     * prepared inside one. Mock speech mode listens but never hears anything (type instead).
     */
    listen(options: TalkListenOptions): TalkListener;
    /** Learns from what the student said in the conversation, when memory is on. Never rejects. */
    learn(sessionId: string): Promise<void>;
    /**
     * Talk it through as one live voice conversation (Gemini Live, src/client/talk/live.ts): a token for a session
     * that knows the report, the conversation so far and the student; null when this server runs the classic
     * conversation. Throws an Error with a plain-language message when it fails (offline, server error).
     */
    live(request: TalkTurnRequest, signal?: AbortSignal): Promise<LiveTalkResponse | null>;
  };

  /**
   * Gets a finished recap ready to be read aloud: its speech script (one sentence for each displayed sentence, written
   * in the voice's own script: Hindi and the English terms in it in Devanagari, Tamil in Tamil script, ...) and the voice language. Never rejects
   * except on abort: with no network it resolves with the displayed text. The sample report never reaches the network.
   */
  prepareRecapVoice(request: RecapSpeechRequest, signal?: AbortSignal): Promise<RecapVoice>;
}

/** One study tool of one session, as the app has it now. */
export interface ToolState {
  /** The copy kept with the session (the newest made), or null when none was made yet. */
  saved: SavedTool | null;
  /** Being made now (text so far): a first copy, or a new one to replace `saved`. */
  making: { text: string; types?: PracticeType[] } | null;
  /** The last try failed; `saved` (if any) is as it was. */
  failed: boolean;
}

export interface StudyToolsController {
  /** Snapshot; same object until this tool changes (useSyncExternalStore-safe). */
  get(sessionId: string, key: string): ToolState;
  subscribe(listener: () => void): () => void;
  /** Whether the session's saved tools have been read (from the phone, and the account when signed in). */
  loaded(sessionId: string): boolean;
  /** Reads the session's saved tools once (later calls return the same promise). Never rejects. */
  load(sessionId: string): Promise<void>;
  /**
   * Makes a tool (toolKey(request)) in the background: it carries on when the sheet showing it closes. Once whole it is
   * kept with the session in place of the copy before; a failed try keeps that copy. A second call while it is being
   * made does nothing.
   */
  make(sessionId: string, request: ResourceRequest): void;
  /** Stops and drops a session's tools (the session was deleted). */
  forget(sessionId: string): void;
  /** Resolves once every save started so far is done (tests). */
  settled(): Promise<void>;
}

/** Learning from one session, as seen in this run of the app. */
export type LearningState =
  /** Offline: it will learn when the phone is back online. */
  | "waiting"
  | "learning"
  | "done"
  /** The call failed; it tries again on the next launch or when back online. */
  | "failed";

export interface MemorySnapshot {
  /** Off: Rewise neither learns anything new nor uses what it remembers. */
  enabled: boolean;
  /** False until the memories have been read from the phone. */
  loaded: boolean;
  /** Most recently updated first. */
  items: readonly Memory[];
  /** Sessions learned from (or waiting) in this run, by session id. */
  learning: Readonly<Record<string, LearningState>>;
  /** The student's usual language mix, for the memory page's "How you speak" (absent until read). */
  usualMix?: UsualMix;
}

/** The student's usual language mix: measured from their recent sessions on this phone, never a memory. */
export interface UsualMix {
  /** Their mix across recent sessions (the one prompts fall back on), when there is enough speech. */
  language?: LanguageProfile;
  /** Sessions that make up `language`. */
  sessions: number;
}

export interface RecapVoice {
  /** ISO 639-1 language of the voice, e.g. "hi" or "en". */
  lang: string;
  /** Same shape as the request's paragraphs. */
  paragraphs: string[][];
}

export interface TalkTurnRequest {
  sessionId: string;
  report: Report;
  /** The conversation so far, oldest first; the last is the student's turn to answer, or none to open it. */
  turns: readonly TalkTurn[];
}

export interface TalkListenEvents {
  /** What the recogniser hears now, not final (empty clears it). */
  onInterim(text: string): void;
  /** A finished stretch of speech. */
  onSegment(segment: Segment): void;
  /**
   * Listening stopped on its own (the phone took the microphone for a call or another app, the audio stalled). Another
   * tab or window in front is not an interruption: the conversation carries on.
   */
  onInterrupted(reason: string): void;
  /** Listening works again after an interruption. */
  onRecovered(): void;
  /**
   * The recogniser's connection dropped and has not come back for a few seconds ("lost"), or it is back ("ok"): what
   * the student says meanwhile is held, up to 30 s, and heard when it returns.
   */
  onConnection?(state: "ok" | "lost"): void;
}

export interface TalkListenOptions {
  events: TalkListenEvents;
  /**
   * The session the conversation is about: the recogniser listens for the languages spoken in it (a student may
   * speak a different mix in each session). Absent: the student's settings.
   */
  sessionId?: string;
  /**
   * Audio prepared inside the tap that opened the conversation (src/client/talk/prime.ts): a PreparedAudio from
   * src/client/capture/capture.ts. Opaque here, since this contract is also compiled for the Worker, which has no DOM.
   */
  prepared?: unknown;
  /**
   * The live voice conversation: the microphone's frames (PCM16 mono 16 kHz) come here, while it is not muted, and no
   * recogniser is opened (the live model hears them itself). onInterim and onSegment are then never called.
   */
  onAudio?(frame: Int16Array): void;
}

export interface TalkListener {
  /** Resolves once the microphone is open; rejects (with a plain-language message) when it cannot be. */
  ready: Promise<void>;
  /** Muted: no audio leaves the phone and nothing is heard. */
  setMuted(muted: boolean): void;
  /** Smoothed input level 0..1 (0 when muted or stopped). */
  getLevel(): number;
  stop(): Promise<void>;
}
