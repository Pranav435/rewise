/**
 * The recap's neural voice, off the main thread so the page and the screen reader stay responsive: Piper models run
 * with ONNX Runtime Web (WebAssembly, one thread), with espeak-ng (piper-phonemize) turning text into phonemes.
 * Everything it downloads (the model, the runtime, espeak-ng-data) goes into Cache Storage, so a voice downloads once.
 */
import * as ort from "onnxruntime-web/wasm";
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import createPiperPhonemize, { type PiperPhonemizeModule } from "./vendor/piper-phonemize.js";
import phonemizeWasmUrl from "./vendor/piper-phonemize.wasm?url";
import espeakDataUrl from "./vendor/espeak-ng.data?url";
import { encodeWav, phonemeIds, speakable, type PiperConfig } from "./phonemes";
import { VOICE_CACHE, type FromWorker, type ToWorker } from "./protocol";
import { configUrl, modelUrl, type PiperVoice } from "./voices";

interface WorkerScope {
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
  location: { origin: string };
}
const scope = self as unknown as WorkerScope;

/** Silence after each sentence: the pause before the next one. */
const SENTENCE_PAUSE_SECONDS = 0.25;

/**
 * A URL's bytes, from Cache Storage or the network (then cached). `onBytes` gets the running total while it downloads;
 * `signal` abandons the download (nothing is cached).
 */
async function cachedBytes(url: string, onBytes?: (loaded: number) => void, signal?: AbortSignal): Promise<ArrayBuffer> {
  const cache = await caches.open(VOICE_CACHE).catch(() => null);
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit) return hit.arrayBuffer();
  // No Referer: Hugging Face answers 404, without CORS, to requests referred from a *.workers.dev page (measured
  // 2026-11-29 on the deployed app; without a referrer, or from another site, the same request works). It also keeps
  // the site out of the request.
  const res = await fetch(url, { referrerPolicy: "no-referrer", ...(signal ? { signal } : {}) });
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
  const reader = res.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value as Uint8Array<ArrayBuffer>);
    loaded += value.length;
    onBytes?.(loaded);
  }
  const blob = new Blob(chunks, { type: res.headers.get("content-type") ?? "application/octet-stream" });
  chunks.length = 0; // a 63 MB model: do not hold it twice
  await cache?.put(url, new Response(blob)).catch(() => undefined); // full storage: still play, just not cached
  return blob.arrayBuffer();
}

/** Drops cached copies of this app's runtime files from earlier builds (their URLs carry a content hash). */
async function dropStaleRuntime(current: readonly string[]): Promise<void> {
  const cache = await caches.open(VOICE_CACHE).catch(() => null);
  if (!cache) return;
  const keep = new Set(current.map((u) => new URL(u, scope.location.origin).href));
  for (const req of await cache.keys()) {
    if (new URL(req.url).origin === scope.location.origin && !keep.has(req.url)) await cache.delete(req);
  }
}

let runtime: Promise<{ phonemizer: Phonemizer }> | null = null;

interface Phonemizer {
  phonemes(espeakVoice: string, text: string): string[];
}

async function makePhonemizer(): Promise<Phonemizer> {
  const [wasmBinary, data] = await Promise.all([cachedBytes(phonemizeWasmUrl), cachedBytes(espeakDataUrl)]);
  const lines: string[] = [];
  const errors: string[] = [];
  const mod: PiperPhonemizeModule = await createPiperPhonemize({
    print: (line) => lines.push(line),
    printErr: (line) => errors.push(line),
    wasmBinary,
    getPreloadedPackage: () => data,
  });
  return {
    phonemes(espeakVoice, text) {
      lines.length = 0;
      errors.length = 0;
      mod.callMain(["-l", espeakVoice, "--input", JSON.stringify([{ text }]), "--espeak_data", "/espeak-ng-data"]);
      if (lines.length === 0) throw new Error(`phonemizer: ${errors.join(" ") || "no output"}`);
      return lines.flatMap((l) => (JSON.parse(l) as { phonemes: string[] }).phonemes);
    },
  };
}

function loadRuntime(): Promise<{ phonemizer: Phonemizer }> {
  runtime ??= (async () => {
    const [wasmBinary, phonemizer] = await Promise.all([cachedBytes(ortWasmUrl), makePhonemizer()]);
    ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which the app does not have
    ort.env.wasm.wasmBinary = wasmBinary;
    ort.env.logLevel = "error";
    void dropStaleRuntime([ortWasmUrl, phonemizeWasmUrl, espeakDataUrl]);
    return { phonemizer };
  })();
  runtime.catch(() => (runtime = null)); // a failed download can be retried
  return runtime;
}

let loaded: { voice: PiperVoice; config: PiperConfig; session: ort.InferenceSession } | null = null;
/** The voice being loaded now. A load for another voice abandons it: an early guess must not hold up the real one. */
let loading: { voiceId: string; abort: AbortController } | null = null;

async function load(voice: PiperVoice, onProgress: (loaded: number, total: number) => void): Promise<void> {
  if (loaded?.voice.id === voice.id) return;
  const abort = new AbortController();
  loading = { voiceId: voice.id, abort };
  const [, configBytes, model] = await Promise.all([
    loadRuntime(),
    cachedBytes(configUrl(voice), undefined, abort.signal),
    cachedBytes(modelUrl(voice), (n) => onProgress(n, Math.max(n, voice.bytes)), abort.signal),
  ]).finally(() => {
    if (loading?.abort === abort) loading = null;
  });
  const config = JSON.parse(new TextDecoder().decode(configBytes)) as PiperConfig;
  const session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ["wasm"] });
  const previous = loaded;
  loaded = { voice, config, session };
  await previous?.session.release().catch(() => undefined);
}

async function speak(voiceId: string, text: string): Promise<ArrayBuffer> {
  const rt = await loadRuntime();
  if (!loaded || loaded.voice.id !== voiceId) throw new Error("voice not loaded");
  const { config, session } = loaded;
  const ids = phonemeIds(rt.phonemizer.phonemes(config.espeak.voice, speakable(text)), config);
  const { noise_scale, length_scale, noise_w } = config.inference;
  const feeds: Record<string, ort.Tensor> = {
    input: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor("int64", BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor("float32", Float32Array.from([noise_scale, length_scale, noise_w]), [3]),
  };
  if (config.num_speakers > 1) feeds.sid = new ort.Tensor("int64", BigInt64Array.from([0n]), [1]);
  const out = await session.run(feeds);
  const pcm = out.output!.data as Float32Array;
  return encodeWav(pcm, config.audio.sample_rate, SENTENCE_PAUSE_SECONDS);
}

// One job at a time: inference is single-threaded, and a load must finish before the sentences that follow it.
let queue: Promise<unknown> = Promise.resolve();

scope.onmessage = ({ data: msg }) => {
  if (msg.type === "load" && loading && loading.voiceId !== msg.voice.id) loading.abort.abort();
  queue = queue.then(async () => {
    try {
      if (msg.type === "load") {
        let last = -1;
        await load(msg.voice, (n, total) => {
          const pct = Math.floor((n / total) * 100);
          if (pct === last) return;
          last = pct;
          scope.postMessage({ type: "progress", id: msg.id, loaded: n, total });
        });
        scope.postMessage({ type: "loaded", id: msg.id });
      } else {
        const wav = await speak(msg.voiceId, msg.text);
        scope.postMessage({ type: "audio", id: msg.id, wav }, [wav]);
      }
    } catch (e) {
      scope.postMessage({ type: "error", id: msg.id, message: e instanceof Error ? e.message : String(e) });
    }
  });
};
