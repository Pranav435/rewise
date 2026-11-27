import { useCallback, useEffect, useRef, useState } from "react";
import type { Report } from "@shared/report";
import type { SessionRecord } from "@shared/storage";
import { useSessionController } from "../../session/context";

export interface SessionHistory {
  /** null until the first read finishes. */
  sessions: SessionRecord[] | null;
  /** Reports loaded so far, by session id (for band names). */
  reports: ReadonlyMap<string, Report | null>;
  /** Clock reading from the last read, for "Today" / "Yesterday" labels. */
  now: number;
  /** Re-reads now (the subscription does this too; await it when a caller needs the fresh list). */
  refresh: () => Promise<void>;
}

/** Newest-first sessions, re-read whenever the controller says history changed. `limit` caps which reports are fetched. */
export function useSessionHistory(limit = Infinity): SessionHistory {
  const controller = useSessionController();
  const [sessions, setSessions] = useState<SessionRecord[] | null>(null);
  const [reports, setReports] = useState<ReadonlyMap<string, Report | null>>(new Map());
  const [now, setNow] = useState(() => Date.now());
  const cache = useRef(new Map<string, Report | null>());
  const gen = useRef(0);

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
    for (const id of cache.current.keys()) if (!ids.has(id)) cache.current.delete(id);
    const wanted = list.slice(0, limit).filter((s) => s.status === "analysed" && !cache.current.has(s.id));
    if (wanted.length === 0) {
      setReports(new Map(cache.current));
      return;
    }
    await Promise.all(
      wanted.map(async (s) => {
        try {
          cache.current.set(s.id, await controller.history.getReport(s.id));
        } catch {
          /* the row still opens; it just shows no band names */
        }
      }),
    );
    if (mine === gen.current) setReports(new Map(cache.current));
  }, [controller, limit]);

  useEffect(() => {
    void refresh();
    const off = controller.history.subscribe(() => void refresh());
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the latest counter is the point: it drops in-flight reads
      gen.current++;
      off();
    };
  }, [controller, refresh]);

  return { sessions, reports, now, refresh };
}
