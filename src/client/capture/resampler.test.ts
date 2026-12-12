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

  /** Peak amplitude (0..1) of a tone of `hz` after resampling one second of it, past the start. */
  function toneOut(hz: number, inputRate = 48_000): number {
    const r = new Resampler(inputRate, 16_000, 100);
    const input = Float32Array.from({ length: inputRate }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / inputRate));
    const frames = r.push(input);
    let peak = 0;
    for (const f of frames.slice(1)) for (const v of f.pcm) peak = Math.max(peak, Math.abs(v) / 0x7fff);
    return peak / 0.5;
  }

  it("passes the speech band unchanged at 48 and 44.1 kHz", () => {
    for (const hz of [300, 1000, 3000, 5500]) {
      expect(toneOut(hz), `${hz} Hz`).toBeGreaterThan(0.97);
      expect(toneOut(hz), `${hz} Hz`).toBeLessThan(1.03);
      expect(toneOut(hz, 44_100), `${hz} Hz at 44.1 kHz`).toBeGreaterThan(0.97);
    }
  });

  it("keeps sound above 8 kHz from folding back into the speech band (a box filter let it through)", () => {
    // 13 kHz would land on 3 kHz, 11 kHz on 5 kHz: at least 50 dB down.
    for (const hz of [11_000, 13_000, 15_000]) {
      expect(toneOut(hz), `${hz} Hz`).toBeLessThan(0.0032);
      expect(toneOut(hz, 44_100), `${hz} Hz at 44.1 kHz`).toBeLessThan(0.0032);
    }
  });

  it("gives the same samples however the input is chunked", () => {
    const input = Float32Array.from({ length: 9600 }, (_, i) => Math.sin(i / 7) * 0.3 + Math.sin(i / 2.1) * 0.2);
    const whole = new Resampler(48_000, 16_000, 100).push(input).map((f) => [...f.pcm]);
    const r = new Resampler(48_000, 16_000, 100);
    const parts: number[][] = [];
    for (let i = 0; i < input.length; i += 128) parts.push(...r.push(input.subarray(i, i + 128)).map((f) => [...f.pcm]));
    expect(parts).toEqual(whole);
  });

  it("at the same rate, passes samples through", () => {
    const r = new Resampler(16_000, 16_000, 100);
    const input = Float32Array.from({ length: 1600 }, (_, i) => ((i % 50) - 25) / 100);
    const [f] = r.push(input);
    // A constant delay of the filter's half-width (9 samples, about half a millisecond), nothing else.
    const delay = 9;
    expect(Math.abs(f!.pcm[100]! / 0x7fff - input[100 - delay]!)).toBeLessThan(0.001);
  });

  it("reports rms exactly 0 for digital silence", () => {
    const r = new Resampler(48_000, 16_000, 100);
    const [f] = r.push(new Float32Array(4800));
    expect(f?.rms).toBe(0);
  });
});
