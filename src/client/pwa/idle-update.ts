/**
 * Looks for a new version (the service worker's update check: one small request for sw.js) whenever it could matter
 * and costs nothing: when the app comes back to the foreground, when the phone comes back online, and every half hour
 * while it stays open. Never during a live session: a new version's download must not compete with the speech
 * stream. At most once per `minGapMs`. What happens to a version once it is downloaded is auto-update.ts's job.
 */
export interface UpdateCheckOptions {
  getRegistration: () => { update(): Promise<unknown> } | undefined;
  /** A live session is running (priming, listening, interrupted, stopping). */
  isBusy: () => boolean;
  now?: () => number;
  minGapMs?: number;
  intervalMs?: number;
  doc?: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">;
  win?: Pick<Window, "addEventListener" | "removeEventListener">;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
}

export const UPDATE_CHECK_GAP_MS = 5 * 60 * 1000;
export const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

export function startUpdateChecks({
  getRegistration,
  isBusy,
  now = () => Date.now(),
  minGapMs = UPDATE_CHECK_GAP_MS,
  intervalMs = UPDATE_CHECK_INTERVAL_MS,
  doc = document,
  win = window,
  setInterval: every = (fn, ms) => setInterval(fn, ms),
  clearInterval: stop = (id) => clearInterval(id as ReturnType<typeof setInterval>),
}: UpdateCheckOptions): () => void {
  let last = -Infinity;
  const check = () => {
    if (doc.visibilityState !== "visible" || isBusy()) return;
    const reg = getRegistration();
    if (!reg || now() - last < minGapMs) return;
    last = now();
    void reg.update().catch(() => undefined);
  };
  doc.addEventListener("visibilitychange", check);
  win.addEventListener("online", check);
  const timer = every(check, intervalMs);
  return () => {
    doc.removeEventListener("visibilitychange", check);
    win.removeEventListener("online", check);
    stop(timer);
  };
}
