/**
 * Sessions whose report was produced in this app run (we saw them analysing). The install offer
 * follows only those, never an old report reopened from "Last report".
 */
const fresh = new Set<string>();

export function markFreshSession(sessionId: string): void {
  fresh.add(sessionId);
}

export function isFreshSession(sessionId: string): boolean {
  return fresh.has(sessionId);
}

/** Test seam. */
export function resetFreshSessions(): void {
  fresh.clear();
}
