/**
 * History-API navigation. Hardware and gesture back must do the expected thing:
 *  - session (listening, interrupted, stopping): keep the session alive, open the "Stop this session?" sheet
 *  - report, failed: back to home (CLOSE); while analysing, back does nothing
 *  - priming: PRIME_CANCEL
 *  - an open sheet closes first
 * Any non-home screen owns exactly one extra history entry, pushed on entry and consumed on exit.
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

export function registerSheet(close: () => void): () => void {
  sheetStack.push(close);
  return () => {
    const i = sheetStack.lastIndexOf(close);
    if (i >= 0) sheetStack.splice(i, 1);
  };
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
  let pushed = false;
  let ignoreNextPop = false;

  const push = () => win.history.pushState({ rewise: true }, "");

  function sync() {
    const screen = screenOf(getStatus());
    if (screen !== "home" && !pushed) {
      push();
      pushed = true;
    } else if (screen === "home" && pushed) {
      pushed = false;
      ignoreNextPop = true;
      win.history.back();
    }
  }

  function onPop() {
    if (ignoreNextPop) {
      ignoreNextPop = false;
      return;
    }
    if (!pushed) return; // home: let the browser leave the app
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
      pushed = false;
      dispatch({ type: "PRIME_CANCEL" });
    } else if (status === "report" || status === "failed") {
      pushed = false;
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
    },
  };
}
