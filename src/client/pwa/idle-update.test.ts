import { describe, expect, it, vi } from "vitest";
import { startIdleUpdateChecks } from "./idle-update";

function setup(idle = true) {
  const listeners: Array<() => void> = [];
  const doc = {
    visibilityState: "visible" as DocumentVisibilityState,
    addEventListener: (_: string, l: () => void) => listeners.push(l),
    removeEventListener: () => undefined,
  };
  let t = 0;
  const update = vi.fn(async () => undefined);
  let isIdle = idle;
  startIdleUpdateChecks({
    getRegistration: () => ({ update }),
    isIdleOnHome: () => isIdle,
    now: () => t,
    doc: doc as never,
  });
  const fire = () => listeners.forEach((l) => l());
  return { doc, update, fire, advance: (ms: number) => (t += ms), setIdle: (v: boolean) => (isIdle = v) };
}

describe("idle update checks", () => {
  it("updates when visible and idle, at most once per 30 minutes", () => {
    const s = setup();
    s.fire();
    s.fire();
    expect(s.update).toHaveBeenCalledTimes(1);
    s.advance(29 * 60_000);
    s.fire();
    expect(s.update).toHaveBeenCalledTimes(1);
    s.advance(2 * 60_000);
    s.fire();
    expect(s.update).toHaveBeenCalledTimes(2);
  });

  it("does nothing when not idle on home or when hidden", () => {
    const s = setup(false);
    s.fire();
    expect(s.update).not.toHaveBeenCalled();
    s.setIdle(true);
    s.doc.visibilityState = "hidden";
    s.fire();
    expect(s.update).not.toHaveBeenCalled();
  });
});
