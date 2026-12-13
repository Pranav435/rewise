/** The study tools of a session as React sees them (src/client/session/study-tools.ts). */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { ToolState } from "@shared/controller";
import { useSessionController } from "../../session/context";

/** Where a tool is kept for a report with no session id (never expected: a report always has one). */
const NO_SESSION = "unsaved";

/** One tool of a session; reads the session's saved tools on first use. */
export function useTool(sessionId: string | null | undefined, key: string): { state: ToolState; loaded: boolean } {
  const { tools } = useSessionController();
  const sid = sessionId ?? NO_SESSION;
  useEffect(() => {
    void tools.load(sid);
  }, [tools, sid]);
  const subscribe = useCallback((l: () => void) => tools.subscribe(l), [tools]);
  const state = useSyncExternalStore(subscribe, () => tools.get(sid, key));
  const loaded = useSyncExternalStore(subscribe, () => tools.loaded(sid));
  return { state, loaded };
}

export type ToolStatus = "making" | "ready" | "none";

/**
 * How far along each of several tools of a session is, by key: one string per render that only changes when a
 * status does (so the tools list re-renders only then).
 */
export function useToolStatuses(sessionId: string | null | undefined, keys: readonly string[]): Record<string, ToolStatus> {
  const { tools } = useSessionController();
  const sid = sessionId ?? NO_SESSION;
  useEffect(() => {
    if (sessionId) void tools.load(sessionId);
  }, [tools, sessionId]);
  const subscribe = useCallback((l: () => void) => tools.subscribe(l), [tools]);
  const joined = keys.join("\n");
  const summary = useSyncExternalStore(subscribe, () =>
    joined
      .split("\n")
      .map((k) => statusOf(tools.get(sid, k)))
      .join("\n"),
  );
  const statuses = summary.split("\n");
  return Object.fromEntries(keys.map((k, i) => [k, (statuses[i] as ToolStatus | undefined) ?? "none"]));
}

function statusOf(state: ToolState): ToolStatus {
  if (state.making) return "making";
  return state.saved ? "ready" : "none";
}
