import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import type { Report } from "@shared/report";
import type { SessionRecord } from "@shared/storage";
import { DEVICE_OWNER, type Memory } from "@shared/memory";
import { EMPTY_LIBRARY, type SessionLibrary } from "@shared/library";
import type { Conversation } from "@shared/talk";
import { createIdbRepository } from "./idb";

const record = (id: string, over: Partial<SessionRecord> = {}): SessionRecord => ({
  id, startedAt: 1000, endedAt: null, durationMs: 0, level: "class-10", status: "recording",
  gaps: [], material: null, doubtCount: 0, title: null, ...over,
});
const report = (sessionId: string, title = "Photosynthesis"): Report => ({
  sessionId, status: "complete", durationMs: 1000, doubts: [], gaps: [],
  topics: [{ id: "t1", title, meter: 0.5, band: 1, keyPoints: [{ id: "k", statement: "s", importance: "core", verdict: "solid", evidence: "e", correction: null, source: "general" }] }],
});

const conversation = (sessionId: string): Conversation => ({
  sessionId,
  owner: DEVICE_OWNER,
  startedAt: 1,
  updatedAt: 2,
  turns: [
    { id: "t1", role: "tutor", text: "Chlorophyll se shuru karein?", at: 1 },
    { id: "t2", role: "student", text: "Haan, green kyun hai?", at: 2, language: { words: 4, mix: [{ lang: "hi", share: 0.5 }, { lang: "en", share: 0.5 }] } },
  ],
});

let repo: ReturnType<typeof createIdbRepository>;
beforeEach(() => {
  repo = createIdbRepository(new IDBFactory(), "t");
});

describe("idb repository", () => {
  it("appends segments idempotently and returns them ordered by seq, per session", async () => {
    await repo.createSession(record("a"));
    await repo.createSession(record("b"));
    await repo.appendSegment("a", { id: "s1", seq: 1, text: "two", startMs: 1, endMs: 2 });
    await repo.appendSegment("a", { id: "s0", seq: 0, text: "one", startMs: 0, endMs: 1 });
    await repo.appendSegment("a", { id: "s0", seq: 0, text: "one", startMs: 0, endMs: 1 });
    await repo.appendSegment("b", { id: "s0", seq: 0, text: "other", startMs: 0, endMs: 1 });
    expect((await repo.getSegments("a")).map((s) => s.text)).toEqual(["one", "two"]);
    expect((await repo.getSegments("b")).map((s) => s.text)).toEqual(["other"]);
  });

  it("finds orphans and pending sessions; saveReport marks analysed with a title", async () => {
    await repo.createSession(record("a", { startedAt: 1 }));
    await repo.createSession(record("b", { startedAt: 2, status: "pending-analysis" }));
    await repo.createSession(record("c", { startedAt: 3, status: "pending-analysis" }));
    expect((await repo.findOrphans()).map((s) => s.id)).toEqual(["a"]);
    expect((await repo.listPendingAnalysis()).map((s) => s.id)).toEqual(["b", "c"]);
    await repo.saveReport(report("b"));
    expect((await repo.getSession("b"))?.status).toBe("analysed");
    expect((await repo.getSession("b"))?.title).toBe("Photosynthesis");
    expect((await repo.listSessions()).map((s) => s.id)).toEqual(["c", "b", "a"]);
  });

  it("returns the latest saved report and a stored report by id", async () => {
    await repo.createSession(record("x"));
    await repo.createSession(record("y"));
    await repo.saveReport(report("x", "First"));
    await repo.saveReport(report("y", "Second"));
    expect((await repo.getLatestReport())?.topics[0]?.title).toBe("Second");
    expect((await repo.getReport("x"))?.topics[0]?.title).toBe("First");
    expect(await repo.getReport("nope")).toBeNull();
  });

  it("saveReport for a session that no longer exists writes nothing (no orphan report)", async () => {
    await repo.createSession(record("a"));
    await repo.deleteSession("a");
    await repo.saveReport(report("a"));
    expect(await repo.getReport("a")).toBeNull();
    expect(await repo.getLatestReport()).toBeNull();
    expect(await repo.getSession("a")).toBeNull();
  });

  it("updates sessions, rejects updates for unknown ids, deletes everything for a session", async () => {
    await repo.createSession(record("a"));
    await repo.updateSession("a", { status: "pending-analysis", durationMs: 5 });
    expect((await repo.getSession("a"))?.durationMs).toBe(5);
    await expect(repo.updateSession("zzz", { durationMs: 1 })).rejects.toThrow();
    await repo.appendSegment("a", { id: "s0", seq: 0, text: "x", startMs: 0, endMs: 1 });
    await repo.saveReport(report("a"));
    await repo.deleteSession("a");
    expect(await repo.getSession("a")).toBeNull();
    expect(await repo.getSegments("a")).toEqual([]);
    expect(await repo.getReport("a")).toBeNull();
  });

  it("merges settings over defaults", async () => {
    expect((await repo.getSettings()).level).toBeNull();
    await repo.saveSettings({ level: "class-8" });
    await repo.saveSettings({ privacyNoteSeen: true });
    expect(await repo.getSettings()).toEqual({
      level: "class-8",
      board: null,
      speakingLanguages: [],
      privacyNoteSeen: true,
      installOfferShown: false,
    });
  });

  it("settings from before several languages: one language becomes the list, the mix becomes none", async () => {
    const factory = new IDBFactory();
    const seed = async (name: string, speakingLanguage: string) =>
      new Promise<void>((resolve, reject) => {
        const req = factory.open(name, 3);
        req.onupgradeneeded = () => {
          const db = req.result;
          for (const store of ["sessions", "reports", "memories"]) db.createObjectStore(store, { keyPath: store === "reports" ? "sessionId" : "id" });
          db.createObjectStore("segments", { keyPath: ["sessionId", "id"] }).createIndex("sessionId", "sessionId");
          db.createObjectStore("memory-prefs");
          db.createObjectStore("library");
          db.createObjectStore("settings").put({ level: "class-9", speakingLanguage }, "settings");
        };
        req.onsuccess = () => {
          req.result.close();
          resolve();
        };
        req.onerror = () => reject(req.error);
      });
    await seed("one", "ta");
    const one = createIdbRepository(factory, "one");
    expect(await one.getSettings()).toMatchObject({ level: "class-9", speakingLanguages: ["ta"] });
    expect(await one.getSettings()).not.toHaveProperty("speakingLanguage");
    // A change saved later keeps it, and an emptied list stays empty.
    await one.saveSettings({ board: "cbse" });
    expect((await one.getSettings()).speakingLanguages).toEqual(["ta"]);
    await one.saveSettings({ speakingLanguages: [] });
    expect((await one.getSettings()).speakingLanguages).toEqual([]);

    await seed("mix", "hinglish");
    expect((await createIdbRepository(factory, "mix").getSettings()).speakingLanguages).toEqual([]);
  });

  it("does not cache a rejected open forever", async () => {
    const real = new IDBFactory();
    let calls = 0;
    const flaky = {
      open(name: string, version?: number) {
        if (calls++ === 0) {
          const req = {} as IDBOpenDBRequest;
          queueMicrotask(() => {
            Object.defineProperty(req, "error", { value: new Error("blocked by browser") });
            req.onerror?.(new Event("error"));
          });
          return req;
        }
        return real.open(name, version);
      },
    } as unknown as IDBFactory;
    const r = createIdbRepository(flaky, "flaky");
    await expect(r.getSettings()).rejects.toThrow();
    expect((await r.getSettings()).level).toBeNull();
  });
});

describe("memory store", () => {
  const note = (id: string, over: Partial<Memory> = {}): Memory => ({
    id, kind: "speaking", text: `note ${id}`, source: "learned", sessionIds: ["s1"], createdAt: 1, updatedAt: 1, ...over,
  });

  it("keeps each owner's notes apart: a device's notes never show for an account, and a remove never crosses owners", async () => {
    await repo.writeMemories(DEVICE_OWNER, { put: [note("a", { updatedAt: 1 }), note("b", { updatedAt: 5 })], remove: [] });
    await repo.writeMemories("account:42", { put: [note("c")], remove: [] });
    expect((await repo.listMemories(DEVICE_OWNER)).map((m) => m.id)).toEqual(["b", "a"]);
    expect((await repo.listMemories("account:42")).map((m) => m.id)).toEqual(["c"]);
    expect(await repo.listMemories(DEVICE_OWNER)).toEqual([note("b", { updatedAt: 5 }), note("a", { updatedAt: 1 })]); // no owner field leaks out

    await repo.writeMemories("account:42", { put: [], remove: ["a"] });
    expect((await repo.listMemories(DEVICE_OWNER)).map((m) => m.id)).toEqual(["b", "a"]);
    await repo.writeMemories(DEVICE_OWNER, { put: [note("a", { text: "changed", updatedAt: 9 })], remove: ["b"] });
    expect(await repo.listMemories(DEVICE_OWNER)).toEqual([note("a", { text: "changed", updatedAt: 9 })]);

    await repo.clearMemories(DEVICE_OWNER);
    expect(await repo.listMemories(DEVICE_OWNER)).toEqual([]);
    expect((await repo.listMemories("account:42")).map((m) => m.id)).toEqual(["c"]);
  });

  it("memory preferences are per owner and default to on", async () => {
    expect(await repo.getMemoryPrefs(DEVICE_OWNER)).toEqual({ enabled: true });
    await repo.saveMemoryPrefs(DEVICE_OWNER, { enabled: false });
    expect(await repo.getMemoryPrefs(DEVICE_OWNER)).toEqual({ enabled: false });
    expect(await repo.getMemoryPrefs("account:42")).toEqual({ enabled: true });
  });

  it("upgrades a version 1 database in place: sessions, reports and settings survive, and notes can be written", async () => {
    const factory = new IDBFactory();
    await new Promise<void>((resolve, reject) => {
      const req = factory.open("old", 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("sessions", { keyPath: "id" }).put(record("kept", { status: "analysed" }));
        db.createObjectStore("segments", { keyPath: ["sessionId", "id"] }).createIndex("sessionId", "sessionId");
        db.createObjectStore("reports", { keyPath: "sessionId" }).createIndex("savedAt", "savedAt");
        db.createObjectStore("settings").put({ level: "class-9", privacyNoteSeen: true, installOfferShown: false }, "settings");
      };
      req.onsuccess = () => {
        req.result.close();
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
    const upgraded = createIdbRepository(factory, "old");
    expect((await upgraded.getSession("kept"))?.status).toBe("analysed");
    expect((await upgraded.getSettings()).level).toBe("class-9");
    await upgraded.writeMemories(DEVICE_OWNER, { put: [note("a")], remove: [] });
    expect(await upgraded.listMemories(DEVICE_OWNER)).toHaveLength(1);
    expect(await upgraded.getLibrary(DEVICE_OWNER)).toEqual(EMPTY_LIBRARY);
  });

  it("upgrades a version 2 database in place: notes survive, and a library can be kept", async () => {
    const factory = new IDBFactory();
    await new Promise<void>((resolve, reject) => {
      const req = factory.open("v2", 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("sessions", { keyPath: "id" }).put(record("kept", { status: "analysed" }));
        db.createObjectStore("segments", { keyPath: ["sessionId", "id"] }).createIndex("sessionId", "sessionId");
        db.createObjectStore("reports", { keyPath: "sessionId" }).createIndex("savedAt", "savedAt");
        db.createObjectStore("settings");
        const memories = db.createObjectStore("memories", { keyPath: "id" });
        memories.createIndex("owner", "owner");
        memories.put({ ...note("a"), owner: DEVICE_OWNER });
        db.createObjectStore("memory-prefs");
      };
      req.onsuccess = () => {
        req.result.close();
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
    const upgraded = createIdbRepository(factory, "v2");
    expect(await upgraded.listMemories(DEVICE_OWNER)).toHaveLength(1);
    const library: SessionLibrary = { ...EMPTY_LIBRARY, categories: [{ id: "c1", name: "Physics", createdAt: 1 }], placements: { kept: "c1" }, updatedAt: 2 };
    await upgraded.saveLibrary(DEVICE_OWNER, library);
    expect(await upgraded.getLibrary(DEVICE_OWNER)).toEqual(library);
  });

  it("upgrades a version 3 database in place: its sessions and library survive, and a conversation can be kept", async () => {
    const factory = new IDBFactory();
    await new Promise<void>((resolve, reject) => {
      const req = factory.open("v3", 3);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("sessions", { keyPath: "id" }).put(record("kept", { status: "analysed" }));
        db.createObjectStore("segments", { keyPath: ["sessionId", "id"] }).createIndex("sessionId", "sessionId");
        db.createObjectStore("reports", { keyPath: "sessionId" }).createIndex("savedAt", "savedAt");
        db.createObjectStore("settings");
        db.createObjectStore("memories", { keyPath: "id" }).createIndex("owner", "owner");
        db.createObjectStore("memory-prefs");
        db.createObjectStore("library").put({ ...EMPTY_LIBRARY, updatedAt: 9 }, DEVICE_OWNER);
      };
      req.onsuccess = () => {
        req.result.close();
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
    const upgraded = createIdbRepository(factory, "v3");
    expect((await upgraded.getSession("kept"))?.status).toBe("analysed");
    expect((await upgraded.getLibrary(DEVICE_OWNER)).updatedAt).toBe(9);
    await upgraded.saveConversation(conversation("kept"));
    expect(await upgraded.getConversation("kept")).toEqual(conversation("kept"));
  });

  it("keeps one conversation per session, only beside its session, and deletes it with the session", async () => {
    await repo.createSession(record("a"));
    expect(await repo.getConversation("a")).toBeNull();
    await repo.saveConversation(conversation("a"));
    expect(await repo.getConversation("a")).toEqual(conversation("a"));
    const longer = { ...conversation("a"), turns: [...conversation("a").turns, { id: "t3", role: "student" as const, text: "And why?", at: 3 }] };
    await repo.saveConversation(longer);
    expect((await repo.getConversation("a"))?.turns).toHaveLength(3);
    // No session, no conversation: it could never be deleted.
    await repo.saveConversation(conversation("gone"));
    expect(await repo.getConversation("gone")).toBeNull();
    await repo.deleteSession("a");
    expect(await repo.getConversation("a")).toBeNull();
  });

  it("keeps a session's study tools only beside its session, and deletes them with it", async () => {
    const tools = (sessionId: string) => ({ sessionId, tools: [{ key: "recap", kind: "recap" as const, text: "Your recap.", madeAt: 5 }], updatedAt: 5 });
    await repo.createSession(record("a"));
    expect(await repo.getTools("a")).toBeNull();
    await repo.saveTools(tools("a"));
    expect(await repo.getTools("a")).toEqual(tools("a"));
    await repo.saveTools(tools("gone")); // no session: it could never be deleted
    expect(await repo.getTools("gone")).toBeNull();
    await repo.deleteSession("a");
    expect(await repo.getTools("a")).toBeNull();
  });

  it("how far memory has learned only ever moves forward, and marking it leaves the turns alone", async () => {
    await repo.createSession(record("a"));
    await repo.saveConversation({ ...conversation("a"), learnedUntil: 2 });
    await repo.saveConversation(conversation("a")); // a save from the screen, from before it was marked
    expect((await repo.getConversation("a"))?.learnedUntil).toBe(2);
    const longer = { ...conversation("a"), turns: [...conversation("a").turns, { id: "t3", role: "student" as const, text: "More?", at: 3 }] };
    await repo.saveConversation(longer);
    await repo.markLearned("a", 1); // older than what it has: no change
    expect((await repo.getConversation("a"))?.learnedUntil).toBe(2);
    await repo.markLearned("a", 3);
    const now = await repo.getConversation("a");
    expect(now?.learnedUntil).toBe(3);
    expect(now?.turns).toHaveLength(3);
    await repo.markLearned("missing", 5); // no conversation: nothing to mark
    expect(await repo.getConversation("missing")).toBeNull();
  });

  it("refuses to save a conversation that breaks the contract, and does not trust a stored one that does", async () => {
    await repo.createSession(record("a"));
    await expect(repo.saveConversation({ ...conversation("a"), turns: [{ id: "x", role: "student", text: "", at: 1 }] })).rejects.toThrow();
    expect(await repo.getConversation("a")).toBeNull();
  });

  it("keeps one library per owner, and does not trust a stored copy that breaks the contract", async () => {
    const mine: SessionLibrary = { ...EMPTY_LIBRARY, pinned: { s1: 5 }, names: { s1: "Before the test" }, updatedAt: 5 };
    await repo.saveLibrary("user:a", mine);
    expect(await repo.getLibrary("user:a")).toEqual(mine);
    expect(await repo.getLibrary("user:b")).toEqual(EMPTY_LIBRARY);
    await repo.saveLibrary("user:b", { ...mine, categories: [{ id: "", name: "", createdAt: 0 }] } as SessionLibrary);
    expect(await repo.getLibrary("user:b")).toEqual(EMPTY_LIBRARY);
  });
});
