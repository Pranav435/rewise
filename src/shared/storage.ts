/**
 * On-device storage contract (IndexedDB). Owned by the orchestrator.
 * Implementation: src/client/storage/idb.ts (tested with fake-indexeddb at this interface).
 * Decision 7: audio is never stored; transcripts and reports live only on the phone.
 */
import type { Gap, Report } from "./report";
import type { Segment } from "./segment";
import type { Level } from "./level";
import type { MaterialDigest } from "./material";

export type SessionRecordStatus =
  /** Capture in progress, or the app was killed mid-session (an orphan on relaunch). */
  | "recording"
  /** Stopped; analysis not finished yet (in flight, or queued because offline/failed). */
  | "pending-analysis"
  /** Report saved. */
  | "analysed";

export interface SessionRecord {
  id: string;
  /** Epoch ms. */
  startedAt: number;
  /** Epoch ms; null while recording. */
  endedAt: number | null;
  durationMs: number;
  level: Level;
  status: SessionRecordStatus;
  gaps: Gap[];
  material: MaterialDigest | null;
  /** Live counter value at stop (the report's doubts override it). */
  doubtCount: number;
  /** First topic titles from the report, for the history list; null until analysed. */
  title: string | null;
}

export interface Settings {
  level: Level | null;
  /** First-launch privacy note seen (two-line note, §6). */
  privacyNoteSeen: boolean;
  /** Install offer already shown after the first report (§7: never on first launch). */
  installOfferShown: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  level: null,
  privacyNoteSeen: false,
  installOfferShown: false,
};

export interface StudyRepository {
  createSession(record: SessionRecord): Promise<void>;
  /** Idempotent on segment.id. Must be durable before resolving (one transaction per call). */
  appendSegment(sessionId: string, segment: Segment): Promise<void>;
  updateSession(id: string, patch: Partial<Omit<SessionRecord, "id">>): Promise<void>;
  getSession(id: string): Promise<SessionRecord | null>;
  /** Newest first. */
  listSessions(): Promise<SessionRecord[]>;
  /** Ordered by seq. */
  getSegments(sessionId: string): Promise<Segment[]>;
  /** Also sets the session's status to "analysed" and its title. */
  saveReport(report: Report): Promise<void>;
  getReport(sessionId: string): Promise<Report | null>;
  /** The most recently saved report, or null. */
  getLatestReport(): Promise<Report | null>;
  /** Sessions with status "recording" (killed mid-session). */
  findOrphans(): Promise<SessionRecord[]>;
  /** Sessions with status "pending-analysis", oldest first. */
  listPendingAnalysis(): Promise<SessionRecord[]>;
  deleteSession(id: string): Promise<void>;
  getSettings(): Promise<Settings>;
  saveSettings(patch: Partial<Settings>): Promise<void>;
}
