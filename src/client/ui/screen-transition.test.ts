// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createFakeController } from "./testing/fake-controller";
import { createHeldState } from "./screen-transition";

describe("held state transitions", () => {
  it("a change into the session screen while a transition is pending skips it and applies at once", () => {
    const c = createFakeController({ status: "idle" });
    const skip = vi.fn();
    const starter = vi.fn(() => ({ finished: Promise.reject(new Error("skipped")), skipTransition: skip }));
    const held = createHeldState(c, () => starter, document.documentElement);
    held.connect();
    c.setState({ status: "priming" }); // home -> priming: animated, callback never called by this fake
    expect(starter).toHaveBeenCalledTimes(1);
    expect(held.getState().status).toBe("idle");
    c.setState({ status: "listening" }); // priming -> session: must not wait
    expect(skip).toHaveBeenCalled();
    expect(held.getState().status).toBe("listening");
  });

  it("a rejected finished promise does not surface as an unhandled rejection", async () => {
    const c = createFakeController({ status: "idle" });
    const starter = (cb: () => void) => {
      cb();
      return { finished: Promise.reject(new Error("aborted")) };
    };
    const held = createHeldState(c, () => starter, document.documentElement);
    held.connect();
    c.setState({ status: "report" });
    await new Promise((r) => setTimeout(r, 0));
    expect(held.getState().status).toBe("report");
  });
});
