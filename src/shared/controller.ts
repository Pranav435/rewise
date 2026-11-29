/**
 * The seam between the UI and the session engine. Owned by the orchestrator.
 * Implementation: `createSessionController(deps)` in src/client/session/engine.ts.
 * UI reads it through React context: `SessionControllerContext` + `useSessionController()` /
 * `useSessionState()` in src/client/session/context.tsx (owned by the engine package).
 * UI component tests use a fake controller built against this interface.
 */
import type { ConfigResponse, RecapSpeechRequest, ResourceRequest } from "./api";
import type { MaterialDigest } from "./material";
import type { Report } from "./report";
import type { SessionEvent, SessionState } from "./session";
import type { Settings, SessionRecord } from "./storage";

export type MaterialAttachState =
  | { status: "none" }
  | { status: "uploading"; fileName: string }
  | { status: "ready"; digest: MaterialDigest }
  | { status: "error"; fileName: string; message: string };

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
  /** Retry analysis of a failed (saved) session. */
  retryAnalysis(): void;

  /** Smoothed RMS input level 0..1 for the live mic indicator; 0 when not capturing. Poll per frame. */
  getInputLevel(): number;

  /** Material to ground the next analysis (attached on home before a session, or on the report). */
  getMaterial(): MaterialAttachState;
  subscribeMaterial(listener: () => void): () => void;
  /** Downscales images client-side, uploads, stores the digest. Resolves when ready or errored. */
  attachMaterial(file: File): Promise<void>;
  /** P1: grounds the report in a web page or a YouTube video's captions; same states as attachMaterial. */
  attachLink(url: string): Promise<void>;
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

  /** Opens the bundled sample report (fixture 1): works with no keys, no mic, no network. */
  openSampleReport(): void;

  /**
   * Streams a resource (exam-ready answer, gap fix, practice questions, recap) as text deltas.
   * In mock mode it yields a canned answer for the sample/fixture topics in small chunks.
   * Throws an Error with a plain-language message on failure (offline, server error).
   */
  streamResource(request: ResourceRequest, signal?: AbortSignal): AsyncIterable<string>;

  /**
   * Gets a finished recap ready to be read aloud: its speech script (one sentence for each displayed sentence, Hindi
   * in Devanagari), the voice language, and the server voice's audio when one is configured (null otherwise, or when
   * it fails: the phone's own voice then reads the speech script). Never rejects except on abort: with no network it
   * resolves with the displayed text and no audio. The sample report never reaches the network.
   */
  prepareRecapVoice(request: RecapSpeechRequest, signal?: AbortSignal): Promise<RecapVoice>;
}

export interface RecapVoice {
  /** ISO 639-1 language of the voice, e.g. "hi" or "en". */
  lang: string;
  /** Same shape as the request's paragraphs. */
  paragraphs: string[][];
  /** The server voice reading the whole recap (MP3), or null for the phone's own voice. */
  audio: Blob | null;
}
