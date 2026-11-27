/**
 * Reads the two-minute recap aloud with the browser's speechSynthesis, one utterance per sentence
 * (iOS cuts long utterances). Pure of React; tests inject a fake synth. See GLOSSARY.md: audio recap.
 */

export interface VoiceLike {
  lang: string;
  name?: string;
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

/** en-IN first, then hi-IN, else null (the browser default). */
export function pickVoice<V extends VoiceLike>(voices: readonly V[]): V | null {
  return (
    voices.find((v) => norm(v.lang) === "en-in") ??
    voices.find((v) => norm(v.lang) === "hi-in") ??
    null
  );
}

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
): RecapPlayer {
  const sentences = splitSentences(text);
  let snap: PlayerSnapshot = { state: "idle", index: -1 };
  let generation = 0;
  // Chrome drops onend if nothing references the utterance, so keep the queue alive while it speaks.
  let queue: UtteranceLike[] = [];
  let voice = pickVoice(synth.getVoices());
  const onVoices = () => {
    voice = pickVoice(synth.getVoices());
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
    voice = pickVoice(synth.getVoices()) ?? voice;
    queue = [];
    sentences.forEach((sentence, i) => {
      const u = createUtterance(sentence);
      u.lang = voice ? voice.lang : "en-IN";
      if (voice) u.voice = voice;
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
