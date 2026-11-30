import { describe, expect, it } from "vitest";
import { CATEGORY_NAME_MAX, EMPTY_LIBRARY, LibraryError, MAX_CATEGORIES, SESSION_NAME_MAX, SessionLibrarySchema, type SessionLibrary } from "@shared/library";
import {
  addCategory,
  categoryOf,
  checkCategoryName,
  cleanName,
  deleteCategory,
  forgetSession,
  groupSessions,
  moveSession,
  renameCategory,
  renameSession,
  setPinned,
} from "./library";

const withCategories = (...names: string[]): SessionLibrary =>
  names.reduce((lib, name, i) => addCategory(lib, { id: `c${i + 1}`, name, now: i + 1 }), EMPTY_LIBRARY);

const thrown = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LibraryError);
    return (e as Error).message;
  }
  throw new Error("expected a LibraryError");
};

describe("category names", () => {
  it("are trimmed and their inner spaces collapsed", () => {
    expect(cleanName("  Class   10  physics ")).toBe("Class 10 physics");
    expect(addCategory(EMPTY_LIBRARY, { id: "c1", name: "  Physics  ", now: 5 }).categories).toEqual([{ id: "c1", name: "Physics", createdAt: 5 }]);
  });

  it("must not be empty, too long, or another category's name in any case", () => {
    const lib = withCategories("Physics");
    expect(thrown(() => checkCategoryName(lib, "   "))).toBe("Give the category a name.");
    expect(thrown(() => checkCategoryName(lib, "x".repeat(CATEGORY_NAME_MAX + 1)))).toBe(`Use at most ${CATEGORY_NAME_MAX} characters.`);
    expect(thrown(() => checkCategoryName(lib, " physics"))).toBe("You already have a category called “physics”.");
    expect(checkCategoryName(lib, "Physics", "c1")).toBe("Physics"); // renaming a category to its own name
    expect(checkCategoryName(lib, "Chemistry")).toBe("Chemistry");
  });

  it("work in any script", () => {
    const lib = addCategory(EMPTY_LIBRARY, { id: "c1", name: "भौतिक विज्ञान", now: 1 });
    expect(lib.categories[0]!.name).toBe("भौतिक विज्ञान");
    expect(thrown(() => checkCategoryName(lib, "भौतिक  विज्ञान"))).toMatch(/already have/);
  });

  it("stop at the category limit", () => {
    let lib = EMPTY_LIBRARY;
    for (let i = 0; i < MAX_CATEGORIES; i++) lib = addCategory(lib, { id: `c${i}`, name: `Subject ${i}`, now: i });
    expect(thrown(() => addCategory(lib, { id: "one-more", name: "One more", now: 99 }))).toBe(`You can have up to ${MAX_CATEGORIES} categories.`);
  });
});

describe("changes", () => {
  it("rename a category; the same name changes nothing", () => {
    const lib = withCategories("Physics", "Chemistry");
    const renamed = renameCategory(lib, "c1", "Physics (Class 10)", 9);
    expect(renamed.categories.map((c) => c.name)).toEqual(["Physics (Class 10)", "Chemistry"]);
    expect(renamed.updatedAt).toBe(9);
    expect(renameCategory(lib, "c1", "Physics ", 9)).toBe(lib);
    expect(thrown(() => renameCategory(lib, "c2", "PHYSICS", 9))).toMatch(/already have/);
    expect(thrown(() => renameCategory(lib, "gone", "X", 9))).toBe("That category is gone.");
  });

  it("deleting a category leaves its sessions uncategorised and deletes no session", () => {
    let lib = withCategories("Physics", "Chemistry");
    lib = moveSession(lib, "s1", "c1", 10);
    lib = moveSession(lib, "s2", "c2", 11);
    lib = setPinned(lib, "s1", true, 12);
    const after = deleteCategory(lib, "c1", 13);
    expect(after.categories.map((c) => c.id)).toEqual(["c2"]);
    expect(after.placements).toEqual({ s2: "c2" });
    expect(after.pinned).toEqual({ s1: 12 });
    expect(categoryOf(after, "s1")).toBeNull();
    expect(deleteCategory(after, "c1", 14)).toBe(after);
  });

  it("move a session into a category, between categories, and out of any", () => {
    let lib = withCategories("Physics", "Chemistry");
    lib = moveSession(lib, "s1", "c1", 10);
    expect(categoryOf(lib, "s1")?.name).toBe("Physics");
    lib = moveSession(lib, "s1", "c2", 11);
    expect(categoryOf(lib, "s1")?.name).toBe("Chemistry");
    expect(moveSession(lib, "s1", "c2", 12)).toBe(lib);
    lib = moveSession(lib, "s1", null, 13);
    expect(lib.placements).toEqual({});
    expect(thrown(() => moveSession(lib, "s1", "gone", 14))).toBe("That category is gone.");
  });

  it("pin and unpin; pinning twice keeps the first time", () => {
    let lib = setPinned(EMPTY_LIBRARY, "s1", true, 10);
    expect(lib.pinned).toEqual({ s1: 10 });
    expect(setPinned(lib, "s1", true, 20)).toBe(lib);
    lib = setPinned(lib, "s1", false, 30);
    expect(lib.pinned).toEqual({});
    expect(lib.updatedAt).toBe(30);
  });

  it("a session's own name replaces Rewise's; blank goes back to Rewise's", () => {
    let lib = renameSession(EMPTY_LIBRARY, "s1", "  Revision   before the test ", 10);
    expect(lib.names).toEqual({ s1: "Revision before the test" });
    expect(renameSession(lib, "s1", "Revision before the test", 11)).toBe(lib);
    expect(thrown(() => renameSession(lib, "s1", "x".repeat(SESSION_NAME_MAX + 1), 12))).toBe(`Use at most ${SESSION_NAME_MAX} characters.`);
    lib = renameSession(lib, "s1", "   ", 13);
    expect(lib.names).toEqual({});
    expect(renameSession(lib, "s2", null, 14)).toBe(lib);
  });

  it("forgetting a deleted session drops its place, pin and name only", () => {
    let lib = withCategories("Physics");
    lib = moveSession(lib, "s1", "c1", 10);
    lib = moveSession(lib, "s2", "c1", 10);
    lib = setPinned(lib, "s1", true, 11);
    lib = renameSession(lib, "s1", "Mine", 12);
    const after = forgetSession(lib, "s1", 13);
    expect(after).toMatchObject({ placements: { s2: "c1" }, pinned: {}, names: {}, updatedAt: 13 });
    expect(after.categories).toHaveLength(1);
    expect(forgetSession(after, "s1", 14)).toBe(after);
  });

  it("every result still matches the sync contract", () => {
    let lib = withCategories("Physics", "Chemistry");
    lib = moveSession(lib, "s1", "c1", 10);
    lib = setPinned(lib, "s2", true, 11);
    lib = renameSession(lib, "s3", "Named", 12);
    expect(SessionLibrarySchema.parse(lib)).toEqual(lib);
  });
});

describe("grouping", () => {
  const s = (id: string) => ({ id });
  const newestFirst = ["s1", "s2", "s3", "s4", "s5"].map(s);

  it("without categories or pins, one group holds every session in the order given", () => {
    expect(groupSessions(newestFirst, EMPTY_LIBRARY)).toEqual({ pinned: [], groups: [{ category: null, sessions: newestFirst }] });
  });

  it("categories in the student's order, empty ones too, then the uncategorised; pinned only at the top", () => {
    let lib = withCategories("Physics", "Chemistry", "Biology");
    lib = moveSession(lib, "s1", "c2", 10);
    lib = moveSession(lib, "s3", "c1", 10);
    lib = moveSession(lib, "s4", "c2", 10);
    lib = setPinned(lib, "s4", true, 20);
    lib = setPinned(lib, "s5", true, 30);
    const grouped = groupSessions(newestFirst, lib);
    expect(grouped.pinned.map((x) => x.id)).toEqual(["s5", "s4"]); // most recently pinned first
    expect(grouped.groups.map((g) => [g.category?.name ?? null, g.sessions.map((x) => x.id)])).toEqual([
      ["Physics", ["s3"]],
      ["Chemistry", ["s1"]],
      ["Biology", []],
      [null, ["s2"]],
    ]);
  });

  it("a placement under a category that is gone counts as uncategorised; ids not listed are ignored", () => {
    const lib: SessionLibrary = { ...withCategories("Physics"), placements: { s1: "deleted-elsewhere" }, pinned: { "not-here": 5 } };
    const grouped = groupSessions(newestFirst, lib);
    expect(grouped.pinned).toEqual([]);
    expect(grouped.groups.at(-1)!.sessions.map((x) => x.id)).toEqual(["s1", "s2", "s3", "s4", "s5"]);
  });
});
