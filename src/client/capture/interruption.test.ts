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
  it("flags exact-zero audio after more than 3 s and clears on sound", () => {
    const d = new SilenceDetector(3000);
    const results = Array.from({ length: 31 }, () => d.feed(0, 100));
    expect(results.filter((r) => r === "silent")).toHaveLength(1);
    expect(results[30]).toBe("silent");
    expect(d.feed(0.001, 100)).toBe("audible");
  });
  it("never flags quiet-but-nonzero audio", () => {
    const d = new SilenceDetector(3000);
    for (let i = 0; i < 100; i++) expect(d.feed(1e-6, 100)).toBeNull();
  });
});
