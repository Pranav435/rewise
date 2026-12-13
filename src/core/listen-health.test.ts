import { describe, expect, test } from "vitest";
import { RECONNECT_BUFFER_MS } from "@shared/config";
import { CONNECTION_GRACE_MS, FAINT_RMS, ListenHealth, NO_VOICE_MAX_MS, NO_VOICE_MS, VOICE_RMS, frameRms } from "./listen-health";

/** Feeds `ms` of 100 ms frames from `from`, each with `rms(i)`, checking once a second; returns every check. */
function run(h: ListenHealth, from: number, ms: number, rms: (i: number) => number, opts: { online?: boolean; capturing?: boolean } = {}) {
  const checks = [];
  for (let t = 0; t < ms; t += 100) {
    h.frame(rms(t / 100), from + t);
    if ((t + 100) % 1000 === 0) checks.push({ at: from + t + 100, ...h.check(from + t + 100, opts.online ?? true, opts.capturing ?? true) });
  }
  return checks;
}

/** Speech-like faint sound: syllables rising and falling well below a desk-distance voice. */
const faintSpeech = (i: number) => (i % 3 === 0 ? 0.012 : i % 3 === 1 ? 0.005 : 0.002);
const loudSpeech = (i: number) => (i % 3 === 0 ? 0.08 : 0.03);
const silence = () => 0.0005;

function connected(start = 0): ListenHealth {
  const h = new ListenHealth(start);
  h.check(start, true, true);
  h.connection("open", start);
  return h;
}

describe("frameRms", () => {
  test("is 0 for silence and about 0.5 for a half-scale square wave", () => {
    expect(frameRms(new Int16Array(160))).toBe(0);
    expect(frameRms(Int16Array.from({ length: 160 }, (_, i) => (i % 2 ? 16384 : -16384)))).toBeCloseTo(0.5, 2);
    expect(frameRms(new Int16Array(0))).toBe(0);
  });
});

describe("no voice at the start", () => {
  test("15 s of near silence with the recogniser connected asks once, as silent", () => {
    const h = connected();
    const checks = run(h, 0, NO_VOICE_MS + 2000, silence);
    const asked = checks.filter((c) => c.noVoice);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.noVoice).toBe("silent");
    expect(asked[0]!.at).toBe(NO_VOICE_MS);
  });

  test("words heard count the 15 s again from the last word", () => {
    const h = connected();
    run(h, 0, 10_000, silence);
    h.heard(10_000);
    // Not at 15 s from the start: the last word was at 10 s.
    const checks = run(h, 10_000, NO_VOICE_MS + 2000, silence);
    const asked = checks.filter((c) => c.noVoice);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.at).toBe(10_000 + NO_VOICE_MS);
  });

  test("part-way through: talking, then 15 s without a word asks; words keep coming, it never does", () => {
    const h = connected();
    for (let t = 0; t < 60_000; t += 2000) {
      run(h, t, 2000, loudSpeech);
      h.heard(t + 2000);
    }
    expect(run(h, 60_000, 0, silence)).toEqual([]);
    const after = run(h, 60_000, NO_VOICE_MS + 2000, silence).filter((c) => c.noVoice);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ at: 60_000 + NO_VOICE_MS, noVoice: "silent" });
  });

  test("part-way through: still sounding like speech but no words made out asks as no-words", () => {
    const h = connected();
    run(h, 0, 5000, loudSpeech);
    h.heard(5000);
    const asked = run(h, 5000, NO_VOICE_MAX_MS + 1000, faintSpeech).find((c) => c.noVoice);
    expect(asked?.noVoice).toBe("no-words");
  });

  test("sound at a speaking level but no words: asks as no-words, after letting the last words arrive", () => {
    const h = connected();
    const checks = run(h, 0, NO_VOICE_MAX_MS + 1000, loudSpeech);
    const asked = checks.find((c) => c.noVoice);
    expect(asked?.noVoice).toBe("no-words");
    // A voice every frame: it waits past 15 s, up to the limit.
    expect(asked!.at).toBeGreaterThan(NO_VOICE_MS);
    expect(asked!.at).toBeLessThanOrEqual(NO_VOICE_MAX_MS + 1000);
  });

  test("time offline or with the recogniser down does not count: that is a network problem, not silence", () => {
    const h = new ListenHealth(0);
    // Never connected for 20 s.
    expect(run(h, 0, 20_000, silence).some((c) => c.noVoice)).toBe(false);
    h.connection("open", 20_000);
    const checks = run(h, 20_000, NO_VOICE_MS + 1000, silence);
    expect(checks.find((c) => c.noVoice)?.at).toBe(20_000 + NO_VOICE_MS);
  });

  test("offline time does not count either", () => {
    const h = connected();
    expect(run(h, 0, 20_000, silence, { online: false }).some((c) => c.noVoice)).toBe(false);
  });

  test("past 15 s and waiting on a voice's words when the network drops: it does not ask until the connection is back", () => {
    const h = connected();
    // Talking, no words back yet: it waits past 15 s for them.
    expect(run(h, 0, NO_VOICE_MS + 2000, loudSpeech).some((c) => c.noVoice)).toBe(false);
    // Offline, then the connection drops too, and the student pauses: not a question about their voice.
    const from = NO_VOICE_MS + 2000;
    expect(run(h, from, 3000, silence, { online: false }).some((c) => c.noVoice)).toBe(false);
    h.connection("reconnecting", from + 3000);
    expect(run(h, from + 3000, 3000, silence).some((c) => c.noVoice)).toBe(false);
    // Back: still nothing heard, so now it asks.
    h.connection("open", from + 6000);
    expect(run(h, from + 6000, 2000, silence).find((c) => c.noVoice)?.noVoice).toBe("no-words");
  });

  test("after a resume it may ask again if still nothing is heard", () => {
    const h = connected();
    expect(run(h, 0, NO_VOICE_MS + 1000, silence).filter((c) => c.noVoice)).toHaveLength(1);
    h.resumed(40_000);
    const again = run(h, 40_000, NO_VOICE_MS + 1000, silence).filter((c) => c.noVoice);
    expect(again).toHaveLength(1);
  });

  test("a long gap between checks (a stalled timer) counts as one check, never as 15 s of silence", () => {
    const h = connected();
    h.check(1000, true, true);
    expect(h.check(61_000, true, true).noVoice).toBeNull();
  });

  test("turned off (the demo recogniser) it never asks", () => {
    const h = new ListenHealth(0, false);
    h.connection("open", 0);
    expect(run(h, 0, 40_000, silence).some((c) => c.noVoice)).toBe(false);
  });
});

describe("notices", () => {
  test("offline shows at once, and says audio is being lost after the buffer runs out", () => {
    const h = connected();
    const checks = run(h, 0, RECONNECT_BUFFER_MS + 3000, loudSpeech, { online: false });
    expect(checks[0]!.notice).toBe("offline");
    expect(checks[checks.length - 1]!.notice).toBe("offline-losing");
    // Back online: gone.
    expect(h.check(RECONNECT_BUFFER_MS + 4000, true, true).notice).toBeNull();
  });

  test("a dropped connection shows only after a short grace, then says audio is being lost", () => {
    const h = connected();
    run(h, 0, 2000, loudSpeech);
    h.heard(2000);
    h.connection("reconnecting", 2000);
    expect(h.check(2000 + CONNECTION_GRACE_MS - 500, true, true).notice).toBeNull();
    expect(h.check(2000 + CONNECTION_GRACE_MS, true, true).notice).toBe("reconnecting");
    expect(h.check(2000 + RECONNECT_BUFFER_MS + 1000, true, true).notice).toBe("reconnecting-losing");
    h.connection("open", 2000 + RECONNECT_BUFFER_MS + 1500);
    expect(h.check(2000 + RECONNECT_BUFFER_MS + 2000, true, true).notice).toBeNull();
  });

  test("a recogniser that has not opened yet shows as reconnecting after the grace", () => {
    const h = new ListenHealth(0);
    expect(h.check(1000, true, true).notice).toBeNull();
    expect(h.check(CONNECTION_GRACE_MS + 100, true, true).notice).toBe("reconnecting");
  });

  test("faint speech-like sound with no words shows the quiet notice; a clear voice or words clear it", () => {
    const h = connected();
    h.heard(0); // not the start-of-session question
    const faint = run(h, 0, 10_000, faintSpeech);
    expect(faint[faint.length - 1]!.notice).toBe("quiet");
    // The notice does not flicker on for a single check.
    expect(faint[0]!.notice).toBeNull();
    const loud = run(h, 10_000, 10_000, loudSpeech);
    expect(loud[loud.length - 1]!.notice).toBeNull();
  });

  test("words heard recently mean the voice is getting through: no quiet notice", () => {
    const h = connected();
    for (let t = 0; t < 10_000; t += 100) {
      h.frame(faintSpeech(t / 100), t);
      if (t % 2000 === 0) h.heard(t);
    }
    expect(h.check(10_000, true, true).notice).toBeNull();
    expect(h.check(11_000, true, true).notice).toBeNull();
  });

  test("a steady faint noise (a fan) while the student is silent is not called a faint voice", () => {
    const h = connected();
    h.heard(0);
    const fan = run(h, 0, 12_000, () => FAINT_RMS * 2);
    expect(fan.every((c) => c.notice === null)).toBe(true);
  });

  test("silence is not a faint voice", () => {
    const h = connected();
    h.heard(0);
    expect(run(h, 0, 12_000, silence).every((c) => c.notice === null)).toBe(true);
  });

  test("paused (no frames flowing): no quiet notice", () => {
    const h = connected();
    h.heard(0);
    run(h, 0, 10_000, faintSpeech);
    expect(h.check(10_500, true, false).notice).toBeNull();
  });

  test("the thresholds keep a desk-distance voice well clear of faint", () => {
    expect(VOICE_RMS).toBeGreaterThan(FAINT_RMS * 4);
  });
});
