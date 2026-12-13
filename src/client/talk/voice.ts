/**
 * Rewise's voice in Talk it through: says the tutor's reply one sentence at a time as the sentences arrive, and stops
 * at once when the student cuts in. Pure of React; tests inject fakes.
 *
 * Two voices, as for the recap (src/client/audio/recap-player.ts):
 *  - the neural voice on the phone (Piper), one clip a sentence through one audio element (the one the opening tap
 *    unlocked, which iOS then lets play, and which is heard with the ringer switch on silent);
 *  - the phone's own voice (speechSynthesis), while the neural one downloads (60-80 MB, once), where it cannot run,
 *    or for a sentence whose speech script did not come back in the neural voice's own script.
 * One reply keeps one voice: it never switches voices mid-reply, except for such a sentence.
 * With no voice at all the reply is shown, not spoken, and the conversation carries on.
 */
import { VOICE_SCRIPTS, isRecapVoiceLang } from "@shared/language";
import { pickVoice, type RecapPlayerOptions, type UtteranceLike, type VoiceLike } from "../audio/recap-player";
import { encodeWav } from "../audio/piper/phonemes";
import type { NeuralSpeaker, NeuralVoices, VoiceDownload } from "../audio/piper/client";
import { safePlay } from "./prime";

/** One sentence of a reply: as shown, and as the voice reads it (in the voice's script). */
export interface SpokenSentence {
  text: string;
  speech: string;
}

export type VoiceStatus =
  | { kind: "neural"; lang: string }
  /** The phone's voice reads; `download` while the neural voice for `lang` is on its way. */
  | { kind: "phone"; lang: string; download: VoiceDownload | null }
  | { kind: "none" };

export interface TutorVoiceEvents {
  /** The reply's sentence `index` (counted from the first say() after a stop) has started. */
  onStart(index: number): void;
  /** Everything said so far is finished (more may follow). */
  onDrain(): void;
}

export interface TutorVoice {
  /** Where its events go (one conversation at a time); returns the unbinding. */
  bind(events: TutorVoiceEvents): () => void;
  /** The language of the reply about to be said: its neural voice starts loading if it is not ready. */
  use(lang: string): void;
  /** Queues the reply's next sentence. */
  say(sentence: SpokenSentence): void;
  /**
   * Makes a sentence's clip now, without saying it: a reply asked for before the student's turn was over can then
   * start the moment it is. A later say() of the same sentence uses the clip.
   */
  warm(sentence: SpokenSentence): void;
  /** Stops at once and forgets what was queued; the next say() is sentence 0 of a new reply. */
  stop(): void;
  /** True while a sentence is being said or waiting to be. */
  busy(): boolean;
  /** A short, soft two-note tone: "I heard you" (not while speaking). */
  chime(): void;
  status(): VoiceStatus;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

/** The subset of HTMLAudioElement used here. */
export interface TalkAudio {
  src: string;
  readonly ended: boolean;
  play(): Promise<void>;
  pause(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  removeAttribute(name: string): void;
  load(): void;
}

export interface TutorVoiceOptions {
  /** Neural voices (Piper), or null when this phone cannot run them. */
  neural: NeuralVoices | null;
  /** The unlocked audio element the neural voice plays through, or null. */
  audio: TalkAudio | null;
  /** The phone's voice, or null when it has none. */
  phone: RecapPlayerOptions | null;
  createUrl(blob: Blob): string;
  revokeUrl(url: string): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

type Mode = "neural" | "phone" | "none";

interface Item {
  index: number;
  sentence: SpokenSentence;
  mode: Mode;
  /** The neural voice for it (mode "neural"). */
  speaker?: NeuralSpeaker;
  /** Its clip, made when it is one of the next CLIPS_AHEAD to play (never the whole reply at once). */
  clip?: Promise<Blob>;
}

/**
 * Clips made ahead of the one playing. The voice makes clips one at a time and cannot drop one it has started, so a
 * reply the student cuts off must not leave a long queue in front of the next reply's first sentence.
 */
const CLIPS_AHEAD = 2;
/**
 * A clip not made in this long (a reloading, stuck or slow voice) is said by the phone's voice instead, and so is the
 * rest of that reply. Measured 2026-12-13 (C4): at 8 s, on a phone whose voice was still settling in, each sentence of
 * the first reply waited the full 8 s before it was said.
 */
export const CLIP_TIMEOUT_MS = 2500;

/**
 * iOS does not always fire `end` for an utterance, nor an audio element its `ended` when the system pauses it: past
 * this the next sentence starts anyway.
 */
const watchdogMs = (text: string): number => 4000 + text.length * 120;

const LATIN = /\p{Script=Latin}/u;

/** 160 ms, two soft notes. */
function chimeWav(): Blob {
  const rate = 22_050;
  const note = (hz: number, ms: number): Float32Array => {
    const n = Math.round((rate * ms) / 1000);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const fade = Math.min(1, i / (rate * 0.008), (n - i) / (rate * 0.03));
      out[i] = Math.sin((2 * Math.PI * hz * i) / rate) * 0.12 * fade;
    }
    return out;
  };
  const a = note(660, 70);
  const b = note(880, 90);
  const pcm = new Float32Array(a.length + b.length);
  pcm.set(a);
  pcm.set(b, a.length);
  return new Blob([encodeWav(pcm, rate)], { type: "audio/wav" });
}

export function createTutorVoice(o: TutorVoiceOptions): TutorVoice {
  const speakers = new Map<string, NeuralSpeaker>();
  const loading = new Set<string>();
  let download: { lang: string; progress: VoiceDownload } | null = null;
  let lang = "en";
  /** The voice the current reply uses, fixed at its first sentence. */
  let replyMode: Mode | null = null;
  let nextIndex = 0;
  let queue: Item[] = [];
  let playing: Item | null = null;
  /** Bumped by stop(): callbacks from before it are ignored. */
  let generation = 0;
  let url: string | null = null;
  let chiming = false;
  let watchdog: unknown = null;
  /** Holds the utterance being spoken: Chrome drops `end` for one that nothing refers to. */
  const held: { utterance: UtteranceLike | null } = { utterance: null };
  let disposed = false;
  let events: TutorVoiceEvents | null = null;
  const listeners = new Set<() => void>();
  /** The status as last emitted: the same object until it changes (React reads it with useSyncExternalStore). */
  let current: VoiceStatus = { kind: "none" };
  const computeStatus = (): VoiceStatus => {
    if (neuralFor(lang)) return { kind: "neural", lang };
    if (o.phone) return { kind: "phone", lang, download: download?.lang === lang ? download.progress : null };
    return { kind: "none" };
  };
  const emit = () => {
    current = computeStatus();
    listeners.forEach((l) => l());
  };

  const phoneVoice = (forLang: string): { voice: VoiceLike | null; lang: string; useSpeech: boolean } => {
    const voices = o.phone?.synth.getVoices() ?? [];
    if (forLang !== "en") {
      const own = pickVoice(voices, forLang);
      if (own) return { voice: own, lang: own.lang, useSpeech: true };
    }
    // Roman-script text: an Indian English voice, else a Hindi one (it reads Latin script with an Indian accent).
    const english = pickVoice(voices, "en") ?? pickVoice(voices, "hi");
    return { voice: english, lang: english?.lang ?? "en-IN", useSpeech: forLang === "en" };
  };

  const neuralFor = (forLang: string): NeuralSpeaker | null => (o.audio ? (speakers.get(forLang) ?? null) : null);

  function load(forLang: string): void {
    if (!o.neural || !o.audio || speakers.has(forLang) || loading.has(forLang) || !o.neural.has(forLang)) return;
    loading.add(forLang);
    o.neural
      .load(forLang, (p) => {
        download = { lang: forLang, progress: p };
        emit();
      })
      .then(
        (speaker) => {
          speakers.set(forLang, speaker);
        },
        () => undefined, // no network, full storage, too old a phone: the phone's voice carries on
      )
      .finally(() => {
        loading.delete(forLang);
        if (download?.lang === forLang) download = null;
        emit();
      });
  }

  /** The mode for one sentence of a reply that uses `mode`. */
  function modeFor(mode: Mode, sentence: SpokenSentence): Mode {
    if (mode !== "neural") return mode;
    // A speech script that came back in Latin letters for a voice with its own script would be garbled or skipped.
    const script = isRecapVoiceLang(lang) ? VOICE_SCRIPTS[lang] : undefined;
    if (script && LATIN.test(sentence.speech)) return o.phone ? "phone" : "neural";
    return "neural";
  }

  const clearWatchdog = () => {
    if (watchdog) o.clearTimeout(watchdog);
    watchdog = null;
  };

  function finish(item: Item, gen: number): void {
    if (gen !== generation || playing !== item) return;
    clearWatchdog();
    held.utterance = null;
    playing = null;
    pump();
  }

  /** The sentence playing goes to the phone's voice (its clip failed, timed out or was refused). */
  function toPhone(item: Item, gen: number): void {
    if (gen !== generation || playing !== item) return;
    clearWatchdog();
    const next: Item = { ...item, mode: "phone" };
    playing = next;
    playPhone(next, gen);
  }

  /**
   * The rest of this reply goes to the phone's voice: its neural voice was too slow, and each sentence would
   * otherwise wait as long again. The next reply tries the neural voice afresh.
   */
  function restToPhone(): void {
    if (!o.phone) return;
    replyMode = "phone";
    queue = queue.map((i): Item => (i.mode === "neural" ? { index: i.index, sentence: i.sentence, mode: "phone" } : i));
  }

  /** Starts the clip of each of the next CLIPS_AHEAD sentences that has none yet. */
  function makeClips(): void {
    for (const item of queue.slice(0, CLIPS_AHEAD)) {
      if (item.mode !== "neural" || item.clip || !item.speaker) continue;
      item.clip = item.speaker.speak(item.sentence.speech);
      item.clip.catch(() => undefined);
    }
  }

  function playPhone(item: Item, gen: number): void {
    if (!o.phone) return finish(item, gen);
    const { voice, lang: voiceLang, useSpeech } = phoneVoice(lang);
    const u: UtteranceLike = o.phone.createUtterance(useSpeech ? item.sentence.speech : item.sentence.text);
    u.lang = voiceLang;
    if (voice) u.voice = voice;
    u.rate = 1;
    u.onend = () => finish(item, gen);
    u.onerror = () => finish(item, gen);
    held.utterance = u;
    watchdog = o.setTimeout(() => finish(item, gen), watchdogMs(item.sentence.text));
    try {
      o.phone.synth.speak(u);
    } catch {
      // A voice that throws (some Android WebViews) skips the sentence: it is on screen, and the reply goes on.
      return finish(item, gen);
    }
    // Counted as started when handed over: iOS does not always fire `start` (nor `end`, hence the watchdog).
    events?.onStart(item.index);
  }

  function playNeural(item: Item, gen: number): void {
    const audio = o.audio;
    if (!audio || !item.speaker) return toPhone(item, gen);
    item.clip ??= item.speaker.speak(item.sentence.speech);
    item.clip.catch(() => undefined);
    // A clip that does not come (the voice reloading after an idle stop, stuck, or slow) is said by the phone's voice,
    // with the rest of the reply.
    watchdog = o.setTimeout(() => {
      if (gen !== generation || playing !== item) return;
      restToPhone();
      toPhone(item, gen);
    }, CLIP_TIMEOUT_MS);
    item.clip.then(
      (blob) => {
        if (gen !== generation || playing !== item) return;
        clearWatchdog();
        // A chime still sounding is cut: its `ended` never comes, and this clip's must not be taken for it.
        chiming = false;
        if (url) o.revokeUrl(url);
        url = o.createUrl(blob);
        audio.src = url;
        safePlay(audio).then(
          () => {
            if (gen !== generation || playing !== item) return;
            watchdog = o.setTimeout(() => finish(item, gen), watchdogMs(item.sentence.text));
            events?.onStart(item.index);
          },
          // Refused (no longer unlocked): the phone's voice says it instead.
          () => toPhone(item, gen),
        );
      },
      () => toPhone(item, gen),
    );
  }

  function pump(): void {
    if (playing || disposed) return;
    const item = queue.shift();
    if (!item) {
      events?.onDrain();
      return;
    }
    playing = item;
    makeClips();
    const gen = generation;
    if (item.mode === "neural") playNeural(item, gen);
    else if (item.mode === "phone") playPhone(item, gen);
    else {
      // No voice: the sentence counts as said straight away (it is on screen).
      events?.onStart(item.index);
      o.setTimeout(() => finish(item, gen), 0);
    }
  }

  const onEnded = () => {
    if (chiming) {
      chiming = false;
      return;
    }
    if (playing?.mode === "neural" && o.audio?.ended) finish(playing, generation);
  };
  const onError = () => {
    if (playing?.mode === "neural" && !chiming) toPhone(playing, generation);
  };
  o.audio?.addEventListener("ended", onEnded);
  o.audio?.addEventListener("error", onError);

  current = computeStatus();

  function stop(): void {
    generation++;
    queue = [];
    nextIndex = 0;
    replyMode = null;
    const was = playing;
    playing = null;
    held.utterance = null;
    clearWatchdog();
    // The "heard you" chime is left to finish (it is a fraction of a second): stop() comes right after it, as Rewise
    // starts thinking, and would otherwise silence it every time.
    if (was?.mode === "neural") o.audio?.pause();
    if (was?.mode === "phone") o.phone?.synth.cancel();
  }

  return {
    bind(next) {
      events = next;
      return () => {
        if (events === next) events = null;
      };
    },

    use(next) {
      lang = next;
      load(next);
      emit();
    },

    say(sentence) {
      if (disposed) return;
      if (replyMode === null) replyMode = neuralFor(lang) ? "neural" : o.phone ? "phone" : "none";
      const mode = modeFor(replyMode, sentence);
      const speaker = mode === "neural" ? neuralFor(lang) : null;
      const item: Item = { index: nextIndex++, sentence, mode, ...(speaker ? { speaker } : {}) };
      queue.push(item);
      makeClips();
      pump();
    },

    stop,

    warm(sentence) {
      if (disposed) return;
      const speaker = neuralFor(lang);
      if (!speaker || modeFor("neural", sentence) !== "neural") return;
      speaker.speak(sentence.speech).catch(() => undefined);
    },

    busy: () => playing !== null || queue.length > 0,

    chime() {
      const audio = o.audio;
      if (!audio || playing || queue.length > 0) return;
      if (url) o.revokeUrl(url);
      url = o.createUrl(chimeWav());
      chiming = true;
      audio.src = url;
      safePlay(audio).catch(() => {
        chiming = false;
      });
    },

    status: () => current,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    dispose() {
      if (disposed) return;
      stop();
      disposed = true;
      o.audio?.removeEventListener("ended", onEnded);
      o.audio?.removeEventListener("error", onError);
      if (o.audio) {
        o.audio.removeAttribute("src");
        o.audio.load();
      }
      if (url) o.revokeUrl(url);
      url = null;
      listeners.clear();
    },
  };
}
