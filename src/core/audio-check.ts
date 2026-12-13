/**
 * The sound check: what three short recordings say about the microphone, the speaker and the room. Pure, so it runs
 * in node tests on made-up signals; src/client/capture/audio-check.ts makes the recordings.
 *
 * The quiet and voice recordings go through exactly what a session uses (src/client/capture/mic.ts: the browser's
 * noise suppression, echo cancellation and gain control, and Rewise's high-pass filter), so the verdicts are about
 * what Rewise will hear: a steady fan the noise suppression removes is no longer "too noisy" (owner, 2026-12-13: the
 * check said too noisy, and found the voice only some of the time, while listening to the raw microphone). Levels are
 * in dBFS (0 is full scale); comparisons lean on the gap between voice and background (the signal-to-noise ratio),
 * and use absolute levels only at the extremes.
 *
 * The echo recording alone is of the raw microphone (echo cancellation would remove the bursts), so it is measured
 * against its own lead: ECHO_LEAD_MS of the raw room before the first burst.
 *
 *  1. quiet: a few seconds with nobody talking, for the room's own noise, and whether it is steady (a fan, an air
 *     conditioner) or rises and falls (people talking, a TV, traffic).
 *  2. voice: the student reads a sentence aloud, for how loud they come through against that noise, and clipping.
 *  3. echo: short bursts of noise played through the speaker. Hearing them proves the speaker and microphone work
 *     together; how fast each dies away after it stops gives the room's reverberation time (the interrupted-noise
 *     method of ISO 3382: the decay is fitted from 5 dB below its start, and RT60 is the time to fall 60 dB).
 *
 * Owner's request, 2026-12-13: "check if audio works both ways ... tell the user if their environment is too
 * noisy/echoy/not ideal".
 */

/** Recordings come at the capture rate (src/shared/config.ts CAPTURE_SAMPLE_RATE). */
export interface AudioCheckRecording {
  rate: number;
  /** Nobody talking. */
  quiet: Float32Array;
  /** The student reading the sentence. */
  voice: Float32Array;
  /** The test bursts and what followed them; null when the check did not play them (or could not). */
  echo: Float32Array | null;
}

/** The test bursts the runner plays: each this long, starting this far apart. */
export const ECHO_BURST_MS = 80;
export const ECHO_SPACING_MS = 700;
export const ECHO_BURSTS = 3;
/** The echo recording starts this long before the first burst: the raw room, which the bursts are measured against. */
export const ECHO_LEAD_MS = 1000;

export type MicVerdict = "good" | "faint" | "loud" | "none";
export type NoiseVerdict = "quiet" | "some" | "noisy";
export type NoiseKind = "steady" | "changing";
export type EchoVerdict = "fine" | "some" | "echoey" | "unknown";
export type SpeakerVerdict = "heard" | "not-heard" | "unknown";
export type Overall = "good" | "fair" | "poor";

export interface AudioCheckResult {
  mic: MicVerdict;
  noise: NoiseVerdict;
  /** What the background noise is like, when there is enough of it to matter. */
  noiseKind: NoiseKind | null;
  echo: EchoVerdict;
  speaker: SpeakerVerdict;
  overall: Overall;
  /** The measurements behind the verdicts, for tests and the curious. */
  measured: {
    /** The background's usual level and its loud moments (median and 90th percentile), dBFS. */
    noiseDb: number;
    noiseLoudDb: number;
    /** How much the background rises and falls: its 90th less its 10th percentile, in dB. */
    noiseSpreadDb: number;
    voiceDb: number | null;
    /** The voice's loud parts over the background's loud moments. */
    snrDb: number | null;
    clippedShare: number;
    /** Seconds; null when it could not be measured. */
    rt60: number | null;
    burstsHeard: number;
    /** The raw room before the bursts (loud moments, dBFS); null without the speaker test. */
    rawNoiseDb: number | null;
  };
}

/* ------------------------------------------------------------------ thresholds */

/** Analysis windows. */
const WIN_MS = 20;
const DECAY_WIN_MS = 5;
/** Skipped at the start of each recording: the tap, the microphone settling, the cue tone. */
export const SETTLE_MS = 400;
/** Silence: below anything a real microphone reports (digital zero is -inf). */
const FLOOR_DB = -100;

/** A window counts as voice when it is this far over the background's median. */
const VOICED_OVER_NOISE_DB = 10;
/** Less than this much of the reading heard as voice: the microphone did not hear the student. */
const MIN_VOICED_SHARE = 0.08;
/** Voice this far over the background reads cleanly; under the lower figure the recogniser starts to miss words. */
const GOOD_SNR_DB = 25;
const POOR_SNR_DB = 15;
/** The background alone, at the raw microphone: from about here a room is noisy whatever the voice does. */
const NOISY_FLOOR_DB = -38;
const SOME_FLOOR_DB = -50;
/** A voice under this (raw, about 0.004 RMS) is faint even in a silent room: across the room, or a whisper. */
const FAINT_VOICE_DB = -48;
/** Samples at full scale: more than this share of the reading, and the voice distorts. */
const CLIP_LEVEL = 0.985;
const CLIP_SHARE = 0.002;
/** Background whose loudness swings this much (dB, p90 - p10) is changing (voices, a TV) rather than a steady hum. */
const CHANGING_SPREAD_DB = 10;
/** A burst is heard when it stands this far over the background's loud moments... */
const BURST_OVER_NOISE_DB = 15;
/** ...having risen at least this much within this long. */
const RISE_DB = 10;
const RISE_WITHIN_MS = 30;
/** Reverberation time: under the first figure a room is fine for speech, over the second it is echoey. */
const RT60_SOME = 0.6;
const RT60_ECHOEY = 1.0;
/** At least this much decay range is needed to fit a slope (a T10); a T20 is used when there is room for it. */
const MIN_FIT_RANGE_DB = 10;

/* ------------------------------------------------------------------ helpers */

/** Level of each consecutive window, in dBFS (the window's RMS). */
export function windowLevels(samples: Float32Array, rate: number, winMs: number, fromMs = 0): number[] {
  const n = Math.max(1, Math.round((rate * winMs) / 1000));
  const start = Math.min(samples.length, Math.round((rate * fromMs) / 1000));
  const out: number[] = [];
  for (let i = start; i + n <= samples.length; i += n) {
    let sum = 0;
    for (let j = i; j < i + n; j++) sum += samples[j]! * samples[j]!;
    out.push(toDb(sum / n));
  }
  return out;
}

/** Mean power (not RMS) to dB. */
function toDb(power: number): number {
  return power > 0 ? Math.max(FLOOR_DB, 10 * Math.log10(power)) : FLOOR_DB;
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return FLOOR_DB;
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[i]!;
}

/* ------------------------------------------------------------------ the three parts */

/**
 * The room with nobody talking. `noiseDb` is its usual level (the median window), what a voice has to rise above to
 * count as voice; `loudDb` its loud moments (the 90th percentile), which is what drowns words out, so the verdicts use
 * that: a room that is quiet most of the time but has someone talking in it now and then is not a quiet room.
 */
export function analyseQuiet(quiet: Float32Array, rate: number): { noiseDb: number; loudDb: number; spreadDb: number } {
  const levels = windowLevels(quiet, rate, WIN_MS, SETTLE_MS);
  const loudDb = percentile(levels, 90);
  return { noiseDb: percentile(levels, 50), loudDb, spreadDb: loudDb - percentile(levels, 10) };
}

/**
 * The reading. A window is voice when it stands over the background; the background is the quiet recording's usual
 * level, or the pauses between the reading's own words (its 10th percentile) when those are quieter: a student who
 * spoke during the quiet step, or a background that dropped, must not hide the voice.
 */
export function analyseVoice(
  voice: Float32Array,
  rate: number,
  noiseDb: number,
): { voiced: boolean; voiceDb: number | null; clippedShare: number } {
  const levels = windowLevels(voice, rate, WIN_MS, SETTLE_MS);
  const background = Math.min(noiseDb, percentile(levels, 10));
  const over = levels.filter((l) => l >= background + VOICED_OVER_NOISE_DB);
  const start = Math.round((rate * SETTLE_MS) / 1000);
  let clipped = 0;
  for (let i = start; i < voice.length; i++) if (Math.abs(voice[i]!) >= CLIP_LEVEL) clipped++;
  const clippedShare = voice.length > start ? clipped / (voice.length - start) : 0;
  const voiced = levels.length > 0 && over.length >= levels.length * MIN_VOICED_SHARE;
  // The loud part of speech: the 90th percentile of the windows heard as voice.
  return { voiced, voiceDb: voiced ? percentile(over, 90) : null, clippedShare };
}

/**
 * The bursts in the echo recording: how many stood out, and the room's reverberation time from their decay. The
 * bursts are found where the level jumps, not at when they were scheduled, since the delay from speaker to microphone
 * (output and input buffers) is unknown and differs between phones. A jump, not just a loud window: in an echoey room
 * one burst's tail is still loud when the next is due, and would otherwise be taken for it.
 */
export function analyseEcho(echo: Float32Array, rate: number): { heard: number; rt60: number | null; noiseDb: number } {
  // The raw room in the lead, before any burst: its loud moments, as for the quiet recording.
  const lead = echo.subarray(0, Math.round((rate * (ECHO_LEAD_MS - WIN_MS)) / 1000));
  const noiseDb = percentile(windowLevels(lead, rate, WIN_MS, SETTLE_MS), 90);
  const levels = windowLevels(echo, rate, DECAY_WIN_MS);
  const threshold = noiseDb + BURST_OVER_NOISE_DB;
  const burstWins = Math.round(ECHO_BURST_MS / DECAY_WIN_MS);
  const riseWins = Math.round(RISE_WITHIN_MS / DECAY_WIN_MS);
  const minGap = Math.round((ECHO_SPACING_MS * 0.7) / DECAY_WIN_MS);
  const onsets: number[] = [];
  for (let i = 0; i < levels.length; i++) {
    if (levels[i]! < threshold) continue;
    if (onsets.length > 0 && i - onsets[onsets.length - 1]! < minGap) continue;
    const before = levels.slice(Math.max(0, i - riseWins), i);
    if (before.length > 0 && levels[i]! - Math.min(...before) < RISE_DB) continue;
    onsets.push(i);
  }
  const heard = Math.min(ECHO_BURSTS, onsets.length);
  if (heard === 0) return { heard, rt60: null, noiseDb };

  // Average the decays in power, aligned at each burst's end, so one noisy moment does not decide it.
  const tailWins = Math.round((ECHO_SPACING_MS - ECHO_BURST_MS - 40) / DECAY_WIN_MS);
  const noisePower = 10 ** (noiseDb / 10);
  const sum = new Array<number>(tailWins).fill(0);
  let used = 0;
  for (const onset of onsets.slice(0, ECHO_BURSTS)) {
    // The first whole window after the burst stopped (the onset window may hold only its first few samples).
    const end = onset + burstWins + 1;
    if (end + tailWins > levels.length) continue;
    for (let k = 0; k < tailWins; k++) sum[k]! += Math.max(0, 10 ** (levels[end + k]! / 10) - noisePower);
    used++;
  }
  if (used === 0) return { heard, rt60: null, noiseDb };
  const decay = sum.map((p) => toDb(p / used));
  return { heard, rt60: fitRt60(decay, noiseDb), noiseDb };
}

/**
 * RT60 from a decay curve (dB per DECAY_WIN_MS window, starting where the sound stopped): a straight line fitted from
 * 5 dB under the start down to 25 dB under it (a T20), or as far as the background allows, but at least 10 dB (a T10).
 */
export function fitRt60(decay: readonly number[], noiseDb: number): number | null {
  if (decay.length < 4) return null;
  const from = decay[0]! - 5;
  // Stop short of the background: near it what is left of the decay is mostly the noise's own wobble.
  const to = Math.max(decay[0]! - 25, noiseDb + 5);
  if (from - to < MIN_FIT_RANGE_DB) return null;
  const first = decay.findIndex((d) => d <= from);
  if (first < 0) return null;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = first; i < decay.length && decay[i]! >= to; i++) {
    xs.push((i * DECAY_WIN_MS) / 1000);
    ys.push(decay[i]!);
  }
  // The whole range gone within a window or two: as dead a room as 5 ms windows can tell.
  if (xs.length < 3) return (60 * ((xs.length + 1) * DECAY_WIN_MS)) / 1000 / (from - to);
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i]! - mx) * (ys[i]! - my);
    den += (xs[i]! - mx) ** 2;
  }
  const slope = num / den; // dB per second, negative while decaying
  return slope < -1 ? 60 / -slope : null;
}

/* ------------------------------------------------------------------ verdicts */

export function analyseAudioCheck(rec: AudioCheckRecording): AudioCheckResult {
  const { noiseDb, loudDb, spreadDb } = analyseQuiet(rec.quiet, rec.rate);
  const v = analyseVoice(rec.voice, rec.rate, noiseDb);
  const snrDb = v.voiceDb === null ? null : v.voiceDb - loudDb;
  const echo = rec.echo ? analyseEcho(rec.echo, rec.rate) : null;

  const mic: MicVerdict = !v.voiced
    ? "none"
    : v.clippedShare > CLIP_SHARE
      ? "loud"
      : (v.voiceDb ?? FLOOR_DB) < FAINT_VOICE_DB
        ? "faint"
        : "good";

  const noise: NoiseVerdict =
    loudDb >= NOISY_FLOOR_DB || (snrDb !== null && snrDb < POOR_SNR_DB)
      ? "noisy"
      : loudDb >= SOME_FLOOR_DB || (snrDb !== null && snrDb < GOOD_SNR_DB)
        ? "some"
        : "quiet";
  const noiseKind: NoiseKind | null = noise === "quiet" ? null : spreadDb >= CHANGING_SPREAD_DB ? "changing" : "steady";

  const rt60 = echo?.rt60 ?? null;
  const echoVerdict: EchoVerdict =
    rt60 === null ? "unknown" : rt60 >= RT60_ECHOEY ? "echoey" : rt60 >= RT60_SOME ? "some" : "fine";
  const speaker: SpeakerVerdict = !echo ? "unknown" : echo.heard > 0 ? "heard" : "not-heard";

  const overall: Overall =
    mic === "none" || noise === "noisy" || echoVerdict === "echoey"
      ? "poor"
      : mic !== "good" || noise === "some" || echoVerdict === "some" || speaker === "not-heard"
        ? "fair"
        : "good";

  return {
    mic,
    noise,
    noiseKind,
    echo: echoVerdict,
    speaker,
    overall,
    measured: {
      noiseDb,
      noiseLoudDb: loudDb,
      noiseSpreadDb: spreadDb,
      voiceDb: v.voiceDb,
      snrDb,
      clippedShare: v.clippedShare,
      rt60,
      burstsHeard: echo?.heard ?? 0,
      rawNoiseDb: echo?.noiseDb ?? null,
    },
  };
}
