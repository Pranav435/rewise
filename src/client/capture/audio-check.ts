/**
 * The sound check's recordings (src/core/audio-check.ts says what they mean): a few seconds of the quiet room, the
 * student reading a sentence, and three bursts of hiss through the speaker with what the microphone heard of them.
 *
 * It borrows the session's capture path (the same AudioContext set-up and the pcm-capture worklet, so the same 16 kHz
 * samples), but asks for the microphone with echo cancellation, noise suppression and gain control off: the check is
 * about the room as it is, and echo cancellation would remove the very bursts it listens for. The microphone is let go
 * as soon as the last recording ends; the audio context stays open for playing the recording back, until dispose().
 */
import { CAPTURE_SAMPLE_RATE } from "@shared/config";
import { ECHO_BURST_MS, ECHO_BURSTS, ECHO_SPACING_MS, type AudioCheckRecording } from "../../core/audio-check";
import { prepareAudio, type PreparedAudio } from "./capture";

export type AudioCheckStep = "starting" | "quiet" | "speak" | "echo";

/** How long each recording lasts. */
export const QUIET_MS = 3_000;
export const SPEAK_MS = 7_000;
/** Done speaking may end the reading early, but not before this. */
export const SPEAK_MIN_MS = 2_500;
/** Before the first burst, and after the last one's tail has had time to die away. */
const ECHO_LEAD_MS = 300;
const ECHO_TAIL_MS = 600;

export interface AudioCheckRunner {
  /**
   * Call inside the tap (iOS makes audio only from a context created in one). Resolves with the recordings, or
   * rejects with the browser's error: NotAllowedError when the microphone is blocked, NotFoundError when there is none.
   */
  run(options: { echo: boolean; onStep(step: AudioCheckStep): void }): Promise<AudioCheckRecording>;
  /** The microphone's loudness now, 0 to 1, for a meter. */
  level(): number;
  /** Ends the reading early (after SPEAK_MIN_MS). */
  doneSpeaking(): void;
  /** Plays samples at the capture rate through the speaker; resolves when they end or are stopped. */
  play(samples: Float32Array): Promise<void>;
  stopPlaying(): void;
  dispose(): void;
}

export class AudioCheckAbort extends Error {
  override name = "AbortError";
}

/** No microphone API or no Web Audio in this browser. */
class Unsupported extends Error {
  override name = "NotSupportedError";
}

export function createAudioCheck(): AudioCheckRunner {
  let prepared: PreparedAudio | null = null;
  let stream: MediaStream | null = null;
  let node: AudioWorkletNode | null = null;
  let disposed = false;
  let level = 0;
  /** The recording being filled, and what to do when it is full. */
  let bucket: { chunks: Float32Array[]; have: number; want: number; min: number; endAsked: boolean; done: () => void } | null = null;
  let playing: AudioBufferSourceNode | null = null;
  let endPlaying: (() => void) | null = null;
  const aborters = new Set<(e: Error) => void>();

  const context = () => prepared?.context ?? null;

  function stopPlaying() {
    const src = playing;
    const end = endPlaying;
    playing = null;
    endPlaying = null;
    try {
      src?.stop();
    } catch {
      /* never started */
    }
    end?.();
  }

  function releaseMic() {
    if (node) node.port.onmessage = null;
    try {
      node?.disconnect();
    } catch {
      /* already disconnected */
    }
    node = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    level = 0;
  }

  function onFrame(pcm: Int16Array) {
    let sum = 0;
    const samples = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) {
      const v = pcm[i]! / 32768;
      samples[i] = v;
      sum += v * v;
    }
    // The meter in dB: raw microphones (no gain control) run quiet, so a linear scale would barely move for a voice.
    const db = 10 * Math.log10(sum / Math.max(1, pcm.length) + 1e-12);
    level = level * 0.5 + Math.min(1, Math.max(0, (db + 65) / 50)) * 0.5;
    const b = bucket;
    if (!b) return;
    b.chunks.push(samples);
    b.have += samples.length;
    if (b.have >= b.want || (b.endAsked && b.have >= b.min)) b.done();
  }

  /** Collects `ms` of microphone audio (or until doneSpeaking(), once `minMs` is in). */
  function record(ms: number, minMs = ms): Promise<Float32Array> {
    return new Promise<Float32Array>((resolve, reject) => {
      const toSamples = (t: number) => Math.round((CAPTURE_SAMPLE_RATE * t) / 1000);
      const b = {
        chunks: [] as Float32Array[],
        have: 0,
        want: toSamples(ms),
        min: toSamples(minMs),
        /** doneSpeaking() came before `min` was in: it ends as soon as it is. */
        endAsked: false,
        done: () => {
          bucket = null;
          aborters.delete(reject);
          const out = new Float32Array(b.have);
          let at = 0;
          for (const c of b.chunks) {
            out.set(c, at);
            at += c.length;
          }
          resolve(out);
        },
      };
      bucket = b;
      aborters.add(reject);
    });
  }

  function wait(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const id = setTimeout(() => {
        aborters.delete(onAbort);
        resolve();
      }, ms);
      const onAbort = (e: Error) => {
        clearTimeout(id);
        reject(e);
      };
      aborters.add(onAbort);
    });
  }

  /** Two short rising notes: start reading now. */
  function cue(ctx: AudioContext): number {
    let at = ctx.currentTime + 0.02;
    for (const [hz, ms] of [
      [660, 110],
      [880, 150],
    ] as const) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = hz;
      const end = at + ms / 1000;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.2, at + 0.01);
      gain.gain.setValueAtTime(0.2, end - 0.03);
      gain.gain.linearRampToValueAtTime(0, end);
      osc.connect(gain).connect(ctx.destination);
      osc.start(at);
      osc.stop(end);
      at = end + 0.03;
    }
    return (at - ctx.currentTime) * 1000;
  }

  /** The test bursts: white noise with 3 ms edges, cut off sharply so the room's own decay is what follows. */
  function bursts(ctx: AudioContext, startIn: number) {
    const len = Math.round((ctx.sampleRate * ECHO_BURST_MS) / 1000);
    const ramp = Math.round(ctx.sampleRate * 0.003);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const edge = Math.min(1, i / ramp, (len - 1 - i) / ramp);
      data[i] = (Math.random() * 2 - 1) * edge;
    }
    const gain = ctx.createGain();
    gain.gain.value = 0.5;
    gain.connect(ctx.destination);
    for (let b = 0; b < ECHO_BURSTS; b++) {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(gain);
      src.start(ctx.currentTime + (startIn + b * ECHO_SPACING_MS) / 1000);
    }
  }

  return {
    async run({ echo, onStep }) {
      onStep("starting");
      if (!navigator.mediaDevices?.getUserMedia) throw new Unsupported("This browser cannot use the microphone.");
      // Synchronously, inside the tap: the context and the worklet first (see capture.ts on iOS), then the microphone.
      prepared = prepareAudio();
      if (!prepared) throw new Unsupported("This browser cannot play or record audio.");
      const ctx = prepared.context;
      const gotStream = navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
      const [mod, media] = await Promise.allSettled([prepared.moduleLoaded, gotStream]);
      if (media.status === "fulfilled") stream = media.value;
      if (disposed) {
        releaseMic();
        throw new AudioCheckAbort("Closed.");
      }
      if (media.status === "rejected") throw media.reason as Error;
      if (mod.status === "rejected") throw mod.reason as Error;
      void ctx.resume().catch(() => undefined);

      const source = ctx.createMediaStreamSource(media.value);
      node = new AudioWorkletNode(ctx, "pcm-capture", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
      const sink = ctx.createGain();
      sink.gain.value = 0; // pulls the graph without playing the microphone back
      source.connect(node);
      node.connect(sink);
      sink.connect(ctx.destination);
      node.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer }>) => onFrame(new Int16Array(e.data.pcm));

      try {
        onStep("quiet");
        const quiet = await record(QUIET_MS);
        onStep("speak");
        // The cue plays before the reading is recorded, so it is not taken for the student's voice.
        await wait(cue(ctx) + 120);
        const voice = await record(SPEAK_MS, SPEAK_MIN_MS);
        let heard: Float32Array | null = null;
        if (echo) {
          onStep("echo");
          await wait(250);
          bursts(ctx, ECHO_LEAD_MS);
          heard = await record(ECHO_LEAD_MS + ECHO_BURSTS * ECHO_SPACING_MS + ECHO_TAIL_MS);
        }
        return { rate: CAPTURE_SAMPLE_RATE, quiet, voice, echo: heard };
      } finally {
        releaseMic();
      }
    },

    level: () => level,

    doneSpeaking() {
      // The button is enabled on a timer, but the audio can lag it (a busy phone): a tap before SPEAK_MIN_MS of it is
      // in is kept, not dropped, so the reading still ends early.
      if (!bucket) return;
      if (bucket.have >= bucket.min) bucket.done();
      else bucket.endAsked = true;
    },

    play(samples) {
      const ctx = context();
      stopPlaying();
      if (!ctx || disposed || samples.length === 0) return Promise.resolve();
      void ctx.resume().catch(() => undefined);
      return new Promise<void>((resolve) => {
        const buffer = ctx.createBuffer(1, samples.length, CAPTURE_SAMPLE_RATE);
        buffer.getChannelData(0).set(samples);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        const finish = () => {
          if (playing === src) {
            playing = null;
            endPlaying = null;
          }
          resolve();
        };
        src.onended = finish;
        playing = src;
        endPlaying = finish;
        src.start();
      });
    },

    stopPlaying,

    dispose() {
      if (disposed) return;
      disposed = true;
      stopPlaying();
      for (const abort of [...aborters]) abort(new AudioCheckAbort("Closed."));
      aborters.clear();
      bucket = null;
      releaseMic();
      prepared?.dispose();
      prepared = null;
    },
  };
}
