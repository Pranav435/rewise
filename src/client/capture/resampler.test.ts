import { describe, expect, it } from "vitest";
import { Resampler } from "./resampler";

describe("Resampler", () => {
  it("emits one 1600-sample frame per 100 ms at 48 kHz regardless of chunk size", () => {
    const r = new Resampler(48_000, 16_000, 100);
    const frames = [];
    for (let i = 0; i < 100; i++) frames.push(...r.push(new Float32Array(128).fill(0.5)));
    // 12800 input samples = 266.7 ms -> 2 frames
    expect(frames).toHaveLength(2);
    expect(frames[0]?.pcm).toHaveLength(1600);
    expect(frames[0]?.pcm[10]).toBe(Math.round(0.5 * 0x7fff));
    expect(frames[0]?.rms).toBeCloseTo(0.5, 5);
  });

  it("handles non-integer ratios (44.1 kHz) without drifting", () => {
    const r = new Resampler(44_100, 16_000, 100);
    let n = 0;
    for (let i = 0; i < 441; i++) n += r.push(new Float32Array(100)).length; // 44100 samples = 1 s
    expect(n).toBe(10);
  });

  it("reports rms exactly 0 for digital silence", () => {
    const r = new Resampler(48_000, 16_000, 100);
    const [f] = r.push(new Float32Array(4800));
    expect(f?.rms).toBe(0);
  });
});
