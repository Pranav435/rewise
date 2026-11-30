import { describe, expect, it, vi } from "vitest";
import { EMPTY_LIBRARY, LibraryError, type SessionLibrary } from "@shared/library";
import type { LibraryRepository } from "@shared/storage";
import { createLibraryEngine } from "./library";

function memoryRepo(initial: Record<string, SessionLibrary> = {}) {
  const kept = new Map(Object.entries(initial));
  const saves: SessionLibrary[] = [];
  let failNext = false;
  const repo: LibraryRepository = {
    getLibrary: async (owner) => kept.get(owner) ?? EMPTY_LIBRARY,
    saveLibrary: async (owner, library) => {
      if (failNext) {
        failNext = false;
        throw new Error("disk full");
      }
      saves.push(library);
      kept.set(owner, library);
    },
  };
  return { repo, kept, saves, failNextSave: () => (failNext = true) };
}

function setup(over: { keepNothing?: boolean; initial?: Record<string, SessionLibrary> } = {}) {
  const store = memoryRepo(over.initial);
  let t = 100;
  let n = 0;
  const engine = createLibraryEngine({
    repo: store.repo,
    owner: "user:a",
    keepNothing: over.keepNothing ?? false,
    now: () => t,
    randomId: () => `id-${++n}`,
    log: () => undefined,
  });
  return { engine, store, tick: (ms: number) => (t += ms) };
}

describe("library engine", () => {
  it("reads the owner's library at start and saves each change", async () => {
    const mine: SessionLibrary = { ...EMPTY_LIBRARY, categories: [{ id: "c1", name: "Physics", createdAt: 1 }], updatedAt: 1 };
    const { engine, store } = setup({ initial: { "user:a": mine, "user:b": { ...mine, categories: [] } } });
    expect(engine.get().loaded).toBe(false);
    await engine.ready;
    expect(engine.get()).toEqual({ loaded: true, library: mine });

    const chemistry = await engine.addCategory("Chemistry");
    expect(chemistry).toEqual({ id: "id-1", name: "Chemistry", createdAt: 100 });
    await engine.move("s1", chemistry.id);
    await engine.setPinned("s1", true);
    await engine.rename("s1", "Before the test");
    expect(store.kept.get("user:a")).toEqual(engine.get().library);
    expect(engine.get().library).toMatchObject({ placements: { s1: "id-1" }, pinned: { s1: expect.any(Number) }, names: { s1: "Before the test" } });
  });

  it("updatedAt only grows, even for changes in the same millisecond", async () => {
    const { engine } = setup();
    await engine.setPinned("s1", true);
    const first = engine.get().library.updatedAt;
    await engine.setPinned("s2", true);
    expect(engine.get().library.updatedAt).toBeGreaterThan(first);
  });

  it("a change that changes nothing saves nothing and notifies no one", async () => {
    const { engine, store } = setup();
    await engine.ready;
    const listener = vi.fn();
    engine.subscribe(listener);
    await engine.move("s1", null);
    await engine.setPinned("s1", false);
    await engine.rename("s1", "  ");
    expect(store.saves).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
  });

  it("a refused change rejects with the student's message and leaves the library as it was", async () => {
    const { engine } = setup();
    await engine.addCategory("Physics");
    const before = engine.get();
    await expect(engine.addCategory("physics")).rejects.toThrow("You already have a category called “physics”.");
    await expect(engine.addCategory("physics")).rejects.toBeInstanceOf(LibraryError);
    expect(engine.get()).toBe(before);
  });

  it("a save that fails is undone and says so; the next change still works", async () => {
    const { engine, store } = setup();
    await engine.ready;
    store.failNextSave();
    await expect(engine.setPinned("s1", true)).rejects.toThrow("Rewise couldn't save that. Try again.");
    expect(engine.get().library.pinned).toEqual({});
    await engine.setPinned("s2", true);
    expect(Object.keys(engine.get().library.pinned)).toEqual(["s2"]);
  });

  it("changes apply one after another to the newest copy", async () => {
    const { engine } = setup();
    const physics = engine.addCategory("Physics");
    const moved = physics.then((c) => engine.move("s1", c.id));
    const pinned = engine.setPinned("s1", true);
    await Promise.all([moved, pinned]);
    expect(engine.get().library).toMatchObject({ placements: { s1: "id-1" }, pinned: { s1: expect.any(Number) } });
  });

  it("forgetting a deleted session drops it and never rejects", async () => {
    const { engine, store } = setup();
    await engine.setPinned("s1", true);
    await engine.rename("s1", "Mine");
    store.failNextSave();
    await expect(engine.forgetSession("s1")).resolves.toBeUndefined();
    await engine.forgetSession("s1");
    expect(engine.get().library).toMatchObject({ pinned: {}, names: {} });
  });

  it("without an account, nothing is read or saved; changes last for the visit", async () => {
    const { engine, store } = setup({ keepNothing: true, initial: { "user:a": { ...EMPTY_LIBRARY, pinned: { old: 1 }, updatedAt: 1 } } });
    await engine.ready;
    expect(engine.get().library).toEqual(EMPTY_LIBRARY);
    await engine.addCategory("Physics");
    expect(engine.get().library.categories).toHaveLength(1);
    expect(store.saves).toEqual([]);
  });
});
