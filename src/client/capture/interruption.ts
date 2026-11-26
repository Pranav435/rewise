import type { InterruptionReason } from "@shared/session";

/**
 * Tracks the set of active interruption causes. Fires `onInterrupted` when the first cause is
 * raised and `onRecovered` when the last one clears, so the engine sees clean transitions even
 * when several causes (page hidden + context suspended) overlap.
 */
export class InterruptionTracker {
  private readonly active = new Set<InterruptionReason>();

  constructor(
    private readonly onInterrupted: (reason: InterruptionReason) => void,
    private readonly onRecovered: () => void,
  ) {}

  raise(reason: InterruptionReason): void {
    const wasClear = this.active.size === 0;
    this.active.add(reason);
    if (wasClear) this.onInterrupted(reason);
  }

  clear(reason: InterruptionReason): void {
    if (this.active.delete(reason) && this.active.size === 0) this.onRecovered();
  }

  get interrupted(): boolean {
    return this.active.size > 0;
  }
}

/** Sustained exact-zero RMS means the OS muted the mic while the track still claims to be live. */
export class SilenceDetector {
  private silentMs = 0;
  private flagged = false;

  constructor(private readonly thresholdMs: number = 3000) {}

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
