/**
 * Screen Wake Lock helper. The lock is released by the browser whenever the page is hidden, so
 * while it is wanted we re-request it on visibilitychange -> visible. Failures are silent.
 */
export interface WakeLockController {
  acquire(): Promise<void>;
  release(): Promise<void>;
}

interface WakeLockSentinelLike {
  release(): Promise<void>;
}

export function createWakeLock(): WakeLockController {
  let wanted = false;
  let sentinel: WakeLockSentinelLike | null = null;
  let listening = false;
  let inFlight: Promise<void> | null = null;

  const request = (): Promise<void> => {
    // One request at a time, so two sentinels can never coexist.
    inFlight ??= doRequest().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const doRequest = async (): Promise<void> => {
    const wl = typeof navigator === "undefined" ? undefined : (navigator as Navigator).wakeLock;
    if (!wl || !wanted || sentinel) return;
    try {
      const s = await wl.request("screen");
      if (!wanted) {
        await s.release().catch(() => undefined);
        return;
      }
      sentinel = s;
      s.addEventListener("release", () => {
        if (sentinel === s) sentinel = null;
      });
    } catch {
      // Denied (battery saver, hidden page): the session still works; the screen may dim.
    }
  };

  const onVisibility = (): void => {
    if (document.visibilityState === "visible") void request();
  };

  return {
    async acquire() {
      wanted = true;
      if (!listening && typeof document !== "undefined") {
        document.addEventListener("visibilitychange", onVisibility);
        listening = true;
      }
      await request();
    },
    async release() {
      wanted = false;
      if (listening && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
        listening = false;
      }
      const s = sentinel;
      sentinel = null;
      if (s) await s.release().catch(() => undefined);
    },
  };
}
