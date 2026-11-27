import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import type { Report } from "@shared/report";
import type { SessionRecord } from "@shared/storage";
import { createIdbRepository } from "./idb";

const record = (id: string, over: Partial<SessionRecord> = {}): SessionRecord => ({
  id, startedAt: 1000, endedAt: null, durationMs: 0, level: "class-10", status: "recording",
  gaps: [], material: null, doubtCount: 0, title: null, ...over,
});
const report = (sessionId: string, title = "Photosynthesis"): Report => ({
  sessionId, status: "complete", durationMs: 1000, doubts: [], gaps: [],
  topics: [{ id: "t1", title, meter: 0.5, band: 1, keyPoints: [{ id: "k", statement: "s", importance: "core", verdict: "solid", evidence: "e", correction: null, source: "general" }] }],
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
    expect(await repo.getSettings()).toEqual({ level: "class-8", privacyNoteSeen: true, installOfferShown: false });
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
