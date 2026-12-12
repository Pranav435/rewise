// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SessionEvent, SessionStatus } from "@shared/session";
import {
  closeHomePage,
  closeNewSession,
  currentHomePage,
  currentHomeView,
  currentPageOverScreen,
  homePageArrival,
  installNavigation,
  openHomePage,
  openNewSession,
  registerSheet,
  screenOf,
  type Navigation,
} from "./navigation";

let status: SessionStatus;
let dispatch: ReturnType<typeof vi.fn<(e: SessionEvent) => void>>;
let nav: Navigation;

const pop = () => window.dispatchEvent(new PopStateEvent("popstate"));

beforeEach(() => {
  status = "idle";
  dispatch = vi.fn();
  nav = installNavigation({ getStatus: () => status, dispatch });
});
afterEach(() => nav.dispose());

describe("navigation", () => {
  test("maps statuses to screens", () => {
    expect(screenOf("interrupted")).toBe("session");
    expect(screenOf("analysing")).toBe("report");
    expect(screenOf("priming")).toBe("priming");
  });

  test("entering a session pushes a history entry", () => {
    const push = vi.spyOn(window.history, "pushState");
    status = "listening";
    nav.sync();
    expect(push).toHaveBeenCalledTimes(1);
    push.mockRestore();
  });

  test("back during listening dispatches BACK_PRESSED and keeps the session (re-pushes)", () => {
    status = "listening";
    nav.sync();
    const push = vi.spyOn(window.history, "pushState");
    pop();
    expect(dispatch).toHaveBeenCalledWith({ type: "BACK_PRESSED" });
    expect(push).toHaveBeenCalledTimes(1);
    push.mockRestore();
  });

  test("back on a report closes it; on priming cancels", () => {
    status = "report";
    nav.sync();
    pop();
    expect(dispatch).toHaveBeenCalledWith({ type: "CLOSE" });
    dispatch.mockClear();
    status = "priming";
    nav.sync();
    pop();
    expect(dispatch).toHaveBeenCalledWith({ type: "PRIME_CANCEL" });
  });

  test("back while analysing does nothing", () => {
    status = "analysing";
    nav.sync();
    pop();
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("an open sheet closes first", () => {
    status = "report";
    nav.sync();
    const close = vi.fn();
    const off = registerSheet(close);
    pop();
    expect(close).toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    off();
  });

  test("on home, back is left to the browser", () => {
    pop();
    expect(dispatch).not.toHaveBeenCalled();
  });

  describe("sheet on plain home", () => {
    test("opening pushes an entry; back closes the sheet first and the app stays", () => {
      const push = vi.spyOn(window.history, "pushState");
      const close = vi.fn();
      const off = registerSheet(close);
      expect(push).toHaveBeenCalledTimes(1);
      pop();
      expect(close).toHaveBeenCalledTimes(1);
      expect(push).toHaveBeenCalledTimes(1); // the entry was consumed by the pop, not re-pushed
      expect(currentHomeView()).toBe("library");
      off();
      push.mockRestore();
    });

    test("closing with a button consumes the sheet's entry; a StrictMode re-register does not", async () => {
      const back = vi.spyOn(window.history, "back").mockImplementation(() => pop());
      const close = vi.fn();
      const offA = registerSheet(close);
      offA();
      const offB = registerSheet(close); // effect re-run
      await Promise.resolve();
      expect(back).not.toHaveBeenCalled();
      offB();
      await Promise.resolve();
      expect(back).toHaveBeenCalledTimes(1);
      expect(close).not.toHaveBeenCalled(); // the ignored pop must not close anything again
      back.mockRestore();
    });
  });

  describe("the new session over the library", () => {
    test("the app opens on the library; New session pushes one entry; back returns and the app stays open", () => {
      expect(currentHomeView()).toBe("library");
      const push = vi.spyOn(window.history, "pushState");
      openNewSession();
      openNewSession(); // idempotent
      expect(currentHomeView()).toBe("new");
      expect(push).toHaveBeenCalledTimes(1);
      pop();
      expect(currentHomeView()).toBe("library");
      expect(homePageArrival()).toBe("back");
      expect(dispatch).not.toHaveBeenCalled();
      push.mockRestore();
    });

    test("its visible Back goes through history.back", () => {
      const back = vi.spyOn(window.history, "back").mockImplementation(() => pop());
      openNewSession();
      closeNewSession();
      expect(back).toHaveBeenCalledTimes(1);
      expect(currentHomeView()).toBe("library");
      back.mockRestore();
    });

    test("an open sheet closes before the new session", () => {
      openNewSession();
      const close = vi.fn();
      const off = registerSheet(close);
      pop();
      expect(close).toHaveBeenCalled();
      expect(currentHomeView()).toBe("new");
      off();
    });

    test("Done on a report started from a new session lands on the library, past both entries", () => {
      const go = vi.spyOn(window.history, "go").mockImplementation(() => undefined);
      openNewSession();
      status = "listening";
      nav.sync();
      status = "report";
      nav.sync();
      status = "idle"; // Done
      nav.sync();
      expect(go).toHaveBeenCalledWith(-2);
      expect(currentHomeView()).toBe("library");
      go.mockRestore();
    });

    test("back on that report closes it and lands on the library too", () => {
      const go = vi.spyOn(window.history, "go").mockImplementation(() => undefined);
      openNewSession();
      status = "report";
      nav.sync();
      pop(); // the browser already took the report's entry
      expect(dispatch).toHaveBeenCalledWith({ type: "CLOSE" });
      expect(go).toHaveBeenCalledWith(-1); // and the new session's
      expect(currentHomeView()).toBe("library");
      go.mockRestore();
    });

    test("cancelling the microphone prompt stays on the new session", () => {
      const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);
      openNewSession();
      status = "priming";
      nav.sync();
      status = "idle"; // Not now
      nav.sync();
      expect(back).toHaveBeenCalledTimes(1);
      expect(currentHomeView()).toBe("new");
      back.mockRestore();
    });

    test("a report opened from the library closes back to it", () => {
      status = "report";
      nav.sync();
      pop();
      expect(dispatch).toHaveBeenCalledWith({ type: "CLOSE" });
      expect(currentHomeView()).toBe("library");
    });

    test("the Start shortcut opens on a new session with its own entry", () => {
      nav.dispose();
      const push = vi.spyOn(window.history, "pushState");
      nav = installNavigation({ getStatus: () => status, dispatch, startNew: true });
      expect(currentHomeView()).toBe("new");
      expect(push).toHaveBeenCalledWith({ rewise: "new" }, "");
      pop();
      expect(currentHomeView()).toBe("library");
      push.mockRestore();
    });

    test("pages open over the new session and back returns to it", () => {
      openNewSession();
      openHomePage("settings");
      expect(currentHomePage()).toBe("settings");
      pop();
      expect(currentHomePage()).toBeNull();
      expect(currentHomeView()).toBe("new");
      pop();
      expect(currentHomeView()).toBe("library");
    });
  });

  describe("pages over home", () => {
    test("a page opened from inside another stacks over it: back returns there, then home", () => {
      const push = vi.spyOn(window.history, "pushState");
      openHomePage("profile");
      openHomePage("memory", { returnHere: true });
      expect(push).toHaveBeenCalledTimes(2);
      expect(currentHomePage()).toBe("memory");
      pop();
      expect(currentHomePage()).toBe("profile");
      expect(homePageArrival()).toBe("back");
      pop();
      expect(currentHomePage()).toBeNull();
      push.mockRestore();
    });

    test("the top bar swaps one page for another in the same entry", () => {
      const push = vi.spyOn(window.history, "pushState");
      const replace = vi.spyOn(window.history, "replaceState");
      openHomePage("settings");
      openHomePage("profile");
      expect(push).toHaveBeenCalledTimes(1);
      expect(replace).toHaveBeenCalledTimes(1);
      expect(homePageArrival()).toBe("open");
      pop();
      expect(currentHomePage()).toBeNull();
      push.mockRestore();
      replace.mockRestore();
    });

    test("the top bar over a stack starts over: back to the first page's entry, swapped; Back then goes home", () => {
      const go = vi.spyOn(window.history, "go").mockImplementation(() => pop());
      const replace = vi.spyOn(window.history, "replaceState");
      openHomePage("settings");
      openHomePage("profile", { returnHere: true });
      openHomePage("settings"); // the gear, while on the profile opened from Settings
      expect(go).toHaveBeenCalledWith(-1);
      expect(replace).toHaveBeenLastCalledWith({ rewise: "settings" }, "");
      expect(currentHomePage()).toBe("settings");
      pop(); // no dead press: straight home
      expect(currentHomePage()).toBeNull();
      go.mockRestore();
      replace.mockRestore();
    });

    test("the Back button walks the same way as the gesture", () => {
      const back = vi.spyOn(window.history, "back").mockImplementation(() => pop());
      openHomePage("settings");
      openHomePage("profile", { returnHere: true });
      closeHomePage();
      expect(currentHomePage()).toBe("settings");
      closeHomePage();
      expect(currentHomePage()).toBeNull();
      expect(back).toHaveBeenCalledTimes(2);
      back.mockRestore();
    });

  });
});

describe("pages over a screen (its top bar)", () => {
  test("Settings opens over a report; Back closes it and the report is untouched", () => {
    status = "report";
    nav.sync();
    const push = vi.spyOn(window.history, "pushState");
    openHomePage("settings");
    expect(push).toHaveBeenCalledTimes(1);
    expect(currentPageOverScreen()).toBe("settings");
    expect(currentHomePage()).toBe("settings");
    pop();
    expect(currentPageOverScreen()).toBeNull();
    expect(homePageArrival()).toBe("back");
    expect(dispatch).not.toHaveBeenCalled();
    pop(); // the report's own entry: now it closes
    expect(dispatch).toHaveBeenCalledWith({ type: "CLOSE" });
    push.mockRestore();
  });

  test("a page stacked on another over a screen goes back one at a time", () => {
    status = "report";
    nav.sync();
    openHomePage("settings");
    openHomePage("profile", { returnHere: true });
    pop();
    expect(currentPageOverScreen()).toBe("settings");
    pop();
    expect(currentPageOverScreen()).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("the top bar swaps one page over a screen for another in the same entry", () => {
    const push = vi.spyOn(window.history, "pushState");
    const replace = vi.spyOn(window.history, "replaceState");
    status = "priming";
    nav.sync();
    openHomePage("settings");
    openHomePage("profile");
    expect(push).toHaveBeenCalledTimes(2); // the screen's entry and one for the pages
    expect(replace).toHaveBeenCalledTimes(1);
    expect(currentPageOverScreen()).toBe("profile");
    pop();
    expect(currentPageOverScreen()).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    push.mockRestore();
    replace.mockRestore();
  });

  test("the top bar over a stack over a screen rewinds to the first entry and swaps it", () => {
    const go = vi.spyOn(window.history, "go").mockImplementation(() => pop());
    status = "report";
    nav.sync();
    openHomePage("settings");
    openHomePage("profile", { returnHere: true });
    openHomePage("settings");
    expect(go).toHaveBeenCalledWith(-1);
    expect(currentPageOverScreen()).toBe("settings");
    pop();
    expect(currentPageOverScreen()).toBeNull();
    go.mockRestore();
  });

  test("an open sheet closes before the page over the screen", () => {
    status = "report";
    nav.sync();
    openHomePage("memory");
    const close = vi.fn();
    const off = registerSheet(close);
    pop();
    expect(close).toHaveBeenCalled();
    expect(currentPageOverScreen()).toBe("memory");
    off();
  });

  test("a page goes when the screen under it changes: the mic is allowed while Settings is open", () => {
    const go = vi.spyOn(window.history, "go").mockImplementation(() => pop());
    status = "priming";
    nav.sync();
    openHomePage("settings");
    status = "listening";
    nav.sync();
    expect(go).toHaveBeenCalledWith(-1);
    expect(currentHomePage()).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    pop(); // the screen kept its entry
    expect(dispatch).toHaveBeenCalledWith({ type: "BACK_PRESSED" });
    go.mockRestore();
  });

  test("closing the screen under a page takes both entries, to the library", () => {
    const go = vi.spyOn(window.history, "go").mockImplementation(() => pop());
    openNewSession();
    status = "report";
    nav.sync();
    openHomePage("settings");
    status = "idle";
    nav.sync();
    expect(go).toHaveBeenCalledWith(-3); // the page, the report, the new session
    expect(currentHomePage()).toBeNull();
    expect(currentHomeView()).toBe("library");
    expect(dispatch).not.toHaveBeenCalled();
    go.mockRestore();
  });
});
