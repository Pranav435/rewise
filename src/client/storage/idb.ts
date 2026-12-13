/**
 * StudyRepository on IndexedDB (contract: src/shared/storage.ts). Transcripts and reports only;
 * audio is never stored. Raw IndexedDB, one transaction per write, so every append is durable
 * before its promise resolves.
 *
 * Stores:
 *   sessions  keyPath id
 *   segments  keyPath [sessionId, id]  (segment ids like "s0" repeat across sessions), index sessionId
 *   reports   keyPath sessionId, index savedAt
 *   settings  out-of-line key "settings"
 *   memories      keyPath id, index owner (v2): notes about the student, one owner per row (src/shared/memory.ts)
 *   memory-prefs  out-of-line key = owner (v2)
 *   library       out-of-line key = owner (v3): how the owner organises their sessions (src/shared/library.ts)
 *   conversations keyPath sessionId (v4): Talk it through, one conversation per session, deleted with it
 *                 (src/shared/talk.ts)
 *   tools         keyPath sessionId (v5): the study tools a session keeps, deleted with it (src/shared/study-tools.ts)
 */
import type { Report } from "@shared/report";
import type { Segment } from "@shared/segment";
import { DEFAULT_MEMORY_PREFS, type Memory, type MemoryPrefs } from "@shared/memory";
import { languagesFromLegacy } from "@shared/account";
import { EMPTY_LIBRARY, SessionLibrarySchema } from "@shared/library";
import { ConversationSchema } from "@shared/talk";
import { SessionToolsSchema } from "@shared/study-tools";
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

const DB_NAME = "rewise";
const DB_VERSION = 5;

/** One repository for everything the phone keeps. */
export type LocalRepository = StudyRepository & MemoryRepository & LibraryRepository & TalkRepository & StudyToolsRepository;

interface StoredSegment extends Segment {
  sessionId: string;
}
interface StoredReport {
  sessionId: string;
  savedAt: number;
  report: Report;
}
interface StoredMemory extends Memory {
  owner: string;
}

const wrap = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });

const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });

function open(factory: IDBFactory, name: string, onClose: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(name, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      if (ev.oldVersion < 1) {
        db.createObjectStore("sessions", { keyPath: "id" });
        db.createObjectStore("segments", { keyPath: ["sessionId", "id"] }).createIndex("sessionId", "sessionId");
        db.createObjectStore("reports", { keyPath: "sessionId" }).createIndex("savedAt", "savedAt");
        db.createObjectStore("settings");
      }
      if (ev.oldVersion < 2) {
        db.createObjectStore("memories", { keyPath: "id" }).createIndex("owner", "owner");
        db.createObjectStore("memory-prefs");
      }
      if (ev.oldVersion < 3) {
        db.createObjectStore("library");
      }
      if (ev.oldVersion < 4) {
        db.createObjectStore("conversations", { keyPath: "sessionId" });
      }
      if (ev.oldVersion < 5) {
        db.createObjectStore("tools", { keyPath: "sessionId" });
      }
      // Future versions: add `if (ev.oldVersion < 6) { ... }` blocks here.
    };
    // Another tab is holding an older connection open; it closes on versionchange (below), so
    // the open simply stays pending until then.
    req.onblocked = () => undefined;
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        onClose();
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error("Could not open IndexedDB"));
  });
}

/**
 * Settings saved before a student could pick several languages kept one, `speakingLanguage` (a language, or
 * "hinglish" for the mix): it becomes the list. The old field is dropped once read.
 */
function withLanguages(stored: Settings & { speakingLanguage?: unknown }): Settings {
  const { speakingLanguage, ...rest } = stored;
  if (speakingLanguage === undefined) return rest;
  return { ...rest, speakingLanguages: rest.speakingLanguages.length ? rest.speakingLanguages : languagesFromLegacy(speakingLanguage) };
}

export function createIdbRepository(factory: IDBFactory = indexedDB, name: string = DB_NAME): LocalRepository {
  let dbPromise: Promise<IDBDatabase> | null = null;
  const db = (): Promise<IDBDatabase> => {
    if (!dbPromise) {
      const attempt = open(factory, name, () => {
        if (dbPromise === attempt) dbPromise = null;
      });
      dbPromise = attempt;
      // Never cache a rejected open: the next call tries again.
      attempt.catch(() => {
        if (dbPromise === attempt) dbPromise = null;
      });
    }
    return dbPromise;
  };
  let lastSavedAt = 0;

  const getAllSessions = async (): Promise<SessionRecord[]> => {
    const d = await db();
    return wrap(d.transaction("sessions").objectStore("sessions").getAll() as IDBRequest<SessionRecord[]>);
  };

  return {
    async createSession(record) {
      const d = await db();
      const tx = d.transaction("sessions", "readwrite");
      tx.objectStore("sessions").put(record);
      await done(tx);
    },

    async appendSegment(sessionId, segment) {
      const d = await db();
      const tx = d.transaction("segments", "readwrite");
      tx.objectStore("segments").put({ ...segment, sessionId } satisfies StoredSegment);
      await done(tx);
    },

    async updateSession(id, patch) {
      const d = await db();
      const tx = d.transaction("sessions", "readwrite");
      const store = tx.objectStore("sessions");
      const existing = (await wrap(store.get(id))) as SessionRecord | undefined;
      if (!existing) {
        tx.abort();
        await done(tx).catch(() => undefined);
        throw new Error(`Session not found: ${id}`);
      }
      store.put({ ...existing, ...patch, id });
      await done(tx);
    },

    async getSession(id) {
      const d = await db();
      return ((await wrap(d.transaction("sessions").objectStore("sessions").get(id))) as SessionRecord | undefined) ?? null;
    },

    async listSessions() {
      return (await getAllSessions()).sort((a, b) => b.startedAt - a.startedAt);
    },

    async getSegments(sessionId) {
      const d = await db();
      const rows = (await wrap(
        d.transaction("segments").objectStore("segments").index("sessionId").getAll(sessionId),
      )) as StoredSegment[];
      return rows
        .sort((a, b) => a.seq - b.seq)
        .map((row) => {
          const { sessionId: _omit, ...segment } = row;
          void _omit;
          return segment;
        });
    },

    async saveReport(report) {
      const d = await db();
      const tx = d.transaction(["reports", "sessions"], "readwrite");
      const sessions = tx.objectStore("sessions");
      const existing = (await wrap(sessions.get(report.sessionId))) as SessionRecord | undefined;
      // A report for a session that is gone (deleted mid-analysis) is dropped, never orphaned.
      if (existing) {
        lastSavedAt = Math.max(Date.now(), lastSavedAt + 1);
        tx.objectStore("reports").put({ sessionId: report.sessionId, savedAt: lastSavedAt, report } satisfies StoredReport);
        const title = report.topics.slice(0, 3).map((t) => t.title).join(", ");
        sessions.put({ ...existing, status: "analysed", title: title || null });
      }
      await done(tx);
    },

    async getReport(sessionId) {
      const d = await db();
      const row = (await wrap(d.transaction("reports").objectStore("reports").get(sessionId))) as StoredReport | undefined;
      return row?.report ?? null;
    },

    async getLatestReport() {
      const d = await db();
      const cursor = await wrap(d.transaction("reports").objectStore("reports").index("savedAt").openCursor(null, "prev"));
      return (cursor?.value as StoredReport | undefined)?.report ?? null;
    },

    async findOrphans() {
      return (await getAllSessions()).filter((s) => s.status === "recording").sort((a, b) => b.startedAt - a.startedAt);
    },

    async listPendingAnalysis() {
      return (await getAllSessions()).filter((s) => s.status === "pending-analysis").sort((a, b) => a.startedAt - b.startedAt);
    },

    async deleteSession(id) {
      const d = await db();
      const tx = d.transaction(["sessions", "segments", "reports", "conversations", "tools"], "readwrite");
      tx.objectStore("sessions").delete(id);
      tx.objectStore("reports").delete(id);
      tx.objectStore("conversations").delete(id);
      tx.objectStore("tools").delete(id);
      const rows = (await wrap(tx.objectStore("segments").index("sessionId").getAll(id))) as StoredSegment[];
      for (const row of rows) tx.objectStore("segments").delete([row.sessionId, row.id]);
      await done(tx);
    },

    async getSettings() {
      const d = await db();
      const stored = (await wrap(d.transaction("settings").objectStore("settings").get("settings"))) as
        | (Partial<Settings> & { speakingLanguage?: unknown })
        | undefined;
      return withLanguages({ ...DEFAULT_SETTINGS, ...stored });
    },

    async saveSettings(patch) {
      const d = await db();
      // strict durability: the class choice must survive a reload (or a killed tab) right after Save.
      const tx = d.transaction("settings", "readwrite", { durability: "strict" });
      const store = tx.objectStore("settings");
      const existing = (await wrap(store.get("settings"))) as (Partial<Settings> & { speakingLanguage?: unknown }) | undefined;
      // The stored copy is brought up to date first, so a patch's own list (even an empty one) always wins.
      store.put({ ...withLanguages({ ...DEFAULT_SETTINGS, ...existing }), ...patch }, "settings");
      await done(tx);
    },

    async listMemories(owner) {
      const d = await db();
      const rows = (await wrap(d.transaction("memories").objectStore("memories").index("owner").getAll(owner))) as StoredMemory[];
      return rows
        .map(({ owner: _omit, ...memory }) => {
          void _omit;
          return memory;
        })
        .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    },

    async writeMemories(owner, change) {
      const d = await db();
      const tx = d.transaction("memories", "readwrite", { durability: "strict" });
      const store = tx.objectStore("memories");
      for (const id of change.remove) {
        // Only this owner's row: an id never reaches into another owner's notes.
        const row = (await wrap(store.get(id))) as StoredMemory | undefined;
        if (row?.owner === owner) store.delete(id);
      }
      for (const memory of change.put) store.put({ ...memory, owner } satisfies StoredMemory);
      await done(tx);
    },

    async clearMemories(owner) {
      const d = await db();
      const tx = d.transaction("memories", "readwrite", { durability: "strict" });
      const store = tx.objectStore("memories");
      const keys = await wrap(store.index("owner").getAllKeys(owner));
      for (const key of keys) store.delete(key);
      await done(tx);
    },

    async getMemoryPrefs(owner) {
      const d = await db();
      const stored = (await wrap(d.transaction("memory-prefs").objectStore("memory-prefs").get(owner))) as Partial<MemoryPrefs> | undefined;
      return { ...DEFAULT_MEMORY_PREFS, ...stored };
    },

    async saveMemoryPrefs(owner, patch) {
      const d = await db();
      const tx = d.transaction("memory-prefs", "readwrite", { durability: "strict" });
      const store = tx.objectStore("memory-prefs");
      const existing = (await wrap(store.get(owner))) as Partial<MemoryPrefs> | undefined;
      store.put({ ...DEFAULT_MEMORY_PREFS, ...existing, ...patch }, owner);
      await done(tx);
    },

    async getLibrary(owner) {
      const d = await db();
      const stored: unknown = await wrap(d.transaction("library").objectStore("library").get(owner));
      // A copy that no longer matches the contract (written by a future version, or damaged) is not trusted.
      const parsed = SessionLibrarySchema.safeParse(stored);
      return parsed.success ? parsed.data : EMPTY_LIBRARY;
    },

    async saveLibrary(owner, library) {
      const d = await db();
      const tx = d.transaction("library", "readwrite", { durability: "strict" });
      tx.objectStore("library").put(library, owner);
      await done(tx);
    },

    async getConversation(sessionId) {
      const d = await db();
      const stored: unknown = await wrap(d.transaction("conversations").objectStore("conversations").get(sessionId));
      if (stored === undefined) return null;
      // A copy that no longer matches the contract (a future version's, or damaged) is not trusted.
      const parsed = ConversationSchema.safeParse(stored);
      return parsed.success ? parsed.data : null;
    },

    async saveConversation(conversation) {
      const next = ConversationSchema.parse(conversation);
      const d = await db();
      const tx = d.transaction(["sessions", "conversations"], "readwrite");
      // Only beside its session: a conversation saved after its session was deleted would never be deleted itself.
      const session = await wrap(tx.objectStore("sessions").get(next.sessionId));
      if (session === undefined) {
        tx.abort();
        await done(tx).catch(() => undefined);
        return;
      }
      const stored = ConversationSchema.safeParse(await wrap(tx.objectStore("conversations").get(next.sessionId)));
      const learnedUntil = Math.max(stored.success ? (stored.data.learnedUntil ?? 0) : 0, next.learnedUntil ?? 0);
      if (learnedUntil > 0) next.learnedUntil = learnedUntil;
      tx.objectStore("conversations").put(next);
      await done(tx);
    },

    async getTools(sessionId) {
      const d = await db();
      const stored: unknown = await wrap(d.transaction("tools").objectStore("tools").get(sessionId));
      if (stored === undefined) return null;
      const parsed = SessionToolsSchema.safeParse(stored);
      return parsed.success ? parsed.data : null;
    },

    async saveTools(tools) {
      const next = SessionToolsSchema.parse(tools);
      const d = await db();
      const tx = d.transaction(["sessions", "tools"], "readwrite");
      // Only beside its session: tools saved after their session was deleted would never be deleted themselves.
      if ((await wrap(tx.objectStore("sessions").get(next.sessionId))) === undefined) {
        tx.abort();
        await done(tx).catch(() => undefined);
        return;
      }
      tx.objectStore("tools").put(next);
      await done(tx);
    },

    async markLearned(sessionId, until) {
      const d = await db();
      const tx = d.transaction("conversations", "readwrite");
      const stored = ConversationSchema.safeParse(await wrap(tx.objectStore("conversations").get(sessionId)));
      if (stored.success && until > (stored.data.learnedUntil ?? 0)) {
        tx.objectStore("conversations").put({ ...stored.data, learnedUntil: until });
      }
      await done(tx);
    },
  };
}
