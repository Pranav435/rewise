/**
 * Timers for Talk it through that keep time while the page is in the background. The student may look at another tab
 * or window while they talk (owner, 2026-12-12), and browsers slow a hidden page's timers: Chrome runs them at most once
 * a second, and after five minutes hidden, once a minute. A turn's end (under a second) or a voice watchdog would then
 * fire late, and the conversation would seem to stall. A dedicated worker's timers are not slowed that way, so the
 * timers run there and only post back when they fire. Where a worker cannot be made, the page's own timers are used.
 */

export interface TalkTimers {
  /** One-shot timer; returns a canceller. */
  after(fn: () => void, ms: number): () => void;
  dispose(): void;
}

/** The worker: `{ id, ms }` starts a timer, `{ id }` cancels it; it posts the id back when it fires. */
const WORKER_SOURCE = `const t = new Map();
onmessage = (e) => {
  const { id, ms } = e.data;
  if (typeof ms === "number") t.set(id, setTimeout(() => { t.delete(id); postMessage(id); }, ms));
  else { clearTimeout(t.get(id)); t.delete(id); }
};`;

function pageTimers(): TalkTimers {
  return {
    after(fn, ms) {
      const id = setTimeout(fn, ms);
      return () => clearTimeout(id);
    },
    dispose: () => undefined,
  };
}

export function createTalkTimers(): TalkTimers {
  let worker: Worker;
  let url: string;
  try {
    if (typeof Worker === "undefined" || typeof URL.createObjectURL !== "function") return pageTimers();
    url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
    worker = new Worker(url);
  } catch {
    return pageTimers();
  }
  let next = 1;
  let disposed = false;
  /** Timers not yet fired; `page` once they have moved to the page's own timers (the worker failed). */
  const waiting = new Map<number, { fn: () => void; due: number; page?: () => void }>();
  let failed = false;
  worker.onmessage = (e: MessageEvent<number>) => {
    const w = waiting.get(e.data);
    if (!w || w.page) return;
    waiting.delete(e.data);
    w.fn();
  };
  // A worker that fails (blocked by a policy, crashed) hands its timers to the page, each with the time it had left.
  worker.onerror = () => {
    failed = true;
    for (const [id, w] of waiting) {
      w.page ??= page.after(() => {
        waiting.delete(id);
        w.fn();
      }, Math.max(0, w.due - Date.now()));
    }
  };
  const page = pageTimers();
  return {
    after(fn, ms) {
      if (disposed) return () => undefined;
      if (failed) return page.after(fn, ms);
      const id = next++;
      waiting.set(id, { fn, due: Date.now() + ms });
      worker.postMessage({ id, ms: Math.max(0, ms) });
      return () => {
        const w = waiting.get(id);
        if (!w) return;
        waiting.delete(id);
        if (w.page) w.page();
        else worker.postMessage({ id });
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const w of waiting.values()) w.page?.();
      waiting.clear();
      worker.terminate();
      URL.revokeObjectURL(url);
    },
  };
}
