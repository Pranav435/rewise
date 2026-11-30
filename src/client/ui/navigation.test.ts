// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SessionEvent, SessionStatus } from "@shared/session";
import {
  closeHomePage,
  closeHomeSubview,
  currentHomePage,
  homePageArrival,
  installNavigation,
  isHomeSubviewOpen,
  openHomePage,
  openHomePageFromScreen,
  openHomeSubview,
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
      expect(isHomeSubviewOpen()).toBe(false);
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

  describe("home sessions sub-view", () => {
    test("opening pushes one entry; back closes it and the app stays open", () => {
      const push = vi.spyOn(window.history, "pushState");
      openHomeSubview();
      openHomeSubview(); // idempotent
      expect(isHomeSubviewOpen()).toBe(true);
      expect(push).toHaveBeenCalledTimes(1);
      pop();
      expect(isHomeSubviewOpen()).toBe(false);
      expect(dispatch).not.toHaveBeenCalled();
      push.mockRestore();
    });

    test("the visible Back button goes through history.back", () => {
      const back = vi.spyOn(window.history, "back").mockImplementation(() => pop());
      openHomeSubview();
      closeHomeSubview();
      expect(back).toHaveBeenCalledTimes(1);
      expect(isHomeSubviewOpen()).toBe(false);
      back.mockRestore();
    });

    test("an open sheet closes before the sub-view and the entry is restored", () => {
      openHomeSubview();
      const close = vi.fn();
      const off = registerSheet(close);
      const push = vi.spyOn(window.history, "pushState");
      pop();
      expect(close).toHaveBeenCalled();
      expect(push).toHaveBeenCalledTimes(1);
      expect(isHomeSubviewOpen()).toBe(true);
      off();
      pop();
      expect(isHomeSubviewOpen()).toBe(false);
      push.mockRestore();
    });

    test("a report opened from the sub-view returns to it", () => {
      openHomeSubview();
      status = "report";
      nav.sync();
      pop();
      expect(dispatch).toHaveBeenCalledWith({ type: "CLOSE" });
      expect(isHomeSubviewOpen()).toBe(true);
      status = "idle";
      nav.sync();
      pop(); // back from the list
      expect(isHomeSubviewOpen()).toBe(false);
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

    test("the report hands its entry to a page: no pop, and back from the page lands where Done would", () => {
      const back = vi.spyOn(window.history, "back");
      const replace = vi.spyOn(window.history, "replaceState");
      openHomeSubview();
      status = "report";
      nav.sync();
      openHomePageFromScreen("memory", () => {
        status = "idle";
        nav.sync();
      });
      expect(back).not.toHaveBeenCalled();
      expect(replace).toHaveBeenLastCalledWith({ rewise: "memory" }, "");
      expect(currentHomePage()).toBe("memory");
      pop();
      expect(dispatch).not.toHaveBeenCalled();
      expect(isHomeSubviewOpen()).toBe(true); // the list the report was opened from
      pop();
      expect(currentHomePage()).toBeNull();
      back.mockRestore();
      replace.mockRestore();
    });

    test("a hand-off the screen never takes is dropped", () => {
      status = "report";
      nav.sync();
      openHomePageFromScreen("memory", () => undefined); // the screen stayed open
      expect(currentHomePage()).toBeNull();
      status = "idle";
      nav.sync(); // closing it later goes home as usual
      expect(currentHomePage()).toBeNull();
    });
  });
});
