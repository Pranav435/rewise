/**
 * Stack-style screen transitions with the View Transitions API.
 *
 * The screen and the session state it renders must change in the same DOM update, otherwise the
 * old screen can show the new state for a frame. So the app renders from a *held* copy of the
 * controller state. A change that swaps screens is applied inside the transition callback with
 * flushSync (the browser snapshots the old DOM first, then we swap synchronously); every other
 * change is applied immediately.
 */
import { flushSync } from "react-dom";
import type { SessionController } from "@shared/controller";
import type { SessionState } from "@shared/session";
import { screenOf, type ScreenKind } from "./navigation";

const ORDER: Record<ScreenKind, number> = { home: 0, priming: 1, session: 2, report: 3 };

type Starter = (cb: () => void) => { finished: Promise<unknown>; skipTransition?: () => void };

export interface HeldState {
  getState(): SessionState;
  subscribe(listener: () => void): () => void;
  /** Start following the controller; returns the stop function. Call from an effect. */
  connect(): () => void;
}

function defaultStarter(): Starter | null {
  const d = document as Document & { startViewTransition?: Starter };
  if (typeof d.startViewTransition !== "function") return null;
  if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
  return d.startViewTransition.bind(d);
}

export function createHeldState(
  controller: SessionController,
  getStarter: () => Starter | null = defaultStarter,
  root: HTMLElement = document.documentElement,
): HeldState {
  let held = controller.getState();
  let pending = false;
  let current: { skipTransition?: () => void } | null = null;
  let lastSeen = held;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());

  const apply = () => {
    held = controller.getState();
    emit();
  };

  let run: () => void = () => undefined;

  const sync = () => {
    const next = controller.getState();
    const before = lastSeen;
    lastSeen = next;
    if (pending) {
      // The queued callback reads the latest state when it runs. But a change into or out of the
      // session screen must never wait on (or be frozen behind) a transition: apply it now.
      const a = screenOf(before.status);
      const b = screenOf(next.status);
      if (a !== b && (a === "session" || b === "session")) {
        current?.skipTransition?.();
        run();
      }
      return;
    }
    if (next === held) return;
    const from = screenOf(held.status);
    const to = screenOf(next.status);
    // Never animate into or out of the session screen: the Start tap must reach capture with no
    // frame-freezing transition in the way (invariant 1), and Stop should land immediately.
    const animate = from !== to && from !== "session" && to !== "session";
    const start = animate ? getStarter() : null;
    if (!start) {
      apply();
      return;
    }
    root.dataset.nav = ORDER[to] > ORDER[from] ? "forward" : "back";
    pending = true;
    let applied = false;
    const runNow = () => {
      if (applied) return;
      applied = true;
      pending = false;
      current = null;
      flushSync(apply);
    };
    run = runNow;
    try {
      const t = start(runNow);
      if (!applied) current = t;
      // A page that is not painting (background tab, starved frames) may never call back: never strand the UI,
      // and abandon the transition so rendering is not left frozen.
      window.setTimeout(() => {
        if (!applied) t.skipTransition?.();
        runNow();
      }, 500);
      void t.finished.catch(() => undefined).then(() => delete root.dataset.nav);
    } catch {
      applied = true;
      pending = false;
      current = null;
      delete root.dataset.nav;
      apply();
    }
  };

  return {
    getState: () => held,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    connect() {
      const unsub = controller.subscribe(sync);
      sync(); // anything that changed between render and this effect
      return unsub;
    },
  };
}

/** The controller as the screens see it: same methods, but state comes from the held copy. */
export function withHeldState(controller: SessionController, held: HeldState): SessionController {
  return new Proxy(controller, {
    get(target, prop, receiver) {
      if (prop === "getState") return held.getState;
      if (prop === "subscribe") return held.subscribe;
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
}
