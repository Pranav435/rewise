/**
 * What the tap that opens Talk it through has to do itself. iOS lets audio start only inside a tap: the microphone's
 * AudioContext must be created there, and the audio element and the phone's voice that will read Rewise's replies
 * must make their first sound there. The sheet that runs the conversation is its own chunk and mounts a moment later,
 * outside the tap, so the tap primes them here (this module is small and in the report's chunk) and the sheet takes
 * them when it mounts.
 */
import { prepareAudio, type PreparedAudio } from "../capture/capture";
import { encodeWav } from "../audio/piper/phonemes";

export interface TalkPrimer {
  /** The microphone's audio graph, created and resumed inside the tap (null where Web Audio is missing). */
  prepared: PreparedAudio | null;
  /** An audio element that has already played (a moment of silence) inside the tap, so it may play again later. */
  audio: HTMLAudioElement | null;
  /** The live voice's output (src/client/talk/pcm-player.ts): an AudioContext resumed inside the tap. */
  playback: AudioContext | null;
}

let primed: TalkPrimer | null = null;

/** 10 ms of silence. */
export function silenceUrl(): string | null {
  if (typeof URL.createObjectURL !== "function") return null;
  return URL.createObjectURL(new Blob([encodeWav(new Float32Array(220), 22_050)], { type: "audio/wav" }));
}

/**
 * `audio.play()` as a promise that never throws synchronously: older WebViews return nothing from play(), and some
 * throw rather than reject.
 */
export function safePlay(audio: { play(): Promise<void> | void }): Promise<void> {
  try {
    return Promise.resolve(audio.play());
  } catch (e) {
    return Promise.reject(e);
  }
}

/** Plays a moment of silence on `audio` (inside a tap, this is what allows it to play later on iOS). */
export function unlockAudio(audio: HTMLAudioElement): void {
  const url = silenceUrl();
  if (!url) return;
  audio.src = url;
  void safePlay(audio)
    .catch(() => undefined)
    .finally(() => URL.revokeObjectURL(url));
}

/** The phone's own voice also needs its first utterance inside a tap on iOS: a silent one. */
export function unlockPhoneVoice(): void {
  if (typeof window === "undefined" || !("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") return;
  try {
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0;
    window.speechSynthesis.speak(u);
  } catch {
    // Not fatal: Rewise's own voice, or the text, still carries the reply.
  }
}

/** Call synchronously inside the tap that opens Talk it through. */
export function primeTalk(): void {
  discardTalkPrimer();
  const audio = typeof Audio === "undefined" ? null : new Audio();
  if (audio) unlockAudio(audio);
  unlockPhoneVoice();
  primed = { prepared: prepareAudio(), audio, playback: playbackContext() };
}

/** An AudioContext for the live voice, resumed now (inside a tap); null where Web Audio is missing. */
export function playbackContext(): AudioContext | null {
  const Ctor = globalThis.AudioContext ?? (globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    const context = new Ctor({ latencyHint: "interactive" });
    void context.resume().catch(() => undefined);
    return context;
  } catch {
    return null;
  }
}

/** The primed audio, once (the sheet takes it when it mounts); null when nothing was primed. */
export function takeTalkPrimer(): TalkPrimer | null {
  const p = primed;
  primed = null;
  return p;
}

/** Releases audio primed for a sheet that never took it. */
export function discardTalkPrimer(): void {
  primed?.prepared?.dispose();
  if (primed?.playback && primed.playback.state !== "closed") void primed.playback.close().catch(() => undefined);
  primed = null;
}
