/**
 * A signed-in student's library (how they organise their sessions: src/shared/library.ts) follows their account. The
 * phone stays the working copy; this keeps the account's copy in step. The whole document travels at once and the
 * newer copy wins, both here and on the server (src/server/accounts/routes.ts):
 * - at launch (reconcileLibrary), the account's copy replaces the phone's when it is newer, and the phone's is sent
 *   up when it is newer (changes made offline);
 * - after any change (syncedLibrary), the phone's copy is sent up shortly after.
 */
import type { LibraryRepository } from "@shared/storage";
import type { AccountApi } from "./api";

const PUSH_DELAY_MS = 1500;

type LibraryApi = Pick<AccountApi, "getLibrary" | "putLibrary">;

/** At launch, before the session engine reads the library. Never rejects: offline, the phone's copy stands. */
export async function reconcileLibrary(local: LibraryRepository, owner: string, api: LibraryApi): Promise<void> {
  try {
    const [remote, mine] = await Promise.all([api.getLibrary(), local.getLibrary(owner)]);
    // Launch stops waiting on a slow connection (main.tsx), so the student may have organised something since
    // `mine` was read: the account's copy replaces the phone's only if the phone's is still the one compared.
    const unchanged = async () => (await local.getLibrary(owner)).updatedAt === mine.updatedAt;
    if (remote && remote.updatedAt > mine.updatedAt) {
      if (await unchanged()) await local.saveLibrary(owner, remote);
    } else if (mine.updatedAt > (remote?.updatedAt ?? 0)) {
      const kept = await api.putLibrary(mine);
      if (kept && kept.updatedAt > mine.updatedAt && (await unchanged())) await local.saveLibrary(owner, kept);
    }
  } catch {
    /* offline or server trouble: tried again at the next launch */
  }
}

/** The phone's library repository, with every change of `owner`'s library sent to the account shortly after. */
export function syncedLibrary(local: LibraryRepository, owner: string, api: LibraryApi, delayMs = PUSH_DELAY_MS): LibraryRepository {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const push = async () => {
    timer = null;
    try {
      const mine = await local.getLibrary(owner);
      const kept = await api.putLibrary(mine);
      // Another device changed it later: that copy is kept here too (the app shows it from the next launch).
      if (kept && kept.updatedAt > mine.updatedAt) await local.saveLibrary(owner, kept);
    } catch {
      /* offline: the next change or the next launch sends it */
    }
  };
  return {
    getLibrary: (o) => local.getLibrary(o),
    async saveLibrary(o, library) {
      await local.saveLibrary(o, library);
      if (o !== owner) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void push(), delayMs);
    },
  };
}
