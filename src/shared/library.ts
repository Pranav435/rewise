/**
 * The session library: how a student organises their sessions. Categories they make and name (by subject, by class,
 * anything), which category each session sits in, which sessions are pinned, and names they gave sessions. Sessions
 * and reports are never changed by any of it. Vocabulary: GLOSSARY.md ("Library", "Category").
 *
 * One document per owner (src/shared/memory.ts owners): kept on the phone (LibraryRepository, src/shared/storage.ts)
 * and, when signed in, synced with the account as a whole, the newer copy winning (src/client/account/library-sync.ts).
 * Changes are pure functions in src/core/library.ts.
 */
import { z } from "zod";

export const CATEGORY_NAME_MAX = 40;
export const SESSION_NAME_MAX = 80;
export const MAX_CATEGORIES = 30;
/** Entries per map. An account keeps at most 2000 reports; this leaves room for sessions kept only on the phone. */
export const MAX_LIBRARY_ENTRIES = 5000;

const Id = z.string().min(1).max(64);
const capped = <T extends z.ZodType>(value: T) =>
  z.record(Id, value).refine((r) => Object.keys(r).length <= MAX_LIBRARY_ENTRIES, "Too many entries");

export const CategorySchema = z.object({
  id: Id,
  name: z.string().trim().min(1).max(CATEGORY_NAME_MAX),
  createdAt: z.number().int(),
});
export type Category = z.infer<typeof CategorySchema>;

export const SessionLibrarySchema = z.object({
  /** In the order the student made them; that is the order they show in. */
  categories: z.array(CategorySchema).max(MAX_CATEGORIES),
  /** Session id to category id. A session not listed (or listed under a category that is gone) is uncategorised. */
  placements: capped(Id),
  /** Session id to when it was pinned (epoch ms). */
  pinned: capped(z.number().int()),
  /** Session id to the name the student gave it, shown instead of the topics Rewise heard. */
  names: capped(z.string().trim().min(1).max(SESSION_NAME_MAX)),
  /** Epoch ms of the last change: the newer copy wins when phone and account differ. */
  updatedAt: z.number().int(),
});
export type SessionLibrary = z.infer<typeof SessionLibrarySchema>;

export const EMPTY_LIBRARY: SessionLibrary = { categories: [], placements: {}, pinned: {}, names: {}, updatedAt: 0 };

/** What the UI reads (controller.library.get()). */
export interface LibrarySnapshot {
  /** False until the phone's copy has been read. */
  loaded: boolean;
  library: SessionLibrary;
}

/** A change the student asked for that cannot be made; the message says why, in words they can act on. */
export class LibraryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LibraryError";
  }
}
