/**
 * What is going wrong with listening right now, from what the phone can see: the network, the speech connection, how
 * loud the microphone is, and whether the recogniser has turned anything into words. Pure: the engine feeds it the
 * microphone's frames, the connection's state and what was heard, asks it once a second, and shows what it says.
 *
 * Owner, 2026-12-12: "even if there is an issue, like internet or not too loud, it should flash the issue on the
 * screen"; "if it is too quiet in the first 15 seconds completely, or nothing much audible, it should ping and say no
 * voice detected, and it should stop and ask are you speaking".
 *
 * Owner, 2026-12-13: the same question when the student goes quiet or inaudible part-way through, not only at the
 * start: 15 s without a word made out, counted from the last word heard.
 */
import { CAPTURE_FRAME_MS, RECONNECT_BUFFER_MS } from "@shared/config";
import type { ListenNotice, NoVoiceKind } from "@shared/session";
import type { SpeechConnectionState } from "@shared/speech";

export type { ListenNotice, NoVoiceKind };
/*
 * ListenNotice: "offline" (no network), "offline-losing" (offline longer than the recogniser can hold audio),
 * "reconnecting" (online, but the recogniser's connection dropped and is coming back), "reconnecting-losing" (down
 * longer than it can hold audio), "quiet" (something audible, rising and falling like speech, but too faint for the
 * recogniser to make out words). NoVoiceKind: "silent" (hardly any sound: a covered, muted or wrong microphone, or
 * nobody talking), "no-words" (sound, but not one word the recogniser could make out).
 */

/** Listening with the recogniser connected and not a word heard for this long (since the start, or the last word): ask. */
export const NO_VOICE_MS = 15_000;
/** Still sound like speech but no words this long: ask anyway (the student may be talking from across the room). */
export const NO_VOICE_MAX_MS = 25_000;
/** At NO_VOICE_MS, wait while the microphone heard a voice this recently: its words may still be on their way. */
const VOICE_SETTLE_MS = 1_500;

/**
 * Microphone RMS (float samples, -1 to 1, after the browser's noise suppression and gain control) of a voice at a
 * desk's distance from the phone. Speech from 30 to 60 cm sits around 0.03 to 0.15; a quiet room under noise
 * suppression around 0.001.
 */
export const VOICE_RMS = 0.02;
/** Audible but faint: a voice from across a room, a whisper, or steady noise such as a fan. */
export const FAINT_RMS = 0.004;

/** The stretch the faint-voice check looks back over. */
const QUIET_WINDOW_MS = 8_000;
/** Faint frames must be at least this share of the window... */
const QUIET_ACTIVE_SHARE = 0.3;
/** ...with hardly any frames at a speaking level... */
const QUIET_VOICED_SHARE = 0.05;
/**
 * ...and their loudness must rise and fall like syllables (coefficient of variation): steady noise such as a fan or
 * an air conditioner stays level, so a silent student thinking beside a fan is not told their voice is faint.
 */
const QUIET_MIN_VARIATION = 0.4;
/** Two checks in a row before the faint notice shows, and two clear checks before it goes, so it does not flicker. */
const QUIET_HYSTERESIS = 2;

/** The most one check adds to the listening time. */
const MAX_STEP_MS = 2_500;

/** A connection drop shorter than this is not shown: the recogniser reconnects within a second or two most times. */
export const CONNECTION_GRACE_MS = 3_000;

interface Frame {
  atMs: number;
  rms: number;
}

/** The RMS of a PCM16 frame, as a float between 0 and 1. */
export function frameRms(frame: Int16Array): number {
  if (frame.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < frame.length; i++) {
    const v = frame[i]! / 32768;
    sum += v * v;
  }
  return Math.sqrt(sum / frame.length);
}

export interface ListenHealthCheck {
  notice: ListenNotice | null;
  /** Set once when listening should pause and ask whether the student is speaking. */
  noVoice: NoVoiceKind | null;
}

export class ListenHealth {
  private frames: Frame[] = [];
  private conn: SpeechConnectionState = "connecting";
  /** When the connection last stopped being open (or listening began, while it has not opened yet). */
  private downSince: number;
  private offlineSince: number | null = null;
  private lastHeardAt = Number.NEGATIVE_INFINITY;
  /** Listening time, with audio flowing and the recogniser connected, since the start, the last resume or the last word. */
  private listenedMs = 0;
  private lastVoiceAt = Number.NEGATIVE_INFINITY;
  /** A voice-level sound since the start, the last resume or the last word: what was not heard was not silence. */
  private voiceSinceWords = false;
  private quietRun = 0;
  private clearRun = 0;
  private quiet = false;
  private lastCheckAt: number | null = null;
  private asked = false;

  /**
   * `checkNoVoice`: false where words do not come from the microphone (the demo recogniser replays a fixture), so
   * silence there means nothing.
   */
  constructor(
    startedAtMs: number,
    private noVoiceCheck: boolean = true,
  ) {
    this.downSince = startedAtMs;
  }

  /** Turns the start-of-session question on or off (off for the demo recogniser, known once speech starts). */
  checkNoVoice(on: boolean): void {
    this.noVoiceCheck = on;
  }

  /** One frame from the microphone. */
  frame(rms: number, atMs: number): void {
    this.frames.push({ atMs, rms });
    const from = atMs - QUIET_WINDOW_MS;
    while (this.frames.length > 0 && this.frames[0]!.atMs < from) this.frames.shift();
    if (rms >= VOICE_RMS) {
      this.lastVoiceAt = atMs;
      this.voiceSinceWords = true;
    }
  }

  /** The recogniser turned something into words (an interim or a final). */
  heard(atMs: number): void {
    this.lastHeardAt = atMs;
    // The 15 s start again from here: the question is about the student going quiet from now on.
    this.listenedMs = 0;
    this.voiceSinceWords = false;
    this.asked = false;
  }

  connection(state: SpeechConnectionState, atMs: number): void {
    if (state === this.conn) return;
    const wasOpen = this.conn === "open";
    this.conn = state;
    if (wasOpen && state !== "open") this.downSince = atMs;
  }

  /** Listening starts again after a pause: the start-of-session question may be asked again if still nothing comes. */
  resumed(atMs: number): void {
    this.listenedMs = 0;
    this.voiceSinceWords = false;
    this.asked = false;
    this.frames = [];
    this.lastCheckAt = atMs;
  }

  /**
   * Once a second while listening. `online`: the browser's own idea of the network. `capturing`: frames are flowing
   * (not paused for an interruption).
   */
  check(atMs: number, online: boolean, capturing: boolean): ListenHealthCheck {
    // Checks come once a second; a long step (a stalled timer, the clock jumping) counts as one, never as silence.
    const step = this.lastCheckAt === null ? 0 : Math.min(MAX_STEP_MS, Math.max(0, atMs - this.lastCheckAt));
    this.lastCheckAt = atMs;
    if (!online) this.offlineSince ??= atMs;
    else this.offlineSince = null;
    const connected = this.conn === "open";
    if (capturing && connected && online) this.listenedMs += step;

    // Asked only while it can be answered by the voice itself: offline or reconnecting, the words have no way to
    // arrive, so their absence says nothing about the microphone (and the notice already says what is wrong).
    return {
      notice: this.notice(atMs, online, connected, capturing),
      noVoice: capturing && online && connected ? this.noVoiceNow(atMs) : null,
    };
  }

  private notice(atMs: number, online: boolean, connected: boolean, capturing: boolean): ListenNotice | null {
    if (!online) {
      return this.offlineSince !== null && atMs - this.offlineSince > RECONNECT_BUFFER_MS ? "offline-losing" : "offline";
    }
    if (!connected && atMs - this.downSince >= CONNECTION_GRACE_MS) {
      return atMs - this.downSince > RECONNECT_BUFFER_MS ? "reconnecting-losing" : "reconnecting";
    }
    if (!capturing) {
      this.quiet = false;
      this.quietRun = this.clearRun = 0;
      return null;
    }
    const faint = this.faintNow(atMs);
    if (faint) {
      this.clearRun = 0;
      if (++this.quietRun >= QUIET_HYSTERESIS) this.quiet = true;
    } else {
      this.quietRun = 0;
      if (++this.clearRun >= QUIET_HYSTERESIS) this.quiet = false;
    }
    return this.quiet ? "quiet" : null;
  }

  /** Faint, speech-like sound over the window, with no words made out of it. */
  private faintNow(atMs: number): boolean {
    if (atMs - this.lastHeardAt < QUIET_WINDOW_MS) return false;
    const need = Math.floor(QUIET_WINDOW_MS / CAPTURE_FRAME_MS / 2);
    if (this.frames.length < need) return false;
    const active = this.frames.filter((f) => f.rms >= FAINT_RMS);
    const voiced = active.filter((f) => f.rms >= VOICE_RMS).length;
    if (active.length < this.frames.length * QUIET_ACTIVE_SHARE) return false;
    if (voiced > this.frames.length * QUIET_VOICED_SHARE) return false;
    const mean = active.reduce((n, f) => n + f.rms, 0) / active.length;
    const sd = Math.sqrt(active.reduce((n, f) => n + (f.rms - mean) ** 2, 0) / active.length);
    return mean > 0 && sd / mean >= QUIET_MIN_VARIATION;
  }

  private noVoiceNow(atMs: number): NoVoiceKind | null {
    if (!this.noVoiceCheck || this.asked) return null;
    if (this.listenedMs < NO_VOICE_MS) return null;
    // A voice right now may be the first words on their way to the recogniser: give it a moment, up to a limit.
    if (atMs - this.lastVoiceAt < VOICE_SETTLE_MS && this.listenedMs < NO_VOICE_MAX_MS) return null;
    this.asked = true;
    return this.voiceSinceWords || this.faintNow(atMs) ? "no-words" : "silent";
  }
}
