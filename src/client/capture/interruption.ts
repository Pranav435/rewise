import type { InterruptionReason } from "@shared/session";

/**
 * Causes the tracker knows about. "digital-silence" is the soft heuristic (exact-zero audio while the
 * track claims to be live): it reports as "track-muted" but is tracked separately, so a real track
 * `unmute` never clears it and returning sound never clears a real mute.
 */
export type InterruptionCause = InterruptionReason | "digital-silence";

/**
 * Tracks the set of active interruption causes. Fires `onInterrupted` when the first cause is
 * raised and `onRecovered` when the last one clears, so the engine sees clean transitions even
 * when several causes (page hidden + context suspended) overlap.
 */
export class InterruptionTracker {
  private readonly active = new Set<InterruptionCause>();

  constructor(
    private readonly onInterrupted: (reason: InterruptionReason, backdateMs?: number) => void,
    private readonly onRecovered: () => void,
  ) {}

  raise(cause: InterruptionCause): void {
    const wasClear = this.active.size === 0;
    this.active.add(cause);
    if (wasClear) {
      // Digital silence is only detected after the zeros have run for DIGITAL_SILENCE_MS: say so, so the gap starts when they began.
      if (cause === "digital-silence") this.onInterrupted("track-muted", DIGITAL_SILENCE_MS);
      else this.onInterrupted(cause);
    }
  }

  clear(cause: InterruptionCause): void {
    if (this.active.delete(cause) && this.active.size === 0) this.onRecovered();
  }

  get interrupted(): boolean {
    return this.active.size > 0;
  }
}

/** Exact-zero audio this long is treated as a muted mic. Long, because iOS noise suppression can emit true zeros in a quiet room. */
export const DIGITAL_SILENCE_MS = 20_000;

/** Sustained exact-zero RMS means the OS muted the mic while the track still claims to be live. */
export class SilenceDetector {
  private silentMs = 0;
  private flagged = false;

  constructor(private readonly thresholdMs: number = DIGITAL_SILENCE_MS) {}

  /** Returns "silent" once when the threshold is crossed, "audible" once when sound returns. */
  feed(rms: number, frameMs: number): "silent" | "audible" | null {
    if (rms === 0) {
      this.silentMs += frameMs;
      if (!this.flagged && this.silentMs > this.thresholdMs) {
        this.flagged = true;
        return "silent";
      }
      return null;
    }
    this.silentMs = 0;
    if (this.flagged) {
      this.flagged = false;
      return "audible";
    }
    return null;
  }
}
