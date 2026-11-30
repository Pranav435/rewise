// @vitest-environment jsdom
import { act, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyWaitingUpdateAtLaunch, COVER_MAX_MS, hasUnsavedText, isSafeToRestart, startAutoApply, UPDATING_CLASS, type RestartState } from "./auto-update";

const resting: RestartState = { status: "idle", material: "none", pageOpen: false, sheetOpen: false, unsavedText: false };

describe("isSafeToRestart", () => {
  it("only on a resting home screen: no session, report, page, sheet, attached notes or typing", () => {
    expect(isSafeToRestart(resting)).toBe(true);
    expect(isSafeToRestart({ ...resting, material: "error" })).toBe(true);
    for (const status of ["priming", "listening", "interrupted", "stopping", "analysing", "report", "failed"] as const) {
      expect(isSafeToRestart({ ...resting, status })).toBe(false);
    }
    expect(isSafeToRestart({ ...resting, material: "ready" })).toBe(false);
    expect(isSafeToRestart({ ...resting, material: "uploading" })).toBe(false);
    expect(isSafeToRestart({ ...resting, pageOpen: true })).toBe(false);
    expect(isSafeToRestart({ ...resting, sheetOpen: true })).toBe(false);
    expect(isSafeToRestart({ ...resting, unsavedText: true })).toBe(false);
  });

  it("hasUnsavedText: any text in a text field or text area; not checkboxes, nor disabled or read-only fields", () => {
    document.body.innerHTML = '<input type="checkbox" checked><input type="url" value=""><textarea></textarea><input disabled value="x"><input readonly value="y">';
    expect(hasUnsavedText(document)).toBe(false);
    (document.querySelector("input[type=url]") as HTMLInputElement).value = "https://example.com";
    expect(hasUnsavedText(document)).toBe(true);
    document.body.innerHTML = "<textarea>  </textarea>";
    expect(hasUnsavedText(document)).toBe(false);
  });

  it("hasUnsavedText sees text typed into a React-controlled field (React keeps its defaultValue equal to its value)", () => {
    function Field() {
      const [v, setV] = useState("");
      return <input type="url" aria-label="Link" value={v} onChange={(e) => setV(e.target.value)} />;
    }
    document.body.innerHTML = "";
    const { getByLabelText, unmount } = render(<Field />);
    expect(hasUnsavedText(document)).toBe(false);
    act(() => {
      fireEvent.change(getByLabelText("Link"), { target: { value: "https://example.com/notes" } });
    });
    const input = getByLabelText("Link") as HTMLInputElement;
    expect(input.defaultValue).toBe(input.value);
    expect(hasUnsavedText(document)).toBe(true);
    unmount();
  });
});

describe("startAutoApply", () => {
  afterEach(() => document.documentElement.classList.remove(UPDATING_CLASS));

  function setup({ ready = false, safe = true } = {}) {
    let visibility: DocumentVisibilityState = "visible";
    const listeners: Array<() => void> = [];
    const readyListeners: Array<() => void> = [];
    let isReady = ready;
    let isSafe = safe;
    const timers: Array<() => void> = [];
    const apply = vi.fn(async () => undefined);
    const doc = {
      get visibilityState() {
        return visibility;
      },
      addEventListener: (_: string, l: () => void) => listeners.push(l),
      removeEventListener: () => undefined,
      documentElement: document.documentElement,
      querySelectorAll: () => [],
    };
    startAutoApply({
      isReady: () => isReady,
      subscribeReady: (l) => {
        readyListeners.push(l);
        return () => undefined;
      },
      apply,
      isSafe: () => isSafe,
      doc: doc as never,
      setTimer: (fn) => timers.push(fn),
      clearTimer: () => undefined,
    });
    return {
      apply,
      timers,
      covered: () => document.documentElement.classList.contains(UPDATING_CLASS),
      hide: () => ((visibility = "hidden"), listeners.forEach((l) => l())),
      show: () => ((visibility = "visible"), listeners.forEach((l) => l())),
      becomeReady: () => ((isReady = true), readyListeners.forEach((l) => l())),
      setReady: (v: boolean) => (isReady = v),
      setSafe: (v: boolean) => (isSafe = v),
    };
  }

  it("switches when the app goes to the background on a resting home screen, behind a cover", async () => {
    const s = setup({ ready: true });
    s.hide();
    await Promise.resolve();
    expect(s.apply).toHaveBeenCalledTimes(1);
    expect(s.covered()).toBe(true);
    s.hide();
    expect(s.apply).toHaveBeenCalledTimes(1);
  });

  it("never in front of the student, and never while it is not safe", () => {
    const s = setup({ ready: true, safe: false });
    s.show();
    s.hide();
    expect(s.apply).not.toHaveBeenCalled();
    expect(s.covered()).toBe(false);
  });

  it("switches when the download finishes while the app is in the background", async () => {
    const s = setup();
    s.hide();
    expect(s.apply).not.toHaveBeenCalled();
    s.becomeReady();
    await Promise.resolve();
    expect(s.apply).toHaveBeenCalledTimes(1);
  });

  it("a download that finishes in front of the student waits for the next time they leave", async () => {
    const s = setup();
    s.becomeReady();
    expect(s.apply).not.toHaveBeenCalled();
    s.hide();
    await Promise.resolve();
    expect(s.apply).toHaveBeenCalledTimes(1);
  });

  it("back while the new version still waits: no reload is coming, so the cover goes at once", async () => {
    const s = setup({ ready: true });
    s.hide();
    await Promise.resolve();
    s.show();
    expect(s.covered()).toBe(false);
    expect(s.timers).toHaveLength(0);
    s.hide();
    await Promise.resolve();
    expect(s.apply).toHaveBeenCalledTimes(2);
  });

  it("back after it took over but before the reload landed: the cover waits a moment, then goes", async () => {
    const s = setup({ ready: true });
    s.hide();
    await Promise.resolve();
    s.setReady(false); // the new version took over; the reload is on its way
    s.show();
    expect(s.covered()).toBe(true);
    expect(s.timers).toHaveLength(1);
    s.timers[0]!();
    expect(s.covered()).toBe(false);
    expect(COVER_MAX_MS).toBeLessThanOrEqual(5000);
  });

  it("a switch that fails uncovers the app and can try again next time", async () => {
    const s = setup({ ready: true });
    s.apply.mockRejectedValueOnce(new Error("no"));
    s.hide();
    await new Promise((r) => setTimeout(r, 0));
    expect(s.covered()).toBe(false);
    s.show();
    s.hide();
    await Promise.resolve();
    expect(s.apply).toHaveBeenCalledTimes(2);
  });
});

describe("applyWaitingUpdateAtLaunch", () => {
  function sw({ controller = true, waiting = true } = {}) {
    const listeners = new Map<string, () => void>();
    const postMessage = vi.fn();
    return {
      postMessage,
      fire: (type: string) => listeners.get(type)?.(),
      container: {
        controller: controller ? ({} as ServiceWorker) : null,
        getRegistration: async () => ({ waiting: waiting ? { postMessage } : null }) as never,
        addEventListener: (type: string, l: () => void) => listeners.set(type, l),
        removeEventListener: (type: string) => listeners.delete(type),
      } as never,
    };
  }
  const memoryStorage = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };

  it("switches to a waiting version and reloads once it has taken over", async () => {
    const w = sw();
    const reload = vi.fn();
    const pending = applyWaitingUpdateAtLaunch({ serviceWorker: w.container, storage: memoryStorage(), reload, setTimer: () => 0, clearTimer: () => undefined });
    await vi.waitFor(() => expect(w.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" }));
    w.fire("controllerchange");
    expect(await pending).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("starts as usual with nothing waiting, on a first visit, or when the switch does not happen in time", async () => {
    const reload = vi.fn();
    expect(await applyWaitingUpdateAtLaunch({ serviceWorker: sw({ waiting: false }).container, storage: memoryStorage(), reload })).toBe(false);
    expect(await applyWaitingUpdateAtLaunch({ serviceWorker: sw({ controller: false }).container, storage: memoryStorage(), reload })).toBe(false);
    let timeUp: (() => void) | null = null;
    const pending = applyWaitingUpdateAtLaunch({
      serviceWorker: sw().container,
      storage: memoryStorage(),
      reload,
      setTimer: (fn) => ((timeUp = fn), 0),
      clearTimer: () => undefined,
    });
    await vi.waitFor(() => expect(timeUp).not.toBeNull());
    timeUp!();
    expect(await pending).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("a switch slower than launch waits for still reloads into the new version when it lands, if nothing is open", async () => {
    const w = sw();
    const reload = vi.fn();
    const lateSwitch = vi.fn();
    const timers: Array<() => void> = [];
    const pending = applyWaitingUpdateAtLaunch({ serviceWorker: w.container, storage: memoryStorage(), reload, lateSwitch, setTimer: (fn) => (timers.push(fn), timers.length), clearTimer: () => undefined });
    await vi.waitFor(() => expect(w.postMessage).toHaveBeenCalled());
    timers.at(-1)!(); // the switch window ends
    expect(await pending).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    w.fire("controllerchange");
    expect(lateSwitch).toHaveBeenCalledTimes(1);
  });

  it("a reload switches to a waiting version too: reloading is where a student expects the new version", async () => {
    const w = sw();
    const reload = vi.fn();
    const pending = applyWaitingUpdateAtLaunch({ serviceWorker: w.container, storage: memoryStorage(), reload, navigationType: () => "reload", setTimer: () => 0, clearTimer: () => undefined });
    await vi.waitFor(() => expect(w.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" }));
    w.fire("controllerchange");
    expect(await pending).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("the reload into the new version does not switch again, and a back/forward visit is left alone", async () => {
    const storage = memoryStorage();
    let t = 1_000_000;
    const first = sw();
    const pending = applyWaitingUpdateAtLaunch({ serviceWorker: first.container, storage, reload: () => undefined, now: () => t, navigationType: () => "reload", setTimer: () => 0, clearTimer: () => undefined });
    await vi.waitFor(() => expect(first.postMessage).toHaveBeenCalled());
    first.fire("controllerchange");
    expect(await pending).toBe(true);
    t += 2_000;
    const after = sw();
    expect(await applyWaitingUpdateAtLaunch({ serviceWorker: after.container, storage, reload: vi.fn(), now: () => t, navigationType: () => "reload" })).toBe(false);
    expect(after.postMessage).not.toHaveBeenCalled();

    const back = sw();
    expect(await applyWaitingUpdateAtLaunch({ serviceWorker: back.container, storage: memoryStorage(), reload: vi.fn(), navigationType: () => "back_forward" })).toBe(false);
    expect(back.postMessage).not.toHaveBeenCalled();
  });

  it("a registration lookup that never answers cannot keep the app from starting", async () => {
    let timeUp: (() => void) | null = null;
    const hung = { controller: {}, getRegistration: () => new Promise(() => undefined), addEventListener: () => undefined, removeEventListener: () => undefined } as never;
    const pending = applyWaitingUpdateAtLaunch({ serviceWorker: hung, storage: memoryStorage(), reload: vi.fn(), setTimer: (fn) => ((timeUp = fn), 0), clearTimer: () => undefined });
    expect(timeUp).not.toBeNull();
    timeUp!();
    expect(await pending).toBe(false);
  });

  it("never twice in a row: a version that would not take over cannot trap the app in reloads", async () => {
    const storage = memoryStorage();
    let t = 1_000_000;
    const first = sw();
    void applyWaitingUpdateAtLaunch({ serviceWorker: first.container, storage, reload: () => undefined, now: () => t, setTimer: () => 0, clearTimer: () => undefined });
    await vi.waitFor(() => expect(first.postMessage).toHaveBeenCalled());
    t += 5_000;
    const second = sw();
    expect(await applyWaitingUpdateAtLaunch({ serviceWorker: second.container, storage, reload: () => undefined, now: () => t })).toBe(false);
    expect(second.postMessage).not.toHaveBeenCalled();
  });
});
