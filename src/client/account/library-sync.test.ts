// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncedLibrary } from "@shared/account";
import { EMPTY_LIBRARY } from "@shared/library";
import { createIdbRepository } from "../storage/idb";
import { reconcileLibrary, syncedLibrary } from "./library-sync";

const OWNER = "user:u1";
const lib = (updatedAt: number, name = "Physics"): SyncedLibrary => ({
  ...EMPTY_LIBRARY,
  categories: [{ id: "c1", name, createdAt: 1 }],
  updatedAt,
});

let repo: ReturnType<typeof createIdbRepository>;
let pushed: SyncedLibrary[];
let remote: SyncedLibrary | null;
let offline: boolean;
const api = {
  getLibrary: async () => {
    if (offline) throw new Error("offline");
    return remote;
  },
  putLibrary: async (doc: SyncedLibrary) => {
    if (offline) throw new Error("offline");
    pushed.push(doc);
    // The server keeps whichever is newer and answers with it.
    if (!remote || doc.updatedAt >= remote.updatedAt) remote = doc;
    return remote;
  },
};

beforeEach(() => {
  repo = createIdbRepository(new IDBFactory(), "library-sync");
  pushed = [];
  remote = null;
  offline = false;
});
afterEach(() => vi.useRealTimers());

describe("library sync at launch", () => {
  it("takes the account's copy when it is newer", async () => {
    await repo.saveLibrary(OWNER, lib(100, "Old name"));
    remote = lib(500, "Physics");
    await reconcileLibrary(repo, OWNER, api);
    expect(await repo.getLibrary(OWNER)).toEqual(lib(500, "Physics"));
    expect(pushed).toEqual([]);
  });

  it("sends up the phone's copy when it is newer (changed while offline)", async () => {
    remote = lib(100, "Old name");
    await repo.saveLibrary(OWNER, lib(500, "Physics"));
    await reconcileLibrary(repo, OWNER, api);
    expect(pushed).toEqual([lib(500, "Physics")]);
    expect(remote).toEqual(lib(500, "Physics"));
  });

  it("sends nothing when both are the same, or the phone has never organised anything", async () => {
    await reconcileLibrary(repo, OWNER, api); // both empty
    remote = lib(300);
    await repo.saveLibrary(OWNER, lib(300));
    await reconcileLibrary(repo, OWNER, api);
    expect(pushed).toEqual([]);
  });

  it("a slow account never overwrites what the student organised while it answered", async () => {
    await repo.saveLibrary(OWNER, lib(100, "Old name"));
    remote = lib(500, "From the laptop");
    let answer!: () => void;
    const slow = { ...api, getLibrary: () => new Promise<SyncedLibrary | null>((r) => (answer = () => r(remote))) };
    const done = reconcileLibrary(repo, OWNER, slow);
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    await repo.saveLibrary(OWNER, lib(600, "Renamed just now"));
    answer();
    await done;
    expect(await repo.getLibrary(OWNER)).toEqual(lib(600, "Renamed just now"));
  });

  it("offline, the phone's copy stands and nothing throws", async () => {
    offline = true;
    await repo.saveLibrary(OWNER, lib(200));
    await expect(reconcileLibrary(repo, OWNER, api)).resolves.toBeUndefined();
    expect(await repo.getLibrary(OWNER)).toEqual(lib(200));
  });
});

describe("library sync after a change", () => {
  it("sends the whole library shortly after, once for a burst, and only for the account's own", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const synced = syncedLibrary(repo, OWNER, api);
    await synced.saveLibrary(OWNER, lib(10));
    await synced.saveLibrary(OWNER, lib(11));
    await synced.saveLibrary("device", lib(12));
    expect(pushed).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1600);
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    expect(pushed[0]).toEqual(lib(11));
  });

  it("keeps the account's copy when another device changed it later", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    remote = lib(999, "From the laptop");
    const synced = syncedLibrary(repo, OWNER, api);
    await synced.saveLibrary(OWNER, lib(20, "From the phone"));
    await vi.advanceTimersByTimeAsync(1600);
    await vi.waitFor(async () => expect(await repo.getLibrary(OWNER)).toEqual(lib(999, "From the laptop")));
  });
});
