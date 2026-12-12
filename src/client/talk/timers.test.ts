import { afterEach, describe, expect, test, vi } from "vitest";
import { createTalkTimers } from "./timers";

/** A stand-in for the timer worker: it records what the page asks and fires when the test says so. */
class FakeWorker {
  static last: FakeWorker | null = null;
  onmessage: ((e: { data: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  started = new Map<number, number>();
  cancelled: number[] = [];
  terminated = false;
  constructor(readonly url: string) {
    FakeWorker.last = this;
  }
  postMessage(msg: { id: number; ms?: number }) {
    if (typeof msg.ms === "number") this.started.set(msg.id, msg.ms);
    else this.cancelled.push(msg.id);
  }
  fire(id: number) {
    this.onmessage?.({ data: id });
  }
  terminate() {
    this.terminated = true;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  FakeWorker.last = null;
});

describe("timers that keep time in a background tab", () => {
  test("run in a worker: fired when it posts back, cancelled there; disposing ends it", () => {
    vi.stubGlobal("Worker", FakeWorker);
    const timers = createTalkTimers();
    const worker = FakeWorker.last!;
    const fired: string[] = [];
    timers.after(() => fired.push("a"), 700);
    const cancelB = timers.after(() => fired.push("b"), 1000);
    expect([...worker.started.entries()]).toEqual([
      [1, 700],
      [2, 1000],
    ]);
    cancelB();
    expect(worker.cancelled).toEqual([2]);
    worker.fire(2); // too late: already cancelled
    worker.fire(1);
    worker.fire(1); // once only
    expect(fired).toEqual(["a"]);
    timers.dispose();
    expect(worker.terminated).toBe(true);
  });

  test("a worker that fails hands its timers to the page, each with the time it had left", () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    const timers = createTalkTimers();
    const fired: string[] = [];
    timers.after(() => fired.push("soon"), 500);
    timers.after(() => fired.push("later"), 2000);
    vi.advanceTimersByTime(300);
    FakeWorker.last!.onerror?.();
    vi.advanceTimersByTime(199);
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(fired).toEqual(["soon"]);
    timers.after(() => fired.push("new"), 100);
    vi.advanceTimersByTime(100);
    expect(fired).toEqual(["soon", "new"]);
    vi.advanceTimersByTime(1500);
    expect(fired).toEqual(["soon", "new", "later"]);
  });

  test("without workers, the page's own timers", () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", undefined);
    const timers = createTalkTimers();
    const fired: string[] = [];
    const cancel = timers.after(() => fired.push("x"), 100);
    timers.after(() => fired.push("y"), 100);
    cancel();
    vi.advanceTimersByTime(100);
    expect(fired).toEqual(["y"]);
  });
});
