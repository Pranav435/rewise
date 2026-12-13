/**
 * On-device storage contract (IndexedDB). Owned by the orchestrator.
 * Implementation: src/client/storage/idb.ts (tested with fake-indexeddb at this interface).
 * Decision 7: audio is never stored; transcripts and reports live only on the phone.
 */
import type { Gap, Report } from "./report";
import type { Segment } from "./segment";
import type { Level } from "./level";
import type { MaterialDigest } from "./material";
import type { LanguageProfile } from "./language";
import type { Memory, MemoryPrefs } from "./memory";
import type { BoardId, SpeakingLanguage } from "./account";
import type { SessionLibrary } from "./library";
import type { Conversation } from "./talk";
import type { SessionTools } from "./study-tools";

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
  /**
   * Whose memory the session belongs to (src/shared/memory.ts): DEVICE_OWNER today; an account once sign-in exists.
   * Absent on older sessions, which count as the device's. Memory learns from, and compares with, its owner's only.
   */
  owner?: string;
  /** The session's measured language mix, saved at stop (absent on sessions from before memory). */
  language?: LanguageProfile;
  /**
   * Learning from this session (memory): "pending" when memory was on at stop, "done" once its notes are merged,
   * "skipped" when there was nothing to learn from or memory was off by then. Absent on older sessions, which are
   * never learned from after the fact.
   */
  learning?: "pending" | "done" | "skipped";
}

export interface Settings {
  level: Level | null;
  /** The student's board (profile or, without an account, this phone): sessions use its official syllabus. */
  board: BoardId | null;
  /** The languages the student speaks in sessions (src/shared/account.ts); none: Rewise listens for all of them. */
  speakingLanguages: SpeakingLanguage[];
  /** First-launch privacy note seen (two-line note, §6). */
  privacyNoteSeen: boolean;
  /** Install offer already shown after the first report (§7: never on first launch). */
  installOfferShown: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  level: null,
  board: null,
  speakingLanguages: [],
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

/**
 * Notes about the student (src/shared/memory.ts), kept per owner: DEVICE_OWNER until sign-in exists, then one owner
 * per account, so a signed-in student's notes and the phone's anonymous notes never mix (a shared phone shows each
 * person only their own). Implementation: src/client/storage/idb.ts. A synced implementation for accounts would sit
 * behind this same interface.
 */
export interface MemoryRepository {
  /** The owner's notes, most recently updated first. */
  listMemories(owner: string): Promise<Memory[]>;
  /** Inserts or replaces `put` (by id) and deletes `remove`, in one transaction. */
  writeMemories(owner: string, change: { put: Memory[]; remove: string[] }): Promise<void>;
  /** Deletes every note of the owner. */
  clearMemories(owner: string): Promise<void>;
  getMemoryPrefs(owner: string): Promise<MemoryPrefs>;
  saveMemoryPrefs(owner: string, patch: Partial<MemoryPrefs>): Promise<void>;
}

/**
 * How each owner organises their sessions (src/shared/library.ts): one document per owner, replaced whole on every
 * change. Implementation: src/client/storage/idb.ts; a signed-in account wraps it to sync (account/library-sync.ts).
 */
export interface LibraryRepository {
  /** The owner's library; EMPTY_LIBRARY when there is none yet. */
  getLibrary(owner: string): Promise<SessionLibrary>;
  saveLibrary(owner: string, library: SessionLibrary): Promise<void>;
}

/**
 * Study tools a session keeps (src/shared/study-tools.ts): one document per session, deleted with it
 * (StudyRepository.deleteSession). Implementation: src/client/storage/idb.ts.
 */
export interface StudyToolsRepository {
  /** The session's saved tools, or null when there are none (or the stored copy is unreadable). */
  getTools(sessionId: string): Promise<SessionTools | null>;
  /** Replaces the session's tools. Does nothing when the session itself is gone. */
  saveTools(tools: SessionTools): Promise<void>;
}

/**
 * Talk it through (src/shared/talk.ts): one conversation per session, kept only on the phone, deleted with its session
 * (StudyRepository.deleteSession). Implementation: src/client/storage/idb.ts.
 */
export interface TalkRepository {
  /** The session's conversation, or null when there is none (or the stored copy is unreadable). */
  getConversation(sessionId: string): Promise<Conversation | null>;
  /**
   * Replaces the session's conversation, in one transaction that keeps the larger `learnedUntil` of the stored copy and
   * this one (learning marks it while the screen saves). Does nothing when the session itself is gone.
   */
  saveConversation(conversation: Conversation): Promise<void>;
  /** Memory has learned from the student's turns up to `until` (a turn's time): one transaction, turns untouched. */
  markLearned(sessionId: string, until: number): Promise<void>;
}
