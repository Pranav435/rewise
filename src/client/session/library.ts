/**
 * The session library as the app sees it (contract: src/shared/library.ts; logic: src/core/library.ts): a snapshot the
 * UI subscribes to, and the student's changes, applied one at a time to the newest copy and saved on the phone (and,
 * signed in, sent to the account: src/client/account/library-sync.ts). Without an account nothing is kept: changes
 * last for the visit, like the sessions they organise.
 */
import {
  addCategory,
  deleteCategory,
  findCategory,
  forgetSession,
  moveSession,
  renameCategory,
  renameSession,
  setPinned,
} from "../../core/library";
import { EMPTY_LIBRARY, LibraryError, type Category, type LibrarySnapshot, type SessionLibrary } from "@shared/library";
import type { LibraryRepository } from "@shared/storage";

export interface LibraryEngineDeps {
  repo: LibraryRepository;
  /** Whose library this is (src/client/account/store.ts ownerFor). */
  owner: string;
  /** Without an account: read nothing, save nothing. */
  keepNothing: boolean;
  now(): number;
  randomId(): string;
  log(message: string, error?: unknown): void;
}

export interface LibraryEngine {
  get(): LibrarySnapshot;
  subscribe(listener: () => void): () => void;
  addCategory(name: string): Promise<Category>;
  renameCategory(id: string, name: string): Promise<void>;
  deleteCategory(id: string): Promise<void>;
  move(sessionId: string, categoryId: string | null): Promise<void>;
  setPinned(sessionId: string, pinned: boolean): Promise<void>;
  rename(sessionId: string, name: string | null): Promise<void>;
  /** After a session is deleted: drops its place, pin and name. Never rejects. */
  forgetSession(sessionId: string): Promise<void>;
  /** Resolves once the phone's copy has been read. */
  ready: Promise<void>;
}

const SAVE_FAILED = "Rewise couldn't save that. Try again.";

export function createLibraryEngine(deps: LibraryEngineDeps): LibraryEngine {
  let snap: LibrarySnapshot = { loaded: false, library: EMPTY_LIBRARY };
  const listeners = new Set<() => void>();
  const set = (next: LibrarySnapshot) => {
    snap = next;
    for (const l of [...listeners]) l();
  };

  const ready = (async () => {
    let library = EMPTY_LIBRARY;
    if (!deps.keepNothing) {
      try {
        library = await deps.repo.getLibrary(deps.owner);
      } catch (e) {
        deps.log("could not read the library", e);
      }
    }
    set({ loaded: true, library });
  })();

  /** Each change waits for the one before, so it always applies to the newest copy. */
  let chain: Promise<unknown> = ready;
  function change(apply: (library: SessionLibrary, now: number) => SessionLibrary): Promise<SessionLibrary> {
    const run = chain.then(async () => {
      const before = snap.library;
      // updatedAt only ever grows, even when two changes land in the same millisecond.
      const next = apply(before, Math.max(deps.now(), before.updatedAt + 1));
      if (next === before) return before;
      set({ loaded: true, library: next });
      if (deps.keepNothing) return next;
      try {
        await deps.repo.saveLibrary(deps.owner, next);
      } catch (e) {
        deps.log("could not save the library", e);
        if (snap.library === next) set({ loaded: true, library: before });
        throw new LibraryError(SAVE_FAILED);
      }
      return next;
    });
    chain = run.catch(() => undefined);
    return run;
  }

  return {
    get: () => snap,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ready,
    async addCategory(name) {
      const id = deps.randomId();
      const library = await change((lib, now) => addCategory(lib, { id, name, now }));
      return findCategory(library, id)!;
    },
    async renameCategory(id, name) {
      await change((lib, now) => renameCategory(lib, id, name, now));
    },
    async deleteCategory(id) {
      await change((lib, now) => deleteCategory(lib, id, now));
    },
    async move(sessionId, categoryId) {
      await change((lib, now) => moveSession(lib, sessionId, categoryId, now));
    },
    async setPinned(sessionId, pinned) {
      await change((lib, now) => setPinned(lib, sessionId, pinned, now));
    },
    async rename(sessionId, name) {
      await change((lib, now) => renameSession(lib, sessionId, name, now));
    },
    async forgetSession(sessionId) {
      await change((lib, now) => forgetSession(lib, sessionId, now)).catch(() => undefined);
    },
  };
}
