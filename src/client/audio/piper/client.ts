import type { FromWorker, ToWorker } from "./protocol";
import { piperVoiceFor, type PiperVoice } from "./voices";

/** A loaded neural voice. */
export interface NeuralSpeaker {
  readonly lang: string;
  /** One sentence as a WAV clip. Asking for the same text again returns the same clip. */
  speak(text: string): Promise<Blob>;
}

export interface VoiceDownload {
  loaded: number;
  total: number;
}

/** The phone-side neural voices (Piper). Tests inject a fake. */
export interface NeuralVoices {
  /** True when there is a voice for `lang` (ISO 639-1). */
  has(lang: string): boolean;
  /** Downloads (once) and loads the voice. `onDownload` reports download progress. */
  load(lang: string, onDownload?: (p: VoiceDownload) => void): Promise<NeuralSpeaker>;
  /** Starts the download early, without waiting (the recap sheet opens before its text is written). */
  warm(lang: string): void;
}

/** The worker is stopped after this long unused, freeing the model's memory; the next load reads Cache Storage. */
const IDLE_MS = 5 * 60_000;

/** Clips kept per voice (each a few hundred KB of WAV): a recap's sentences, or a conversation's latest. */
const MAX_CLIPS = 80;

/**
 * A worker with work to do that sends nothing for this long is taken for dead (an out-of-memory kill on a phone often
 * fires no error event): what was waiting fails, so the phone's voice can read the recap. A download reports every
 * percent, and loading a cached model or making a sentence takes seconds.
 */
const STALL_MS = 30_000;

/**
 * The Piper voices, or null when this browser cannot run them (no Worker, WebAssembly or Cache Storage) or the student
 * turned on Data Saver (a voice is a 60-80 MB download).
 */
export function piperVoices(): NeuralVoices | null {
  if (typeof Worker === "undefined" || typeof WebAssembly === "undefined" || typeof caches === "undefined") return null;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return null;
  return (shared ??= createPiperVoices(
    () => new Worker(new URL("./piper.worker.ts", import.meta.url), { type: "module", name: "rewise-voice" }),
  ));
}

let shared: NeuralVoices | null = null;

interface WorkerLike {
  postMessage(message: ToWorker): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<FromWorker>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

interface Pending {
  resolve(msg: FromWorker): void;
  reject(error: Error): void;
  onProgress?: (p: VoiceDownload) => void;
}

/** Exported for tests, which pass a fake worker. */
export function createPiperVoices(makeWorker: () => WorkerLike, idleMs = IDLE_MS, stallMs = STALL_MS): NeuralVoices {
  let worker: WorkerLike | null = null;
  let nextId = 1;
  const pending = new Map<number, Pending>();
  /** Loads by voice id; dropped when the worker stops. */
  const loads = new Map<string, { promise: Promise<NeuralSpeaker>; listeners: Set<(p: VoiceDownload) => void> }>();
  let idle: ReturnType<typeof setTimeout> | null = null;
  let stall: ReturnType<typeof setTimeout> | null = null;

  const fail = (message: string) => {
    const waiting = [...pending.values()];
    pending.clear();
    loads.clear();
    if (stall) clearTimeout(stall);
    worker?.terminate();
    worker = null;
    for (const p of waiting) p.reject(new Error(message));
  };

  /** Rearmed on every request and every message; disarmed when nothing is waiting. */
  const watch = () => {
    if (stall) clearTimeout(stall);
    stall = pending.size > 0 ? setTimeout(() => fail("voice stopped responding"), stallMs) : null;
  };

  const touch = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => {
      if (pending.size === 0) fail("voice stopped while idle");
      else touch();
    }, idleMs);
  };

  function request(msg: ToWorker, onProgress?: (p: VoiceDownload) => void): Promise<FromWorker> {
    if (!worker) {
      worker = makeWorker();
      worker.onmessage = ({ data }) => {
        const p = pending.get(data.id);
        if (data.type !== "progress") pending.delete(data.id);
        watch();
        if (!p) return;
        if (data.type === "progress") p.onProgress?.({ loaded: data.loaded, total: data.total });
        else if (data.type === "error") p.reject(new Error(data.message));
        else p.resolve(data);
      };
      worker.onerror = () => fail("voice worker crashed");
    }
    touch();
    return new Promise((resolve, reject) => {
      pending.set(msg.id, { resolve, reject, ...(onProgress ? { onProgress } : {}) });
      watch();
      worker!.postMessage(msg);
    });
  }

  function speakerFor(voice: PiperVoice, lang: string): NeuralSpeaker {
    const clips = new Map<string, Promise<Blob>>();
    return {
      lang,
      speak(text) {
        let clip = clips.get(text);
        if (!clip) {
          // A conversation makes clips without end: keep the newest (a recap has far fewer sentences than this).
          if (clips.size >= MAX_CLIPS) clips.delete(clips.keys().next().value!);
          // load() first: after an idle stop the new worker has no voice yet (it reloads from Cache Storage).
          clip = load(lang)
            .then(() => request({ type: "speak", id: nextId++, voiceId: voice.id, text }))
            .then((msg) => {
              if (msg.type !== "audio") throw new Error("no audio");
              return new Blob([msg.wav], { type: "audio/wav" });
            });
          clip.catch(() => clips.delete(text));
          clips.set(text, clip);
        }
        return clip;
      },
    };
  }

  function load(lang: string, onDownload?: (p: VoiceDownload) => void): Promise<NeuralSpeaker> {
    const voice = piperVoiceFor(lang);
    if (!voice) return Promise.reject(new Error(`no voice for ${lang}`));
    let entry = loads.get(voice.id);
    if (!entry) {
      // The worker holds one voice: loading this one replaces any other, so those must load again before speaking.
      loads.clear();
      const listeners = new Set<(p: VoiceDownload) => void>();
      const promise = request({ type: "load", id: nextId++, voice }, (p) => listeners.forEach((l) => l(p))).then(
        () => speakerFor(voice, lang),
      );
      promise.catch(() => loads.delete(voice.id));
      entry = { promise, listeners };
      loads.set(voice.id, entry);
    }
    if (onDownload) {
      const { listeners } = entry;
      listeners.add(onDownload);
      void entry.promise.finally(() => listeners.delete(onDownload)).catch(() => undefined);
    }
    return entry.promise;
  }

  return {
    has: (lang) => piperVoiceFor(lang) !== null,
    load,
    warm(lang) {
      if (piperVoiceFor(lang)) load(lang).catch(() => undefined);
    },
  };
}
