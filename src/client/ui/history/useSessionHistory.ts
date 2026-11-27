import { useCallback, useEffect, useRef, useState } from "react";
import type { Report } from "@shared/report";
import type { SessionRecord } from "@shared/storage";
import { useSessionController } from "../../session/context";

/** Reports are fetched this many at a time, so a long history never fires hundreds of reads at once. */
export const REPORT_BATCH = 20;

export interface SessionHistory {
  /** null until the first read finishes. */
  sessions: SessionRecord[] | null;
  /** Reports loaded so far, by session id (for band names and "has a report"). */
  reports: ReadonlyMap<string, Report | null>;
  /** Clock reading from the last read, for "Today" / "Yesterday" labels. */
  now: number;
  /** Re-reads now (the subscription does this too; await it when a caller needs the fresh list). */
  refresh: () => Promise<void>;
  /** Asks for these sessions' reports (rows call this as they scroll into view); fetched in batches. */
  request: (ids: readonly string[]) => void;
}

/** What makes a cached report stale: any of these changing means the session was re-analysed or edited. */
const signature = (s: SessionRecord): string => `${s.status}|${s.endedAt}|${s.title}`;

/**
 * Newest-first sessions, re-read whenever the controller says history changed. The first `limit` (at most one
 * batch) reports load eagerly; later rows ask via `request` when they scroll into view.
 */
export function useSessionHistory(limit = Infinity): SessionHistory {
  const controller = useSessionController();
  const [sessions, setSessions] = useState<SessionRecord[] | null>(null);
  const [reports, setReports] = useState<ReadonlyMap<string, Report | null>>(new Map());
  const [now, setNow] = useState(() => Date.now());
  const cache = useRef(new Map<string, Report | null>());
  const signatures = useRef(new Map<string, string>());
  /** Cached ids whose record changed since they were read; they show the old value until the fresh one lands. */
  const stale = useRef(new Set<string>());
  const requested = useRef(new Set<string>());
  const listed = useRef(new Set<string>());
  const inFlight = useRef(new Set<string>());
  const gen = useRef(0);
  const alive = useRef(true);

  const fetchMissing = useCallback(async (): Promise<void> => {
    const pending = () =>
      [...requested.current].filter(
        (id) => listed.current.has(id) && !inFlight.current.has(id) && (!cache.current.has(id) || stale.current.has(id)),
      );
    // Loops because a record can change while its read is in flight; then it is simply read again.
    for (let need = pending(); need.length > 0 && alive.current; need = pending()) {
      for (let i = 0; i < need.length; i += REPORT_BATCH) {
        const batch = need.slice(i, i + REPORT_BATCH);
        for (const id of batch) inFlight.current.add(id);
        await Promise.all(
          batch.map(async (id) => {
            stale.current.delete(id);
            try {
              const report = await controller.history.getReport(id);
              // Changed again while reading: leave it stale so the next pass re-reads it.
              if (!stale.current.has(id) && listed.current.has(id)) cache.current.set(id, report);
            } catch {
              /* the row still opens; it just shows no band names */
              if (!cache.current.has(id)) cache.current.set(id, null);
            } finally {
              inFlight.current.delete(id);
            }
          }),
        );
        if (alive.current) setReports(new Map(cache.current));
      }
    }
  }, [controller]);

  const refresh = useCallback(async () => {
    const mine = ++gen.current;
    let list: SessionRecord[];
    try {
      list = await controller.history.list();
    } catch {
      return;
    }
    if (mine !== gen.current) return;
    setNow(Date.now());
    setSessions(list);
    const ids = new Set(list.map((s) => s.id));
    listed.current = ids;
    for (const id of cache.current.keys()) if (!ids.has(id)) cache.current.delete(id);
    for (const id of requested.current) if (!ids.has(id)) requested.current.delete(id);
    for (const s of list) {
      const sig = signature(s);
      const before = signatures.current.get(s.id);
      if (before !== undefined && before !== sig) stale.current.add(s.id);
      signatures.current.set(s.id, sig);
    }
    for (const id of signatures.current.keys()) if (!ids.has(id)) signatures.current.delete(id);
    for (const s of list.slice(0, Math.min(limit, REPORT_BATCH))) requested.current.add(s.id);
    setReports(new Map(cache.current));
    await fetchMissing();
  }, [controller, limit, fetchMissing]);

  const request = useCallback(
    (ids: readonly string[]) => {
      let added = false;
      for (const id of ids)
        if (!requested.current.has(id)) {
          requested.current.add(id);
          added = true;
        }
      if (added) void Promise.resolve().then(fetchMissing); // coalesce a burst of rows into one pass
    },
    [fetchMissing],
  );

  useEffect(() => {
    alive.current = true;
    void refresh();
    const off = controller.history.subscribe(() => void refresh());
    return () => {
      alive.current = false;
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the latest counter is the point: it drops in-flight reads
      gen.current++;
      off();
    };
  }, [controller, refresh]);

  return { sessions, reports, now, refresh, request };
}
