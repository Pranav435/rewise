/**
 * The seam between the UI and the session engine. Owned by the orchestrator.
 * Implementation: `createSessionController(deps)` in src/client/session/engine.ts.
 * UI reads it through React context: `SessionControllerContext` + `useSessionController()` /
 * `useSessionState()` in src/client/session/context.tsx (owned by the engine package).
 * UI component tests use a fake controller built against this interface.
 */
import type { ConfigResponse } from "./api";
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

  /** Smoothed RMS input level 0..1 for the live mic indicator; 0 when not capturing. Poll per frame. */
  getInputLevel(): number;

  /** Material to ground the next analysis (attached on home before a session, or on the report). */
  getMaterial(): MaterialAttachState;
  subscribeMaterial(listener: () => void): () => void;
  /** Downscales images client-side, uploads, stores the digest. Resolves when ready or errored. */
  attachMaterial(file: File): Promise<void>;
  clearMaterial(): void;

  /** Provider modes from /api/config; null until loaded or when offline. */
  getConfig(): ConfigResponse | null;

  settings: {
    get(): Promise<Settings>;
    save(patch: Partial<Settings>): Promise<void>;
  };
  history: {
    list(): Promise<SessionRecord[]>;
    getReport(sessionId: string): Promise<Report | null>;
    getLatestReport(): Promise<Report | null>;
  };

  /** Opens the bundled sample report (fixture 1): works with no keys, no mic, no network. */
  openSampleReport(): void;
}
