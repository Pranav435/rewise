// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncedMemory } from "@shared/account";
import type { Memory } from "@shared/memory";
import { createIdbRepository } from "../storage/idb";
import type { AccountApi } from "./api";
import { pullMemory, syncedMemories } from "./memory-sync";

const OWNER = "user:u1";
const note = (id: string, text = `Note ${id}`): Memory => ({
  id,
  kind: "speaking",
  text,
  source: "learned",
  sessionIds: ["s1"],
  createdAt: 1,
  updatedAt: 1,
});

let repo: ReturnType<typeof createIdbRepository>;
let pushed: SyncedMemory[];
let remote: SyncedMemory | null;
const api = {
  getMemory: async () => remote,
  putMemory: async (doc: SyncedMemory) => {
    pushed.push(doc);
    return doc;
  },
} as unknown as AccountApi;

beforeEach(() => {
  localStorage.clear();
  repo = createIdbRepository(new IDBFactory(), "sync");
  pushed = [];
  remote = null;
});
afterEach(() => vi.useRealTimers());

describe("memory sync", () => {
  it("at launch, takes the account's notes when newer than this phone's last sync, replacing the phone's", async () => {
    await repo.writeMemories(OWNER, { put: [note("old")], remove: [] });
    remote = { memories: [note("a"), note("b")], prefs: { enabled: false }, updatedAt: 500 };
    await pullMemory(repo, OWNER, api);
    expect((await repo.listMemories(OWNER)).map((m) => m.id).sort()).toEqual(["a", "b"]);
    expect((await repo.getMemoryPrefs(OWNER)).enabled).toBe(false);

    // The same copy again is not newer: the phone's own change since stays.
    await repo.writeMemories(OWNER, { put: [note("c")], remove: [] });
    await pullMemory(repo, OWNER, api);
    expect((await repo.listMemories(OWNER)).map((m) => m.id).sort()).toEqual(["a", "b", "c"]);
  });

  it("a slow account never overwrites a note the student changed while it answered", async () => {
    remote = { memories: [note("a")], prefs: { enabled: true }, updatedAt: 500 };
    let answer!: () => void;
    const slow = { ...api, getMemory: () => new Promise((r) => (answer = () => r(remote))) } as unknown as AccountApi;
    const done = pullMemory(repo, OWNER, slow);
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    await repo.writeMemories(OWNER, { put: [note("mine", "Added just now")], remove: [] });
    answer();
    await done;
    expect((await repo.listMemories(OWNER)).map((m) => m.id)).toEqual(["mine"]);
  });

  it("pushes the whole set shortly after a change, once for a burst, and only for the account's own notes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const synced = syncedMemories(repo, OWNER, api, () => 900);
    await synced.writeMemories(OWNER, { put: [note("a")], remove: [] });
    await synced.saveMemoryPrefs(OWNER, { enabled: true });
    await synced.writeMemories("device", { put: [note("x")], remove: [] });
    expect(pushed).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1600);
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    expect(pushed[0]).toMatchObject({ updatedAt: 900, prefs: { enabled: true } });
    expect(pushed[0]!.memories.map((m) => m.id)).toEqual(["a"]);
    expect(localStorage.getItem(`rewise:memory-synced:${OWNER}`)).toBe("900");
  });
});
