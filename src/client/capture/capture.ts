/**
 * Microphone capture: getUserMedia (with the browser's noise suppression) -> AudioContext -> high-pass clean-up (mic.ts)
 * -> AudioWorklet (resample to 16 kHz PCM16)
 * -> frames stamped on the session clock from the sample count (never Date.now()).
 *
 * Platform notes (WebKit / Chrome sources):
 * - iOS garbles audio if getUserMedia runs before audioWorklet.addModule (WebKit bug 275801), so
 *   the AudioContext is created and addModule is *initiated* first, then getUserMedia, and we
 *   connect when both resolve. Both are still started synchronously in the tap's call stack.
 * - The worklet resamples from the context's real sampleRate (it is not always what we ask for).
 * - Tracks can be muted by the OS after an interruption while still reporting live, so sustained
 *   digital silence (20 s, auto-recovering) and a frame-stall watchdog also count as interruptions.
 */
import { CAPTURE_FRAME_MS } from "@shared/config";
import type { InterruptionReason } from "@shared/session";
import workletUrl from "./pcm-worklet.ts?worker&url";
import { DIGITAL_SILENCE_MS, InterruptionTracker, SilenceDetector } from "./interruption";
import { cleanVoice, MIC_CONSTRAINTS } from "./mic";

/**
 * Audio objects created inside the PRIME_CONTINUE tap (iOS requires the AudioContext to be
 * created/resumed in a gesture) and handed to capture after the permission prompt resolves.
 */
export interface PreparedAudio {
  context: AudioContext;
  moduleLoaded: Promise<void>;
  /** The granted stream from the permission prompt; capture reuses it instead of a second getUserMedia. */
  stream: MediaStream | null;
  dispose(): void;
}

type WebkitWindow = typeof globalThis & { webkitAudioContext?: typeof AudioContext };

/** Call inside a user gesture. Returns null where Web Audio is unavailable. */
export function prepareAudio(): PreparedAudio | null {
  const Ctor = globalThis.AudioContext ?? (globalThis as WebkitWindow).webkitAudioContext;
  if (!Ctor) return null;
  const context = new Ctor({ latencyHint: "interactive" });
  const moduleLoaded = context.audioWorklet.addModule(workletUrl);
  moduleLoaded.catch(() => undefined);
  void context.resume().catch(() => undefined);
  const prepared: PreparedAudio = {
    context,
    moduleLoaded,
    stream: null,
    dispose() {
      prepared.stream?.getTracks().forEach((t) => t.stop());
      prepared.stream = null;
      if (context.state !== "closed") void context.close().catch(() => undefined);
    },
  };
  return prepared;
}

export interface CaptureOptions {
  /** Context + stream created during the priming tap; used instead of creating new ones. */
  prepared?: PreparedAudio | null;
  /** PCM16 mono 16 kHz frame; `atMs` = session-clock time of its first sample; `rms` its loudness (0 to 1). */
  onFrame(frame: Int16Array, atMs: number, rms?: number): void;
  /** `backdateMs`: the cause began this long before it was detected (digital silence). */
  onInterrupted(reason: InterruptionReason, backdateMs?: number): void;
  /** The microphone stream is available (permission settled); the engine's start watchdog counts from here. */
  onMediaReady?(): void;
  /** Every active interruption cause has cleared and audio is flowing again. */
  onRecovered(): void;
  /** Session-clock time of the first frame (non-zero when resuming mid-session). */
  clockOffsetMs?: number;
  /**
   * Whether the page being hidden (another tab or window, the phone locked) counts as an interruption. Default true: a
   * study session records the gap. Talk it through passes false: the student may look at another tab while they talk
   * (owner, 2026-12-12), and where the phone really stops the microphone in the background, the track's mute or the
   * stalled audio says so on its own.
   */
  hiddenInterrupts?: boolean;
}

export interface Capture {
  /** Resolves once audio is flowing into the worklet. Rejects if the mic is unavailable. */
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Smoothed RMS level 0..1; 0 when not capturing. */
  getLevel(): number;
  /** Restart the session-clock stamping at `sessionMs` (after an in-place recovery recorded a gap). */
  rebase(sessionMs: number): void;
  /**
   * Three falling notes (about a second) through the capture's own audio context, which the Start tap unlocked (iOS
   * plays nothing from a context made outside a tap). Resolves when they have played, or at once when there is no
   * running context.
   */
  ping?(): Promise<void>;
}

/**
 * The ping's notes: falling, so it is not taken for Talk it through's rising "heard you" chime. About a second in all
 * (owner, 2026-12-13: "a quick 1 second ping"), long enough to notice from across a desk.
 */
const PING_NOTES: ReadonlyArray<readonly [hz: number, ms: number]> = [
  [880, 280],
  [698, 280],
  [587, 380],
];

const STALL_MS = 2000;

export function createCapture(options: CaptureOptions): Capture {
  let ctx: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let node: AudioWorkletNode | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let sink: GainNode | null = null;
  let unfilter: (() => void) | null = null;
  let stopped = false;
  let level = 0;
  let frameIndex = 0;
  let offset = options.clockOffsetMs ?? 0;
  let lastFrameAt = 0;
  let watchdog: ReturnType<typeof setInterval> | null = null;
  const cleanups: Array<() => void> = [];

  const tracker = new InterruptionTracker(
    (reason, backdateMs) => options.onInterrupted(reason, backdateMs),
    () => options.onRecovered(),
  );
  const silence = new SilenceDetector(DIGITAL_SILENCE_MS);

  const teardown = async (): Promise<void> => {
    stopped = true;
    level = 0;
    if (watchdog) clearInterval(watchdog);
    watchdog = null;
    for (const c of cleanups.splice(0)) c();
    if (node) node.port.onmessage = null;
    try {
      node?.disconnect();
      source?.disconnect();
      sink?.disconnect();
    } catch {
      /* already disconnected */
    }
    unfilter?.();
    unfilter = null;
    stream?.getTracks().forEach((t) => t.stop());
    if (ctx && ctx.state !== "closed") await ctx.close().catch(() => undefined);
    ctx = null;
    stream = null;
    node = null;
  };

  return {
    async start() {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot capture audio.");
      // Everything below is initiated synchronously inside the caller's (tap's) call stack.
      const prepared = options.prepared ?? null;
      const made = prepared ?? prepareAudio();
      if (!made) throw new Error("This browser cannot capture audio.");
      const context = made.context;
      ctx = context;
      const moduleLoaded = made.moduleLoaded;
      const gotStream: Promise<MediaStream> = made.stream
        ? Promise.resolve(made.stream)
        : navigator.mediaDevices.getUserMedia({ audio: MIC_CONSTRAINTS });
      void context.resume().catch(() => undefined);

      const [mod, media] = await Promise.allSettled([moduleLoaded, gotStream]);
      if (media.status === "fulfilled") {
        stream = media.value;
        options.onMediaReady?.();
      }
      if (mod.status === "rejected" || media.status === "rejected") {
        await teardown();
        throw (mod.status === "rejected" ? mod.reason : (media as PromiseRejectedResult).reason) as Error;
      }
      if (stopped) {
        await teardown();
        return;
      }

      const track = media.value.getAudioTracks()[0];
      if (!track) {
        await teardown();
        throw new Error("No microphone track.");
      }
      source = context.createMediaStreamSource(media.value);
      node = new AudioWorkletNode(context, "pcm-capture", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
      sink = context.createGain();
      sink.gain.value = 0; // keeps the graph pulled without playing anything
      // The browser's noise suppression has already run; Rewise's own clean-up comes next (mic.ts).
      const voice = cleanVoice(context, source);
      unfilter = voice.disconnect;
      voice.output.connect(node);
      node.connect(sink);
      sink.connect(context.destination);

      lastFrameAt = performance.now();
      node.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
        if (stopped) return;
        lastFrameAt = performance.now();
        if (frameIndex === 0) performance.mark("rewise:capture-started");
        tracker.clear("audio-context-interrupted"); // frames flowing again clears a stall
        const frame = new Int16Array(e.data.pcm);
        level = level * 0.6 + Math.min(1, e.data.rms * 5) * 0.4;
        const s = silence.feed(e.data.rms, CAPTURE_FRAME_MS);
        // Non-zero frames returning clear it with no tap: the engine records the gap and rebases the clock.
        if (s === "silent") tracker.raise("digital-silence");
        else if (s === "audible") tracker.clear("digital-silence");
        // Stamped after the interruption bookkeeping above: a recovery triggered by this very frame has
        // already rebased the clock, so the frame lands after the gap rather than inside it.
        const atMs = offset + frameIndex * CAPTURE_FRAME_MS;
        frameIndex++;
        options.onFrame(frame, atMs, e.data.rms);
      };

      const on = <T extends EventTarget>(target: T, type: string, fn: () => void) => {
        target.addEventListener(type, fn);
        cleanups.push(() => target.removeEventListener(type, fn));
      };
      on(track, "mute", () => tracker.raise("track-muted"));
      on(track, "unmute", () => tracker.clear("track-muted"));
      on(track, "ended", () => tracker.raise("track-ended"));
      on(context, "statechange", () => {
        // "interrupted" is a non-standard iOS state (phone call, Siri, alarm).
        const state = context.state as string;
        if (state === "running") tracker.clear("audio-context-interrupted");
        else if (!stopped && (state === "interrupted" || state === "suspended")) tracker.raise("audio-context-interrupted");
      });
      // iOS may leave the context suspended after the gesture: nudge it on the next tap.
      on(document, "pointerdown", () => {
        if (!stopped && context.state !== "running") void context.resume().catch(() => undefined);
      });
      const hiddenInterrupts = options.hiddenInterrupts ?? true;
      on(document, "visibilitychange", () => {
        if (document.visibilityState === "hidden") {
          if (hiddenInterrupts) tracker.raise("page-hidden");
        } else {
          tracker.clear("page-hidden");
          void context.resume().catch(() => undefined);
        }
      });
      watchdog = setInterval(() => {
        if (!stopped && performance.now() - lastFrameAt > STALL_MS) tracker.raise("audio-context-interrupted");
      }, 1000);
    },

    async stop() {
      await teardown();
    },

    rebase(sessionMs) {
      offset = sessionMs;
      frameIndex = 0;
    },

    getLevel() {
      return stopped || !ctx ? 0 : level;
    },

    ping() {
      const context = ctx;
      if (stopped || !context || context.state !== "running") return Promise.resolve();
      return new Promise<void>((resolve) => {
        try {
          let at = context.currentTime + 0.02;
          for (const [hz, ms] of PING_NOTES) {
            const osc = context.createOscillator();
            const gain = context.createGain();
            osc.type = "sine";
            osc.frequency.value = hz;
            const end = at + ms / 1000;
            gain.gain.setValueAtTime(0, at);
            gain.gain.linearRampToValueAtTime(0.18, at + 0.01);
            gain.gain.setValueAtTime(0.18, end - 0.04);
            gain.gain.linearRampToValueAtTime(0, end);
            osc.connect(gain).connect(context.destination);
            osc.start(at);
            osc.stop(end);
            at = end + 0.03;
          }
          setTimeout(resolve, Math.ceil((at - context.currentTime) * 1000) + 50);
        } catch {
          resolve();
        }
      });
    },
  };
}
