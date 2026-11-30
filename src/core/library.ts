/**
 * Session library logic, pure (contract: src/shared/library.ts). Every change returns a new document (or the same one
 * when nothing changes) or throws a LibraryError whose message can be shown to the student as it is.
 */
import {
  CATEGORY_NAME_MAX,
  LibraryError,
  MAX_CATEGORIES,
  SESSION_NAME_MAX,
  type Category,
  type SessionLibrary,
} from "@shared/library";

/** Collapses runs of spaces and trims, so "  Physics  " and "Physics" are the same name. */
export function cleanName(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/** Same letters, ignoring case: "physics" and "Physics" are one name. */
const sameName = (a: string, b: string): boolean => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

/** A cleaned, valid, unused category name, or a LibraryError saying what is wrong with it. */
export function checkCategoryName(library: SessionLibrary, raw: string, exceptId?: string): string {
  const name = cleanName(raw);
  if (!name) throw new LibraryError("Give the category a name.");
  if (name.length > CATEGORY_NAME_MAX) throw new LibraryError(`Use at most ${CATEGORY_NAME_MAX} characters.`);
  if (library.categories.some((c) => c.id !== exceptId && sameName(c.name, name)))
    throw new LibraryError(`You already have a category called “${name}”.`);
  return name;
}

export function findCategory(library: SessionLibrary, id: string | null | undefined): Category | null {
  return id ? (library.categories.find((c) => c.id === id) ?? null) : null;
}

/** The category a session is in, or null for uncategorised (also when its category was deleted). */
export function categoryOf(library: SessionLibrary, sessionId: string): Category | null {
  return findCategory(library, library.placements[sessionId]);
}

export function addCategory(library: SessionLibrary, input: { id: string; name: string; now: number }): SessionLibrary {
  if (library.categories.length >= MAX_CATEGORIES) throw new LibraryError(`You can have up to ${MAX_CATEGORIES} categories.`);
  const name = checkCategoryName(library, input.name);
  return { ...library, categories: [...library.categories, { id: input.id, name, createdAt: input.now }], updatedAt: input.now };
}

export function renameCategory(library: SessionLibrary, id: string, raw: string, now: number): SessionLibrary {
  const current = findCategory(library, id);
  if (!current) throw new LibraryError("That category is gone.");
  const name = checkCategoryName(library, raw, id);
  if (name === current.name) return library;
  return { ...library, categories: library.categories.map((c) => (c.id === id ? { ...c, name } : c)), updatedAt: now };
}

/** Removes the category. Its sessions become uncategorised; no session is deleted. */
export function deleteCategory(library: SessionLibrary, id: string, now: number): SessionLibrary {
  if (!findCategory(library, id)) return library;
  const placements = Object.fromEntries(Object.entries(library.placements).filter(([, categoryId]) => categoryId !== id));
  return { ...library, categories: library.categories.filter((c) => c.id !== id), placements, updatedAt: now };
}

/** Puts the session in a category, or (null) takes it out of any. */
export function moveSession(library: SessionLibrary, sessionId: string, categoryId: string | null, now: number): SessionLibrary {
  if (categoryId !== null && !findCategory(library, categoryId)) throw new LibraryError("That category is gone.");
  if ((categoryOf(library, sessionId)?.id ?? null) === categoryId) return library;
  const placements = { ...library.placements };
  if (categoryId === null) delete placements[sessionId];
  else placements[sessionId] = categoryId;
  return { ...library, placements, updatedAt: now };
}

export function setPinned(library: SessionLibrary, sessionId: string, pinned: boolean, now: number): SessionLibrary {
  if ((sessionId in library.pinned) === pinned) return library;
  const next = { ...library.pinned };
  if (pinned) next[sessionId] = now;
  else delete next[sessionId];
  return { ...library, pinned: next, updatedAt: now };
}

/** Gives the session the student's own name; a blank name (or null) goes back to the one Rewise gave it. */
export function renameSession(library: SessionLibrary, sessionId: string, raw: string | null, now: number): SessionLibrary {
  const name = cleanName(raw ?? "");
  if (name.length > SESSION_NAME_MAX) throw new LibraryError(`Use at most ${SESSION_NAME_MAX} characters.`);
  if ((library.names[sessionId] ?? "") === name) return library;
  const names = { ...library.names };
  if (name) names[sessionId] = name;
  else delete names[sessionId];
  return { ...library, names, updatedAt: now };
}

/** Drops everything kept about a deleted session. */
export function forgetSession(library: SessionLibrary, sessionId: string, now: number): SessionLibrary {
  if (!(sessionId in library.placements) && !(sessionId in library.pinned) && !(sessionId in library.names)) return library;
  const drop = <T>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([id]) => id !== sessionId));
  return { ...library, placements: drop(library.placements), pinned: drop(library.pinned), names: drop(library.names), updatedAt: now };
}

export interface SessionGroup<T> {
  /** null: the sessions in no category ("Uncategorised"). */
  category: Category | null;
  /** Newest first. */
  sessions: T[];
}

export interface GroupedSessions<T> {
  /** Pinned sessions, most recently pinned first. They show here only, not again in their category. */
  pinned: T[];
  /**
   * Each category in the student's order (empty ones too), then the uncategorised sessions last. Without categories,
   * that last group holds every unpinned session.
   */
  groups: SessionGroup<T>[];
}

/** Sorts newest-first sessions into pinned, the student's categories, and the rest. */
export function groupSessions<T extends { id: string }>(sessions: readonly T[], library: SessionLibrary): GroupedSessions<T> {
  const pinned = sessions
    .filter((s) => s.id in library.pinned)
    .sort((a, b) => (library.pinned[b.id] ?? 0) - (library.pinned[a.id] ?? 0));
  const byCategory = new Map<string, T[]>(library.categories.map((c) => [c.id, []]));
  const rest: T[] = [];
  for (const s of sessions) {
    if (s.id in library.pinned) continue;
    const list = byCategory.get(library.placements[s.id] ?? "");
    if (list) list.push(s);
    else rest.push(s);
  }
  return {
    pinned,
    groups: [
      ...library.categories.map((category) => ({ category, sessions: byCategory.get(category.id) ?? [] })),
      { category: null, sessions: rest },
    ],
  };
}
