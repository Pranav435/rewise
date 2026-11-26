// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SessionEvent, SessionStatus } from "@shared/session";
import { installNavigation, registerSheet, screenOf, type Navigation } from "./navigation";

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
});
