import { describe, expect, it, vi } from "vitest";
import { startUpdateChecks } from "./idle-update";

function setup(busy = false) {
  const docListeners: Array<() => void> = [];
  const winListeners: Array<() => void> = [];
  const doc = {
    visibilityState: "visible" as DocumentVisibilityState,
    addEventListener: (_: string, l: () => void) => docListeners.push(l),
    removeEventListener: () => undefined,
  };
  let t = 0;
  let tick: () => void = () => undefined;
  const update = vi.fn(async () => undefined);
  let isBusy = busy;
  const stop = startUpdateChecks({
    getRegistration: () => ({ update }),
    isBusy: () => isBusy,
    now: () => t,
    doc: doc as never,
    win: { addEventListener: (_: string, l: () => void) => winListeners.push(l), removeEventListener: () => undefined } as never,
    setInterval: (fn) => {
      tick = fn;
      return 1;
    },
    clearInterval: () => undefined,
  });
  return {
    doc,
    update,
    stop,
    resume: () => docListeners.forEach((l) => l()),
    online: () => winListeners.forEach((l) => l()),
    tick: () => tick(),
    advance: (ms: number) => (t += ms),
    setBusy: (v: boolean) => (isBusy = v),
  };
}

describe("update checks", () => {
  it("checks on every return to the app, at most once per 5 minutes", () => {
    const s = setup();
    s.resume();
    s.resume();
    expect(s.update).toHaveBeenCalledTimes(1);
    s.advance(4 * 60_000);
    s.resume();
    expect(s.update).toHaveBeenCalledTimes(1);
    s.advance(2 * 60_000);
    s.resume();
    expect(s.update).toHaveBeenCalledTimes(2);
  });

  it("also checks when the phone is back online and every half hour while open", () => {
    const s = setup();
    s.online();
    expect(s.update).toHaveBeenCalledTimes(1);
    s.advance(30 * 60_000);
    s.tick();
    expect(s.update).toHaveBeenCalledTimes(2);
  });

  it("never during a live session or while the app is in the background", () => {
    const s = setup(true);
    s.resume();
    s.tick();
    expect(s.update).not.toHaveBeenCalled();
    s.setBusy(false);
    s.doc.visibilityState = "hidden";
    s.resume();
    expect(s.update).not.toHaveBeenCalled();
    s.doc.visibilityState = "visible";
    s.resume();
    expect(s.update).toHaveBeenCalledTimes(1);
  });
});
