/**
 * Plays Gemini Live's voice: 16-bit mono PCM at 24 kHz, in chunks as they arrive, back to back with no gaps, through
 * the AudioContext the opening tap unlocked (src/client/talk/prime.ts). Stops at once when the student cuts in.
 */

export const LIVE_OUTPUT_RATE = 24_000;

export interface PcmPlayer {
  /** Queues a chunk after what is already queued. */
  push(pcm: Int16Array): void;
  /** Stops at once and forgets what was queued. */
  stop(): void;
  /** Milliseconds queued since the last stop(), and of those, played so far. */
  progress(): { queuedMs: number; playedMs: number };
  /** True while something is playing or queued. */
  busy(): boolean;
  /** Called once everything queued has played (not after stop()). */
  onDrain(listener: () => void): void;
  dispose(): void;
}

/** Ahead of now that the first chunk starts: enough for the context to schedule it without a click. */
const LEAD_S = 0.04;

export function createPcmPlayer(context: AudioContext): PcmPlayer {
  let sources = new Set<AudioBufferSourceNode>();
  /** Scheduled chunks since the last stop: when each starts and how long it lasts, in context seconds. */
  let scheduled: Array<{ at: number; dur: number }> = [];
  let nextAt = 0;
  let drain: (() => void) | null = null;
  const gain = context.createGain();
  gain.connect(context.destination);

  const resume = () => {
    if (context.state === "suspended") void context.resume().catch(() => undefined);
  };

  return {
    push(pcm) {
      if (pcm.length === 0 || context.state === "closed") return;
      resume();
      const buffer = context.createBuffer(1, pcm.length, LIVE_OUTPUT_RATE);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < pcm.length; i++) data[i] = pcm[i]! / 32768;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      const at = Math.max(nextAt, context.currentTime + LEAD_S);
      source.start(at);
      nextAt = at + buffer.duration;
      scheduled.push({ at, dur: buffer.duration });
      sources.add(source);
      const own = sources;
      source.onended = () => {
        own.delete(source);
        // Only the set of the current run: a stop() replaced it, and an old source ending says nothing.
        if (own === sources && own.size === 0) drain?.();
      };
    },
    stop() {
      const old = sources;
      sources = new Set();
      for (const s of old) {
        s.onended = null;
        try {
          s.stop();
        } catch {
          // Already stopped.
        }
        s.disconnect();
      }
      scheduled = [];
      nextAt = 0;
    },
    progress() {
      const now = context.currentTime;
      let queuedMs = 0;
      let playedMs = 0;
      for (const { at, dur } of scheduled) {
        queuedMs += dur * 1000;
        playedMs += Math.min(dur, Math.max(0, now - at)) * 1000;
      }
      return { queuedMs, playedMs };
    },
    busy: () => sources.size > 0,
    onDrain(listener) {
      drain = listener;
    },
    dispose() {
      this.stop();
      drain = null;
      gain.disconnect();
    },
  };
}
