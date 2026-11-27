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
 */
import type { Report } from "@shared/report";
import type { Segment } from "@shared/segment";
import { DEFAULT_SETTINGS, type SessionRecord, type Settings, type StudyRepository } from "@shared/storage";

const DB_NAME = "rewise";
const DB_VERSION = 1;

interface StoredSegment extends Segment {
  sessionId: string;
}
interface StoredReport {
  sessionId: string;
  savedAt: number;
  report: Report;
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
      // Future versions: add `if (ev.oldVersion < 2) { ... }` blocks here.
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

export function createIdbRepository(factory: IDBFactory = indexedDB, name: string = DB_NAME): StudyRepository {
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
      const tx = d.transaction(["sessions", "segments", "reports"], "readwrite");
      tx.objectStore("sessions").delete(id);
      tx.objectStore("reports").delete(id);
      const rows = (await wrap(tx.objectStore("segments").index("sessionId").getAll(id))) as StoredSegment[];
      for (const row of rows) tx.objectStore("segments").delete([row.sessionId, row.id]);
      await done(tx);
    },

    async getSettings() {
      const d = await db();
      const stored = (await wrap(d.transaction("settings").objectStore("settings").get("settings"))) as Partial<Settings> | undefined;
      return { ...DEFAULT_SETTINGS, ...stored };
    },

    async saveSettings(patch) {
      const d = await db();
      // strict durability: the class choice must survive a reload (or a killed tab) right after Save.
      const tx = d.transaction("settings", "readwrite", { durability: "strict" });
      const store = tx.objectStore("settings");
      const existing = (await wrap(store.get("settings"))) as Partial<Settings> | undefined;
      store.put({ ...DEFAULT_SETTINGS, ...existing, ...patch }, "settings");
      await done(tx);
    },
  };
}
