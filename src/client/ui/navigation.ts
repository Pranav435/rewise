/**
 * History-API navigation. Hardware and gesture back must do the expected thing:
 *  - session (listening, interrupted, stopping): keep the session alive, open the "Stop this session?" sheet
 *  - report, failed: back to home (CLOSE); while analysing, back does nothing
 *  - priming: PRIME_CANCEL
 *  - an open sheet closes first
 * Any non-home screen owns exactly one extra history entry, pushed on entry and consumed on exit.
 *  - a home page (the full session list, the profile, settings, what Rewise knows) also owns one entry; back (or its
 *    Back button) closes it, returning to the page it was opened from, if any. Pages live in a module store, so
 *    opening a report from the list and coming back lands on the list again.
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

/** Whether any sheet is open (an update never restarts the app under one). */
export function hasOpenSheet(): boolean {
  return sheetStack.length > 0;
}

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
 * Home sub-views (pages over home: the full session list, the profile, settings, what Rewise knows about you). State
 * outlives HomeScreen so a report opened from the session list returns to it. One page shows at a time and owns one
 * history entry, so the back gesture closes it. A page opened from a link inside another page (Profile's "See what
 * Rewise knows") stacks over it, and Back returns there; the top bar's buttons swap one page for another.
 */
export type HomePage = "sessions" | "profile" | "settings" | "memory";
let page: HomePage | null = null;
/** Pages under the current one, nearest last: where Back goes before home. */
const trail: HomePage[] = [];
/** How the current page was reached: opened, or come back to with Back (HomeScreen puts focus accordingly). */
let arrival: "open" | "back" = "open";
/** Set while a screen closes into a home page (openHomePageFromScreen): the page that takes the screen's entry. */
let handOff: HomePage | null = null;
/** Set while the top bar rewinds a stack of pages (openHomePage): the page that takes the first page's entry. */
let swapTo: HomePage | null = null;
/** Kept for the sheet bookkeeping above: any page open. */
let subview = false;
let navWin: Window | null = null;
const subviewListeners = new Set<() => void>();
const setPage = (next: HomePage | null, how: "open" | "back" = "open") => {
  if (page === next) return;
  page = next;
  arrival = how;
  subview = next !== null;
  if (next === null) trail.length = 0;
  subviewListeners.forEach((l) => l());
};
const goBack = () => setPage(trail.pop() ?? null, "back");

export function currentHomePage(): HomePage | null {
  return page;
}

/** "back" when the current page (or home) was reached with Back, so focus returns to what opened the page left. */
export function homePageArrival(): "open" | "back" {
  return arrival;
}

export function subscribeHomeSubview(listener: () => void): () => void {
  subviewListeners.add(listener);
  return () => subviewListeners.delete(listener);
}

/**
 * Opens a page. From home it takes a new history entry. With `returnHere` (a link inside a page) it stacks over the
 * page so Back comes back. Otherwise (the top bar) it starts over: the stack goes, the first page's entry is swapped
 * for the new page, and Back goes home.
 */
export function openHomePage(next: HomePage, { returnHere = false }: { returnHere?: boolean } = {}): void {
  if (page === next) return;
  if (page === null || returnHere) {
    navWin?.history.pushState({ rewise: next }, "");
    if (page !== null) trail.push(page);
  } else if (trail.length > 0 && navWin) {
    // Rewind to the first page's entry; onPop swaps it once the browser gets there.
    swapTo = next;
    navWin.history.go(-trail.length);
    return;
  } else {
    trail.length = 0;
    navWin?.history.replaceState({ rewise: next }, "");
  }
  setPage(next);
}

/**
 * From a screen over home (the report) straight to a home page, closing the screen with `close`. The screen's history
 * entry becomes the page's, so Back from the page goes where closing the screen would have gone (home, or the session
 * list the report was opened from).
 */
export function openHomePageFromScreen(next: HomePage, close: () => void): void {
  if (!navWin || !navPushed) {
    if (page !== null && page !== next) trail.push(page);
    setPage(next);
    close();
    return;
  }
  handOff = next;
  try {
    close(); // sync() takes the hand-off when the screen reaches home
  } finally {
    handOff = null;
  }
}

/** The visible Back button: same effect as the back gesture. */
export function closeHomePage(): void {
  if (page === null) return;
  if (navWin)
    navWin.history.back(); // onPop closes it, so the entry stack stays in step
  else goBack();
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
      if (handOff) {
        // The screen's entry becomes the page's: no pop, and Back from the page lands where the screen's would have.
        const next = handOff;
        handOff = null;
        win.history.replaceState({ rewise: next }, "");
        if (page !== null && page !== next) trail.push(page);
        setPage(next);
        return;
      }
      navIgnorePop = true;
      win.history.back();
    }
  }

  function onPop() {
    if (navIgnorePop) {
      navIgnorePop = false;
      return;
    }
    if (swapTo) {
      // The top bar's rewind landed on the first page's entry: it becomes the new page.
      const next = swapTo;
      swapTo = null;
      win.history.replaceState({ rewise: next }, "");
      trail.length = 0;
      setPage(next);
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
      } else if (subview) goBack();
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
      handOff = null;
      swapTo = null;
      setPage(null);
    },
  };
}
