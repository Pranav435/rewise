import { describe, expect, it, vi } from "vitest";
import { InterruptionTracker, SilenceDetector } from "./interruption";

describe("InterruptionTracker", () => {
  it("fires once for overlapping causes and recovers when the last clears", () => {
    const onI = vi.fn();
    const onR = vi.fn();
    const t = new InterruptionTracker(onI, onR);
    t.raise("page-hidden");
    t.raise("track-muted");
    expect(onI).toHaveBeenCalledTimes(1);
    t.clear("page-hidden");
    expect(onR).not.toHaveBeenCalled();
    t.clear("track-muted");
    expect(onR).toHaveBeenCalledTimes(1);
  });
});

describe("SilenceDetector", () => {
  it("flags exact-zero audio after more than 20 s and clears on sound", () => {
    const d = new SilenceDetector();
    const results = Array.from({ length: 201 }, () => d.feed(0, 100));
    expect(results.filter((r) => r === "silent")).toHaveLength(1);
    expect(results[200]).toBe("silent");
    expect(d.feed(0.001, 100)).toBe("audible");
  });
  it("does not flag 10 s of zeros", () => {
    const d = new SilenceDetector();
    const results = Array.from({ length: 100 }, () => d.feed(0, 100));
    expect(results.every((r) => r === null)).toBe(true);
  });
  it("drives the tracker: pause at 25 s of zeros, auto-recover when frames return, real mute is separate", () => {
    const onI = vi.fn();
    const onR = vi.fn();
    const t = new InterruptionTracker(onI, onR);
    const d = new SilenceDetector();
    const feed = (rms: number) => {
      const r = d.feed(rms, 100);
      if (r === "silent") t.raise("digital-silence");
      else if (r === "audible") t.clear("digital-silence");
    };
    for (let i = 0; i < 100; i++) feed(0);
    expect(onI).not.toHaveBeenCalled();
    for (let i = 0; i < 150; i++) feed(0);
    expect(onI).toHaveBeenCalledWith("track-muted", 20_000); // back-dated to when the zeros began
    feed(0.01);
    expect(onR).toHaveBeenCalledTimes(1);
    // a real mute is not cleared by sound
    t.raise("track-muted");
    feed(0.01);
    expect(onR).toHaveBeenCalledTimes(1);
    t.clear("track-muted");
    expect(onR).toHaveBeenCalledTimes(2);
  });
  it("never flags quiet-but-nonzero audio", () => {
    const d = new SilenceDetector();
    for (let i = 0; i < 100; i++) expect(d.feed(1e-6, 100)).toBeNull();
  });
});
