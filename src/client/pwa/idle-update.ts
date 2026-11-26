/**
 * Checks for a new service worker when the app comes back to the foreground, but only while the
 * student is idle on home, and at most once per `minGapMs`. Never touches a live session.
 */
export interface IdleUpdateOptions {
  getRegistration: () => { update(): Promise<unknown> } | undefined;
  isIdleOnHome: () => boolean;
  now?: () => number;
  minGapMs?: number;
  doc?: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">;
}

export const UPDATE_CHECK_GAP_MS = 30 * 60 * 1000;

export function startIdleUpdateChecks({
  getRegistration,
  isIdleOnHome,
  now = () => Date.now(),
  minGapMs = UPDATE_CHECK_GAP_MS,
  doc = document,
}: IdleUpdateOptions): () => void {
  let last = -Infinity;
  const onVisible = () => {
    if (doc.visibilityState !== "visible" || !isIdleOnHome()) return;
    const reg = getRegistration();
    if (!reg || now() - last < minGapMs) return;
    last = now();
    void reg.update().catch(() => undefined);
  };
  doc.addEventListener("visibilitychange", onVisible);
  return () => doc.removeEventListener("visibilitychange", onVisible);
}
