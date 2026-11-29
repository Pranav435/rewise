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

/**
 * Home sub-views (pages over home: the full session list, the profile, settings). State outlives HomeScreen so a
 * report opened from the session list returns to it. One page at a time; each owns one history entry, so the back
 * gesture closes it.
 */
export type HomePage = "sessions" | "profile" | "settings";
let page: HomePage | null = null;
/** Kept for the sheet bookkeeping above: any page open. */
let subview = false;
let navWin: Window | null = null;
const subviewListeners = new Set<() => void>();
const setPage = (next: HomePage | null) => {
  if (page === next) return;
  page = next;
  subview = next !== null;
  subviewListeners.forEach((l) => l());
};

export function currentHomePage(): HomePage | null {
  return page;
}

export function subscribeHomeSubview(listener: () => void): () => void {
  subviewListeners.add(listener);
  return () => subviewListeners.delete(listener);
}

export function openHomePage(next: HomePage): void {
  if (page === next) return;
  if (page === null) navWin?.history.pushState({ rewise: next }, "");
  else navWin?.history.replaceState({ rewise: next }, "");
  setPage(next);
}

/** The visible Back button: same effect as the back gesture. */
export function closeHomePage(): void {
  if (page === null) return;
  if (navWin)
    navWin.history.back(); // onPop closes it, so the entry stack stays in step
  else setPage(null);
}

/** The full session list (the original home sub-view). */
export function isHomeSubviewOpen(): boolean {
  return page === "sessions";
}
export function openHomeSubview(): void {
  openHomePage("sessions");
}
export function closeHomeSubview(): void {
  if (page === "sessions") closeHomePage();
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
          win.history.pushState({ rewise: page }, ""); // the page keeps its entry
        } else {
          homeSheetEntry = false; // the sheet's entry was just consumed
          sheet();
        }
      } else if (subview) setPage(null);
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
      setPage(null);
    },
  };
}
