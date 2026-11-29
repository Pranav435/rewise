/**
 * Reads the two-minute recap aloud. Two players behind one interface (pure of React; tests inject fakes):
 *  - createNeuralRecapPlayer: a Piper neural voice running on the phone (src/client/audio/piper), one clip a sentence.
 *  - createRecapPlayer: the phone's own speechSynthesis, one utterance per sentence (iOS cuts long utterances).
 * Both read a speech script (src/shared/controller.ts RecapVoice: Hindi in Devanagari, Tamil in Tamil script, ...) while the shown text stays in
 * Roman script, sentence for sentence, so the sentence being read can be highlighted. See GLOSSARY.md: audio recap.
 */

import { encodeWav } from "./piper/phonemes";

export interface VoiceLike {
  lang: string;
  name?: string;
  /** false for network voices (Google's, Microsoft's online voices), which usually sound far better. */
  localService?: boolean;
}

/** What the voice should say: the speech script's sentences (aligned with the shown ones) and its language. */
export interface SpokenText {
  /** ISO 639-1, e.g. "hi" or "en". */
  lang: string;
  /** One for each shown sentence; when the count differs, the shown text is read instead. */
  sentences: readonly string[];
}

export interface UtteranceLike {
  text: string;
  lang: string;
  voice: unknown;
  rate: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

export interface SpeechSynthLike {
  speak(u: UtteranceLike): void;
  cancel(): void;
  pause(): void;
  resume(): void;
  getVoices(): VoiceLike[];
  addEventListener?(type: "voiceschanged", listener: () => void): void;
  removeEventListener?(type: "voiceschanged", listener: () => void): void;
}

export type PlayerState = "idle" | "playing" | "paused";

export interface PlayerSnapshot {
  state: PlayerState;
  /** Index into the sentence list of the sentence being spoken; -1 when idle. */
  index: number;
}

export interface RecapPlayer {
  readonly sentences: readonly string[];
  getSnapshot(): PlayerSnapshot;
  subscribe(listener: () => void): () => void;
  /** Call synchronously from the tap (iOS needs speak() inside the gesture). */
  play(): void;
  pause(): void;
  stop(): void;
  /** Stops speech and detaches listeners. */
  dispose(): void;
}

const MAX_CHUNK = 220;

/** Paragraphs of sentences. Splits on . ! ? followed by space, keeps decimals like 3.5 whole. */
export function splitParagraphs(text: string): string[][] {
  const out: string[][] = [];
  for (const block of text.split(/\n+/)) {
    const clean = block.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const sentences: string[] = [];
    for (const m of clean.matchAll(/.+?(?:[.!?…।॥]+["')\]]*(?=\s|$)|$)/g)) {
      const s = m[0].trim();
      if (s) sentences.push(...chunkLong(s));
    }
    if (sentences.length) out.push(sentences);
  }
  return out;
}

export function splitSentences(text: string): string[] {
  return splitParagraphs(text).flat();
}

/** Very long sentences are split at commas or spaces so no utterance is long. */
function chunkLong(s: string): string[] {
  if (s.length <= MAX_CHUNK) return [s];
  const parts: string[] = [];
  let rest = s;
  while (rest.length > MAX_CHUNK) {
    const window = rest.slice(0, MAX_CHUNK);
    let cut =
      Math.max(
        window.lastIndexOf(", "),
        window.lastIndexOf("; "),
        window.lastIndexOf(": "),
      ) + 1;
    if (cut <= 0) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = MAX_CHUNK;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

const norm = (lang: string) => lang.replace("_", "-").toLowerCase();

/** Names of voices that sound natural (network and premium voices) and of ones that sound robotic. */
const NATURAL = /natural|neural|enhanced|premium|online|wavenet|google|siri/i;
const ROBOTIC = /compact|espeak|eloquence|novelty/i;

function quality(v: VoiceLike): number {
  let q = 0;
  if (v.name && NATURAL.test(v.name)) q += 2;
  if (v.name && ROBOTIC.test(v.name)) q -= 3;
  if (v.localService === false) q += 1;
  return q;
}

/**
 * The best voice the phone has for a language: its Indian locale first (en-IN, hi-IN), then any locale of the
 * language; within those, natural-sounding voices before robotic ones. Null when the phone has none.
 */
export function pickVoice<V extends VoiceLike>(voices: readonly V[], lang = "en"): V | null {
  const tiers = [(l: string) => l === `${lang}-in`, (l: string) => l === lang || l.startsWith(`${lang}-`)];
  for (const inTier of tiers) {
    const matches = voices.filter((v) => inTier(norm(v.lang)));
    if (matches.length) return matches.reduce((best, v) => (quality(v) > quality(best) ? v : best));
  }
  return null;
}

const defaultLocale = (lang: string): string => (lang === "en" || lang === "hi" ? `${lang}-IN` : lang);

export interface RecapPlayerOptions {
  synth: SpeechSynthLike;
  createUtterance: (text: string) => UtteranceLike;
}

/** The browser's speechSynthesis, or null when missing. */
export function browserSpeech(): RecapPlayerOptions | null {
  if (
    typeof window === "undefined" ||
    !("speechSynthesis" in window) ||
    typeof SpeechSynthesisUtterance === "undefined"
  ) {
    return null;
  }
  return {
    synth: window.speechSynthesis as unknown as SpeechSynthLike,
    createUtterance: (text) =>
      new SpeechSynthesisUtterance(text) as unknown as UtteranceLike,
  };
}

export function createRecapPlayer(
  text: string,
  { synth, createUtterance }: RecapPlayerOptions,
  spoken?: SpokenText,
): RecapPlayer {
  const sentences = splitSentences(text);
  const script = spoken && spoken.sentences.length === sentences.length ? spoken : null;
  let snap: PlayerSnapshot = { state: "idle", index: -1 };
  let generation = 0;
  // Chrome drops onend if nothing references the utterance, so keep the queue alive while it speaks.
  let queue: UtteranceLike[] = [];
  /**
   * The voice and the words it reads. The speech script needs a voice for its language (a Devanagari script read by
   * an English voice is garbled); a phone without one reads the shown text in English instead.
   */
  const choose = (): { voice: VoiceLike | null; lang: string; texts: readonly string[] } => {
    const voices = synth.getVoices();
    if (script && script.lang !== "en") {
      const own = pickVoice(voices, script.lang);
      if (own) return { voice: own, lang: own.lang, texts: script.sentences };
    }
    // Roman-script text: an Indian English voice, else a Hindi one (it reads Latin script with an Indian accent).
    const english = pickVoice(voices, "en") ?? pickVoice(voices, "hi");
    const texts = script?.lang === "en" ? script.sentences : sentences;
    return { voice: english, lang: english ? english.lang : defaultLocale("en"), texts };
  };
  // Some engines briefly report no voices; the last full choice (voice, language and words together) then stands.
  let last = choose();
  const onVoices = () => {
    last = choose();
  };
  synth.addEventListener?.("voiceschanged", onVoices);
  const listeners = new Set<() => void>();
  const set = (next: PlayerSnapshot) => {
    if (next.state === snap.state && next.index === snap.index) return;
    snap = next;
    listeners.forEach((l) => l());
  };

  function play() {
    if (snap.state === "paused") {
      synth.resume();
      set({ ...snap, state: "playing" });
      return;
    }
    if (snap.state === "playing" || sentences.length === 0) return;
    const gen = ++generation;
    // A stale pause (Pause then Stop) leaves some engines silent until resumed.
    synth.cancel();
    synth.resume();
    const fresh = choose();
    const chosen = fresh.voice || !last.voice ? fresh : last;
    last = chosen;
    queue = [];
    chosen.texts.forEach((sentence, i) => {
      const u = createUtterance(sentence);
      u.lang = chosen.lang;
      if (chosen.voice) u.voice = chosen.voice;
      queue.push(u);
      u.onstart = () => {
        if (gen === generation)
          set({
            state: snap.state === "paused" ? "paused" : "playing",
            index: i,
          });
      };
      u.onend = () => {
        if (gen === generation && i === sentences.length - 1) {
          queue = [];
          set({ state: "idle", index: -1 });
        }
      };
      u.onerror = () => {
        // A cancelled queue reports errors for every utterance; only a live one matters.
        if (gen === generation) {
          generation++;
          queue = [];
          synth.cancel();
          set({ state: "idle", index: -1 });
        }
      };
      synth.speak(u);
    });
    set({ state: "playing", index: 0 });
  }

  function stop() {
    generation++;
    queue = [];
    if (snap.state !== "idle") {
      synth.cancel();
      synth.resume();
    }
    set({ state: "idle", index: -1 });
  }

  return {
    sentences,
    getSnapshot: () => snap,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    play,
    pause() {
      if (snap.state !== "playing") return;
      synth.pause();
      set({ ...snap, state: "paused" });
    },
    stop,
    dispose() {
      stop();
      synth.removeEventListener?.("voiceschanged", onVoices);
    },
  };
}

// ---------------------------------------------------------------------------- the neural voice (Piper, on the phone)

/** The subset of HTMLAudioElement the neural player uses. */
export interface AudioLike {
  src: string;
  preload: string;
  readonly ended: boolean;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface AudioPlayerOptions {
  createAudio(): AudioLike;
  createUrl(blob: Blob): string;
  revokeUrl(url: string): void;
}

/** The browser's audio element, or null when missing. */
export function browserAudio(): AudioPlayerOptions | null {
  if (typeof window === "undefined" || typeof Audio === "undefined" || typeof URL.createObjectURL !== "function") {
    return null;
  }
  return {
    createAudio: () => new Audio() as unknown as AudioLike,
    createUrl: (blob) => URL.createObjectURL(blob),
    revokeUrl: (url) => URL.revokeObjectURL(url),
  };
}

/** Makes one sentence's audio (src/client/audio/piper/client.ts NeuralSpeaker). */
export interface SentenceVoice {
  speak(text: string): Promise<Blob>;
}

/** Sentences synthesised ahead of the one playing, so a slower phone never waits between sentences. */
const AHEAD = 3;

/** 10 ms of silence: played inside the tap when the first sentence is not ready yet, to unlock audio on iOS. */
const silence = (): Blob => new Blob([encodeWav(new Float32Array(220), 22_050)], { type: "audio/wav" });

/**
 * Reads the recap with a neural voice, one clip per sentence through one audio element: the element the first tap
 * unlocked keeps playing on iOS, and an audio element (unlike Web Audio) is heard with the ringer switch on silent.
 * `spoken` is the speech script, one for each shown sentence; the highlight follows the clip playing.
 * `onFail` runs when a sentence cannot be made (the voice crashed); the player stops.
 * Creating the player asks the voice for the first sentences (cached by the voice, so a remount repeats nothing); the
 * audio element is made on the first play() and released by dispose(), so a player that is disposed and played again
 * (React StrictMode remounts) still works.
 */
export function createNeuralRecapPlayer(
  text: string,
  spoken: readonly string[],
  voice: SentenceVoice,
  { createAudio, createUrl, revokeUrl }: AudioPlayerOptions,
  onFail?: () => void,
): RecapPlayer {
  const sentences = splitSentences(text);
  const say = spoken.length === sentences.length ? spoken : sentences;
  let snap: PlayerSnapshot = { state: "idle", index: -1 };
  const listeners = new Set<() => void>();
  const set = (next: PlayerSnapshot) => {
    if (next.state === snap.state && next.index === snap.index) return;
    snap = next;
    listeners.forEach((l) => l());
  };

  const ready = new Map<number, Blob>();
  const clips = new Map<number, Promise<Blob>>();
  const clip = (i: number): Promise<Blob> => {
    let c = clips.get(i);
    if (!c) {
      c = voice.speak(say[i]!).then((b) => {
        ready.set(i, b);
        return b;
      });
      c.catch(() => clips.delete(i));
      clips.set(i, c);
    }
    return c;
  };
  const prefetch = (from: number) => {
    for (let j = from; j < Math.min(say.length, from + AHEAD); j++) clip(j).catch(() => undefined);
  };
  // Make the first sentences now (the voice caches them, so a remount costs nothing): Play then starts at once.
  prefetch(0);

  /** The element, the clip URL it holds and which sentence that is (-1: the unlock silence). */
  let el: { audio: AudioLike; url: string | null; index: number } | null = null;
  /** Bumped by pause/stop so a clip that arrives late does not start playing. */
  let turn = 0;

  const failed = () => {
    turn++;
    set({ state: "idle", index: -1 });
    el?.audio.pause();
    onFail?.();
  };

  function show(blob: Blob, index: number): AudioLike {
    const e = ensure();
    if (e.url) revokeUrl(e.url);
    e.url = createUrl(blob);
    e.index = index;
    e.audio.src = e.url;
    return e.audio;
  }

  function playClip(i: number, blob: Blob) {
    const mine = ++turn;
    const audio = show(blob, i);
    audio.play().catch(() => {
      // Only this play's refusal counts: an older play() rejects when its source is swapped or Stop pauses it.
      if (mine === turn && snap.state === "playing" && snap.index === i) set({ state: "idle", index: -1 });
    });
  }

  /** Plays sentence i (state is already playing at i): now if its clip is ready, else when it arrives. */
  function start(i: number) {
    prefetch(i);
    const blob = ready.get(i);
    if (blob) return playClip(i, blob);
    const mine = ++turn;
    clip(i).then(
      (b) => {
        if (mine === turn && snap.state === "playing" && snap.index === i) playClip(i, b);
      },
      () => {
        if (mine === turn) failed();
      },
    );
  }

  const onEnded = () => {
    // `ended` also guards against an event queued before a source swap (the unlock silence ends within 10 ms).
    if (!el || el.index !== snap.index || snap.state !== "playing" || !el.audio.ended) return;
    const next = snap.index + 1;
    if (next >= sentences.length) return set({ state: "idle", index: -1 });
    set({ state: "playing", index: next });
    start(next);
  };
  // A clip the element cannot play: hand over to the phone's voice rather than fail the same way on every Play.
  const onError = () => {
    if (el && el.index === snap.index && snap.state === "playing") failed();
  };
  // The system can pause playback on its own (a call, headphones unplugged).
  const onPause = () => {
    if (el && el.index === snap.index && snap.state === "playing" && !el.audio.ended) set({ ...snap, state: "paused" });
  };
  const events: Array<[string, () => void]> = [
    ["ended", onEnded],
    ["error", onError],
    ["pause", onPause],
  ];

  function ensure() {
    if (el) return el;
    const audio = createAudio();
    audio.preload = "auto";
    for (const [type, l] of events) audio.addEventListener(type, l);
    el = { audio, url: null, index: -1 };
    return el;
  }

  function stop() {
    turn++;
    if (snap.state === "idle") return;
    set({ state: "idle", index: -1 });
    el?.audio.pause();
  }

  return {
    sentences,
    getSnapshot: () => snap,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    play() {
      if (snap.state === "playing" || sentences.length === 0) return;
      // Resume the clip in the element only if it is this sentence's (a pause can come while the next one is made).
      const resume = snap.state === "paused" && el !== null && el.index === snap.index && !el.audio.ended;
      const i = snap.state === "paused" ? snap.index : 0;
      set({ state: "playing", index: i });
      if (resume) {
        el!.audio.play().catch(() => set({ state: "idle", index: -1 }));
        return;
      }
      // iOS lets audio start only inside the tap: with the clip not ready, play silence now and swap the clip in later.
      if (!ready.has(i)) show(silence(), -1).play().catch(() => undefined);
      start(i);
    },
    pause() {
      if (snap.state !== "playing") return;
      turn++;
      set({ ...snap, state: "paused" });
      el?.audio.pause();
    },
    stop,
    dispose() {
      stop();
      if (!el) return;
      const { audio, url } = el;
      el = null;
      for (const [type, l] of events) audio.removeEventListener(type, l);
      audio.removeAttribute("src");
      audio.load();
      if (url) revokeUrl(url);
    },
  };
}
