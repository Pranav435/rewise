/**
 * A signed-in student's memory notes follow their account. The phone stays the working copy (src/client/storage);
 * this keeps the account's copy in step: pulled at launch when the account's is newer, pushed shortly after any
 * change. The whole set travels as one document; the newer copy wins (src/server/accounts/routes.ts).
 */
import type { SyncedMemory } from "@shared/account";
import type { MemoryRepository } from "@shared/storage";
import type { AccountApi } from "./api";

const PUSH_DELAY_MS = 1500;
const stampKey = (owner: string) => `rewise:memory-synced:${owner}`;

function readStamp(owner: string): number {
  try {
    return Number(globalThis.localStorage?.getItem(stampKey(owner)) ?? "0") || 0;
  } catch {
    return 0;
  }
}
function writeStamp(owner: string, at: number): void {
  try {
    globalThis.localStorage?.setItem(stampKey(owner), String(at));
  } catch {
    /* storage unavailable */
  }
}

async function applyRemote(local: MemoryRepository, owner: string, remote: SyncedMemory): Promise<void> {
  const mine = await local.listMemories(owner);
  await local.writeMemories(owner, { put: remote.memories, remove: mine.map((m) => m.id).filter((id) => !remote.memories.some((r) => r.id === id)) });
  await local.saveMemoryPrefs(owner, remote.prefs);
  writeStamp(owner, remote.updatedAt);
}

const snapshot = async (local: MemoryRepository, owner: string): Promise<string> =>
  JSON.stringify(await Promise.all([local.listMemories(owner), local.getMemoryPrefs(owner)]));

/** At launch: take the account's notes when they are newer than this phone's last sync. Never rejects. */
export async function pullMemory(local: MemoryRepository, owner: string, api: AccountApi): Promise<void> {
  try {
    const before = await snapshot(local, owner);
    const remote = await api.getMemory();
    // Launch stops waiting on a slow connection (main.tsx): a note the student changed meanwhile is not overwritten
    // (its push sends it up shortly after).
    if (remote && remote.updatedAt > readStamp(owner) && (await snapshot(local, owner)) === before) await applyRemote(local, owner, remote);
  } catch {
    /* offline: the phone's copy stands */
  }
}

/** The phone's memory repository, with every change pushed to the account shortly after. */
export function syncedMemories(local: MemoryRepository, owner: string, api: AccountApi, now: () => number = Date.now): MemoryRepository {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const push = async () => {
    timer = null;
    try {
      const [memories, prefs] = await Promise.all([local.listMemories(owner), local.getMemoryPrefs(owner)]);
      const doc: SyncedMemory = { memories, prefs, updatedAt: now() };
      const kept = await api.putMemory(doc);
      if (kept && kept.updatedAt > doc.updatedAt) await applyRemote(local, owner, kept);
      else writeStamp(owner, doc.updatedAt);
    } catch {
      /* offline: the next change or launch tries again */
    }
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void push(), PUSH_DELAY_MS);
  };
  const isMine = (o: string) => o === owner;
  return {
    listMemories: (o) => local.listMemories(o),
    getMemoryPrefs: (o) => local.getMemoryPrefs(o),
    async writeMemories(o, change) {
      await local.writeMemories(o, change);
      if (isMine(o)) schedule();
    },
    async clearMemories(o) {
      await local.clearMemories(o);
      if (isMine(o)) schedule();
    },
    async saveMemoryPrefs(o, patch) {
      await local.saveMemoryPrefs(o, patch);
      if (isMine(o)) schedule();
    },
  };
}
