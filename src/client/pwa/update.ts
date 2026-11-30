/**
 * "Update available" store. apply() switches to the waiting version: the app goes to the background first
 * (auto-update.ts), or the student asked for it (applyNow).
 */
export interface UpdateStore {
  getSnapshot(): boolean;
  subscribe(listener: () => void): () => void;
  /** Called by the registration helper when a new service worker is waiting. */
  markReady(apply: () => Promise<void>): void;
  /** Activates the waiting worker and reloads. No-op when no update is waiting. */
  apply(): Promise<void>;
  /** The student tapped "Update now": the reload that follows may happen in front of them. */
  applyNow(): Promise<void>;
  /** Whether the student asked for the update in this page. */
  askedNow(): boolean;
}

export function createUpdateStore(): UpdateStore {
  let ready = false;
  let asked = false;
  let applyFn: (() => Promise<void>) | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => ready,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    markReady(apply) {
      applyFn = apply;
      if (ready) return;
      ready = true;
      for (const l of [...listeners]) l();
    },
    async apply() {
      await applyFn?.();
    },
    async applyNow() {
      asked = true;
      await applyFn?.();
    },
    askedNow: () => asked,
  };
}

export const updateStore = createUpdateStore();
