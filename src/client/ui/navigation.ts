/**
 * History-API navigation. Hardware and gesture back must do the expected thing:
 *  - session (listening, interrupted, stopping): keep the session alive, open the "Stop this session?" sheet
 *  - report, failed: back to home (CLOSE); while analysing, back does nothing
 *  - priming: PRIME_CANCEL
 *  - an open sheet closes first
 * Any non-home screen owns exactly one extra history entry, pushed on entry and consumed on exit.
 *  - the home "all sessions" sub-view also owns one entry; back (or its Back button) closes it. It lives in a
 *    module store, so opening a report from it and coming back lands on the list again.
 */
import type { SessionEvent, SessionStatus } from "@shared/session";

export type ScreenKind = "home" | "priming" | "session" | "report";

export function screenOf(status: SessionStatus): ScreenKind {
  switch (status) {
    case "idle":
      return "home";
    case "priming":
      return "priming";
    case "listening":
    case "interrupted":
    case "stopping":
      return "session";
    default:
      return "report";
  }
}

/** Open sheets, most recent last. Back closes the top one before anything else. */
const sheetStack: Array<() => void> = [];

/** Shared with installNavigation: whether a non-home screen owns an entry, and whether the next pop is ours. */
let navPushed = false;
let navIgnorePop = false;
/** True while a plain-home sheet owns a pushed history entry (so back closes the sheet instead of leaving). */
let homeSheetEntry = false;

export function registerSheet(close: () => void): () => void {
  sheetStack.push(close);
  if (navWin && !navPushed && !subview && !homeSheetEntry) {
    navWin.history.pushState({ rewise: "sheet" }, "");
    homeSheetEntry = true;
  }
  return () => {
    const i = sheetStack.lastIndexOf(close);
    if (i >= 0) sheetStack.splice(i, 1);
    if (!homeSheetEntry) return;
    // Deferred so a StrictMode unregister/register pair (or a sheet swapping for another) keeps the entry.
    queueMicrotask(() => {
      if (!homeSheetEntry || sheetStack.length > 0 || !navWin) return;
      homeSheetEntry = false;
      navIgnorePop = true;
      navWin.history.back();
    });
  };
}

/** Home sub-view (the full session list). State outlives HomeScreen so a report opened from it returns to it. */
let subview = false;
let navWin: Window | null = null;
const subviewListeners = new Set<() => void>();
const setSubview = (open: boolean) => {
  if (subview === open) return;
  subview = open;
  subviewListeners.forEach((l) => l());
};

export function isHomeSubviewOpen(): boolean {
  return subview;
}

export function subscribeHomeSubview(listener: () => void): () => void {
  subviewListeners.add(listener);
  return () => subviewListeners.delete(listener);
}

export function openHomeSubview(): void {
  if (subview) return;
  navWin?.history.pushState({ rewise: "sessions" }, "");
  setSubview(true);
}

/** The visible Back button: same effect as the back gesture. */
export function closeHomeSubview(): void {
  if (!subview) return;
  if (navWin)
    navWin.history.back(); // onPop closes it, so the entry stack stays in step
  else setSubview(false);
}

export interface NavigationOptions {
  getStatus: () => SessionStatus;
  dispatch: (event: SessionEvent) => void;
  win?: Window;
}

export interface Navigation {
  /** Call whenever the session state changes. */
  sync(): void;
  dispose(): void;
}

export function installNavigation({ getStatus, dispatch, win = window }: NavigationOptions): Navigation {
  navPushed = false;
  navIgnorePop = false;
  homeSheetEntry = false;

  const push = () => win.history.pushState({ rewise: true }, "");
  navWin = win;

  function sync() {
    const screen = screenOf(getStatus());
    if (screen !== "home" && !navPushed) {
      // A home sheet's entry becomes the screen's entry rather than stacking a second one.
      if (homeSheetEntry) homeSheetEntry = false;
      else push();
      navPushed = true;
    } else if (screen === "home" && navPushed) {
      navPushed = false;
      navIgnorePop = true;
      win.history.back();
    }
  }

  function onPop() {
    if (navIgnorePop) {
      navIgnorePop = false;
      return;
    }
    if (!navPushed) {
      const sheet = sheetStack[sheetStack.length - 1];
      if (sheet) {
        if (subview) {
          sheet();
          win.history.pushState({ rewise: "sessions" }, ""); // the list keeps its entry
        } else {
          homeSheetEntry = false; // the sheet's entry was just consumed
          sheet();
        }
      } else if (subview) setSubview(false);
      return; // home: let the browser leave the app
    }
    const status = getStatus();
    const screen = screenOf(status);
    const topSheet = sheetStack[sheetStack.length - 1];
    if (topSheet) {
      topSheet();
      push();
      return;
    }
    if (screen === "session") {
      dispatch({ type: "BACK_PRESSED" });
      push();
    } else if (screen === "priming") {
      navPushed = false;
      dispatch({ type: "PRIME_CANCEL" });
    } else if (status === "report" || status === "failed") {
      navPushed = false;
      dispatch({ type: "CLOSE" });
    } else {
      push(); // analysing: stay
    }
  }

  win.addEventListener("popstate", onPop);
  sync();
  return {
    sync,
    dispose() {
      win.removeEventListener("popstate", onPop);
      if (navWin === win) navWin = null;
      navPushed = false;
      navIgnorePop = false;
      homeSheetEntry = false;
      setSubview(false);
    },
  };
}
