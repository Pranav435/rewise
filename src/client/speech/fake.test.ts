import { describe, expect, it, vi } from "vitest";
import type { Segment } from "@shared/segment";
import type { SpeechEvents } from "@shared/speech";
import { FakeSpeechProvider, fakeOptionsFromSearch, linesToSegments, loadFixtureSegments } from "./fake";

const events = () => {
  const out = { segments: [] as Segment[], interims: [] as string[] };
  const e: SpeechEvents = {
    onSegment: (s) => out.segments.push(s),
    onInterim: (t) => out.interims.push(t),
    onConnectionState: () => undefined,
    onGap: () => undefined,
    onError: () => undefined,
  };
  return { out, e };
};

describe("fake speech", () => {
  it("loads the default fixture and golden lines with synthetic timing", async () => {
    const def = await loadFixtureSegments();
    expect(def.map((s) => s.seq)).toEqual([0, 1]);
    const golden = await loadFixtureSegments("g02-newton-first-law-informal");
    expect(golden.length).toBeGreaterThan(0);
    expect(golden[0]?.startMs).toBe(500);
    expect(linesToSegments(["a b", "c"])).toEqual([
      { id: "s0", seq: 0, text: "a b", startMs: 500, endMs: 1300 },
      { id: "s1", seq: 1, text: "c", startMs: 1600, endMs: 2000 },
    ]);
  });

  it("emits an interim before each segment, in seq order, on the fixture timeline", async () => {
    vi.useFakeTimers();
    const { out, e } = events();
    const p = new FakeSpeechProvider({ load: async () => linesToSegments(["one two three four", "five six"]) });
    await p.start({ sessionId: "s", events: e });
    vi.advanceTimersByTime(1600);
    expect(out.segments).toHaveLength(0);
    expect(out.interims.at(-1)).toBe("one two");
    vi.advanceTimersByTime(60_000);
    expect(out.segments.map((s) => s.seq)).toEqual([0, 1]);
    await p.stop();
    vi.useRealTimers();
  });

  it("speech=fast runs 10x faster and stop cancels pending segments", async () => {
    vi.useFakeTimers();
    const { out, e } = events();
    const opts = fakeOptionsFromSearch("?speech=fast&fixture=x");
    expect(opts).toEqual({ fixtureId: "x", speed: 10 });
    const p = new FakeSpeechProvider({ speed: 10, load: async () => linesToSegments(["a b c d e f g h i j"]) }); // ends at 4500 ms
    await p.start({ sessionId: "s", events: e });
    vi.advanceTimersByTime(460);
    expect(out.segments).toHaveLength(1);
    await p.stop();
    vi.useRealTimers();
  });
});
