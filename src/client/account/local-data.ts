/**
 * Signing out takes the account's copy off this phone: its sessions (transcripts, reports and Talk it through
 * conversations with them), what Rewise learned about the student, and how they organised their library. A family
 * phone is often shared, and the next person must not find the last student's words (C14, 2026-12-13: after sign-out
 * all of it stayed in IndexedDB, hidden from the screen but still there).
 *
 * Only this phone's copy: the account keeps its reports, memory and library, and they come back at the next sign-in.
 * Transcripts and conversations live only on the phone, so those are gone for good.
 */
import { EMPTY_LIBRARY } from "@shared/library";
import { DEVICE_OWNER } from "@shared/memory";
import type { LocalRepository } from "../storage/idb";

export async function forgetAccountOnThisPhone(local: LocalRepository, owner: string): Promise<void> {
  if (owner === DEVICE_OWNER) return; // without an account, nothing outlives the visit anyway
  for (const session of await local.listSessions()) {
    if (session.owner === owner) await local.deleteSession(session.id);
  }
  await local.clearMemories(owner);
  await local.saveLibrary(owner, EMPTY_LIBRARY);
}
