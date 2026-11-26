/** "Update available" store. The page never reloads on its own: only applyUpdate() does, on a tap. */
export interface UpdateStore {
  getSnapshot(): boolean;
  subscribe(listener: () => void): () => void;
  /** Called by the registration helper when a new service worker is waiting. */
  markReady(apply: () => Promise<void>): void;
  /** Activates the waiting worker and reloads. No-op when no update is waiting. */
  apply(): Promise<void>;
}

export function createUpdateStore(): UpdateStore {
  let ready = false;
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
  };
}

export const updateStore = createUpdateStore();
