import { describe, expect, test } from "vitest";
import {
  analyseAudioCheck,
  analyseEcho,
  ECHO_BURST_MS,
  ECHO_BURSTS,
  ECHO_LEAD_MS,
  ECHO_SPACING_MS,
  fitRt60,
  type AudioCheckRecording,
} from "./audio-check";

const RATE = 16_000;

/** Seeded uniform noise in -1..1 (mulberry32), so every run hears the same room. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

/** Uniform noise has RMS 1/sqrt(3): this scales it to the RMS of `db` dBFS. */
const amp = (db: number) => 10 ** (db / 20) * Math.sqrt(3);

function noise(ms: number, db: number, seed = 1): Float32Array {
  const r = rng(seed);
  const out = new Float32Array((RATE * ms) / 1000);
  const a = amp(db);
  for (let i = 0; i < out.length; i++) out[i] = r() * a;
  return out;
}

function mix(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts[0]!.length);
  for (const p of parts) for (let i = 0; i < out.length; i++) out[i]! += p[i] ?? 0;
  return out;
}

/** Speech-like: noise whose loudness swells and falls about four times a second (syllables), with short gaps. */
function speech(ms: number, db: number, seed = 2): Float32Array {
  const r = rng(seed);
  const out = new Float32Array((RATE * ms) / 1000);
  const a = amp(db) * 1.6; // the envelope averages below 1: this puts the loud parts near `db`
  for (let i = 0; i < out.length; i++) {
    const t = i / RATE;
    const env = Math.max(0, Math.sin(2 * Math.PI * 4 * t)) ** 0.7;
    out[i] = r() * a * env;
  }
  return out;
}

/** Background noise that comes and goes like people talking in the next room or a TV. */
function chatter(ms: number, db: number, seed = 3): Float32Array {
  const r = rng(seed);
  const out = new Float32Array((RATE * ms) / 1000);
  const a = amp(db) * 1.6;
  for (let i = 0; i < out.length; i++) {
    const t = i / RATE;
    const env = 0.08 + Math.max(0, Math.sin(2 * Math.PI * 1.3 * t) * Math.sin(2 * Math.PI * 3.1 * t));
    out[i] = r() * a * env;
  }
  return out;
}

/**
 * What the microphone hears while the bursts play: each burst at `db`, then a tail falling 60 dB in `rt60` seconds,
 * all arriving `latencyMs` after they were scheduled, over the room's noise.
 */
function bursts(rt60: number, db: number, noiseDb: number, latencyMs = 43, seed = 4): Float32Array {
  const total = ECHO_LEAD_MS + ECHO_BURSTS * ECHO_SPACING_MS + 400;
  const out = noise(total, noiseDb, seed + 100);
  const r = rng(seed);
  const a = amp(db);
  for (let b = 0; b < ECHO_BURSTS; b++) {
    const start = Math.round((RATE * (ECHO_LEAD_MS + latencyMs + b * ECHO_SPACING_MS)) / 1000);
    const burstLen = Math.round((RATE * ECHO_BURST_MS) / 1000);
    const tailLen = Math.round(RATE * Math.min(rt60 * 1.2, (ECHO_SPACING_MS - ECHO_BURST_MS) / 1000));
    for (let i = 0; i < burstLen + tailLen; i++) {
      const env = i < burstLen ? 1 : Math.exp((-6.91 * (i - burstLen)) / RATE / rt60);
      const k = start + i;
      if (k < out.length) out[k]! += r() * a * env;
    }
  }
  return out;
}

function recording(over: Partial<AudioCheckRecording> = {}): AudioCheckRecording {
  const room = -70;
  return {
    rate: RATE,
    quiet: noise(3000, room, 11),
    voice: mix(noise(5000, room, 12), speech(5000, -26)),
    echo: bursts(0.3, -20, room),
    ...over,
  };
}

describe("sound check: the microphone", () => {
  test("a clear voice in a quiet, furnished room is good to go", () => {
    const r = analyseAudioCheck(recording());
    expect(r.mic).toBe("good");
    expect(r.noise).toBe("quiet");
    expect(r.noiseKind).toBeNull();
    expect(r.echo).toBe("fine");
    expect(r.speaker).toBe("heard");
    expect(r.overall).toBe("good");
    expect(r.measured.snrDb!).toBeGreaterThan(30);
  });

  test("nothing but the room while reading: the microphone did not hear the student", () => {
    const r = analyseAudioCheck(recording({ voice: noise(5000, -70, 13) }));
    expect(r.mic).toBe("none");
    expect(r.measured.voiceDb).toBeNull();
    expect(r.overall).toBe("poor");
  });

  test("a voice from across the room is faint", () => {
    const r = analyseAudioCheck(
      recording({ quiet: noise(3000, -80, 11), voice: mix(noise(5000, -80, 12), speech(5000, -56)) }),
    );
    expect(r.mic).toBe("faint");
    expect(r.overall).toBe("fair");
  });

  test("talking during the quiet step does not hide the voice", () => {
    // The quiet recording caught the student (or a door): its usual level is far over the room between words.
    const r = analyseAudioCheck(recording({ quiet: mix(noise(3000, -70, 11), noise(3000, -30, 14)) }));
    expect(r.mic).toBe("good");
    expect(r.measured.voiceDb).not.toBeNull();
  });

  test("a voice that hits full scale is too loud", () => {
    const voice = speech(5000, -26).map((v) => Math.max(-1, Math.min(1, v * 40)));
    const r = analyseAudioCheck(recording({ voice: mix(noise(5000, -70, 12), voice) }));
    expect(r.mic).toBe("loud");
    expect(r.measured.clippedShare).toBeGreaterThan(0.002);
  });
});

describe("sound check: the room's noise", () => {
  test("a loud steady hum (a fan) is noisy and steady", () => {
    const r = analyseAudioCheck(
      recording({ quiet: noise(3000, -34, 21), voice: mix(noise(5000, -34, 22), speech(5000, -24)) }),
    );
    expect(r.noise).toBe("noisy");
    expect(r.noiseKind).toBe("steady");
    expect(r.overall).toBe("poor");
  });

  test("a softer hum is some noise, not too much", () => {
    const r = analyseAudioCheck(
      recording({ quiet: noise(3000, -47, 21), voice: mix(noise(5000, -47, 22), speech(5000, -22)) }),
    );
    expect(r.noise).toBe("some");
    expect(r.noiseKind).toBe("steady");
    expect(r.overall).toBe("fair");
  });

  test("voices or a TV in the background read as changing noise", () => {
    const r = analyseAudioCheck(
      recording({ quiet: chatter(3000, -40, 31), voice: mix(chatter(5000, -40, 32), speech(5000, -26)) }),
    );
    expect(r.noise).not.toBe("quiet");
    expect(r.noiseKind).toBe("changing");
  });

  test("a voice barely over the noise is noisy even when the noise itself is moderate", () => {
    const r = analyseAudioCheck(
      recording({ quiet: noise(3000, -52, 41), voice: mix(noise(5000, -52, 42), speech(5000, -42)) }),
    );
    expect(r.measured.snrDb!).toBeLessThan(15);
    expect(r.noise).toBe("noisy");
  });
});

describe("sound check: speaker and echo", () => {
  test.each([
    [0.25, "fine"],
    [0.8, "some"],
    [1.6, "echoey"],
  ] as const)("a room with an RT60 of %s s is %s", (rt60, verdict) => {
    const r = analyseAudioCheck(recording({ echo: bursts(rt60, -18, -70) }));
    expect(r.speaker).toBe("heard");
    expect(r.measured.burstsHeard).toBe(ECHO_BURSTS);
    expect(r.echo).toBe(verdict);
    // Within a third of the true figure: plenty to tell a furnished room from a bare one.
    expect(r.measured.rt60!).toBeGreaterThan(rt60 * 0.67);
    expect(r.measured.rt60!).toBeLessThan(rt60 * 1.33);
  });

  test("the delay from speaker to microphone does not matter", () => {
    for (const latency of [5, 120, 260]) {
      const { rt60 } = analyseEcho(bursts(0.8, -18, -70, latency), RATE);
      expect(rt60!).toBeGreaterThan(0.55);
      expect(rt60!).toBeLessThan(1.1);
    }
  });

  test("bursts the microphone never heard: speaker not heard, echo unknown", () => {
    const r = analyseAudioCheck(recording({ echo: noise(3500, -70, 51) }));
    expect(r.speaker).toBe("not-heard");
    expect(r.echo).toBe("unknown");
    expect(r.overall).toBe("fair");
  });

  test("bursts barely over a noisy room are heard, but leave too little range to measure echo", () => {
    const r = analyseAudioCheck(
      recording({ quiet: noise(3000, -45, 61), voice: mix(noise(5000, -45, 62), speech(5000, -15)), echo: bursts(0.6, -29, -45) }),
    );
    expect(r.speaker).toBe("heard");
    expect(r.echo).toBe("unknown");
  });

  test("the bursts are measured against the raw room, not the cleaned-up quiet recording", () => {
    // Noise suppression made the quiet recording silent; the raw microphone hears the fan at -45. The fan's floor is
    // not reverberation: the room still reads as fine.
    const r = analyseAudioCheck(recording({ quiet: noise(3000, -85, 11), echo: bursts(0.3, -5, -45) }));
    expect(r.speaker).toBe("heard");
    expect(r.measured.rawNoiseDb!).toBeGreaterThan(-47);
    expect(r.measured.rawNoiseDb!).toBeLessThan(-40);
    expect(r.echo).not.toBe("echoey");
    expect(r.measured.rt60 === null || r.measured.rt60 < 0.6).toBe(true);
  });

  test("a check without the bursts says nothing about the speaker or echo", () => {
    const r = analyseAudioCheck(recording({ echo: null }));
    expect(r.speaker).toBe("unknown");
    expect(r.echo).toBe("unknown");
    expect(r.overall).toBe("good");
  });

  test("fitRt60 reads a straight decay exactly and refuses too short a range", () => {
    // 5 ms windows falling 0.3 dB each: 60 dB/s, an RT60 of 1 s.
    const decay = Array.from({ length: 120 }, (_, i) => -20 - 0.3 * i);
    expect(fitRt60(decay, -90)).toBeCloseTo(1, 2);
    expect(fitRt60(decay, -38)).toBeNull();
  });
});
