/**
 * Primary model with a backup: the Mac Studio's local model first, Workers AI when the Studio cannot answer.
 *
 * Any failure of the primary except the caller's own abort moves that call to the backup: the Studio asleep or
 * offline (the tunnel answers 502/530), busy (the gateway answers 503), timed out, or a reply that is not valid
 * JSON. A text stream moves only if it fails before its first word; after that the caller has shown text, so the
 * error is the caller's to handle. A text stream that asks for it (`firstWordMs`) also moves when the primary has not
 * written its first word in time: the Studio is shared, and a conversation cannot wait 10 to 20 s on its queue
 * (measured 2026-12-12).
 *
 * A structured call with a deadline (`deadlineAt`, a report's passes) gives the primary only the time that leaves the
 * backup BACKUP_RESERVE_MS, and skips it when that is under MIN_PRIMARY_MS.
 *
 * When the primary cannot be reached (LlmUnavailableError), or a deadline call gave it SLOW_IS_DOWN_MS or more without
 * an answer, it is skipped for `cooldownMs`, so a session does not wait on a dead or hung tunnel call after call. The state lives in the `breaker` the caller passes: one per Worker
 * isolate in production (module scope in select.ts), one per test.
 */
import { LlmError, type LlmClient, type LlmStructuredRequest, type LlmTextRequest } from "@shared/llm";
import { LlmUnavailableError } from "./workers-ai";

export const PRIMARY_COOLDOWN_MS = 60_000;

/**
 * A call with a deadline (`deadlineAt`, a report's passes) leaves the backup this long: Workers AI answers a topic pass
 * in 10 to 30 s. The primary gets what is left before that, and is not asked at all with less than MIN_PRIMARY_MS.
 */
export const BACKUP_RESERVE_MS = 40_000;
export const MIN_PRIMARY_MS = 10_000;
/**
 * A primary that had at least this long for a structured call and still had not answered is treated as down for the
 * cooldown, as an unreachable one is: a hung Studio would otherwise cost every pass of every report its whole budget.
 * Under the outline's budget (about 30 s: src/server/analysis/pipeline.ts OUTLINE_SHARE), so a Studio that cannot
 * answer the outline is skipped for the topics that follow.
 */
export const SLOW_IS_DOWN_MS = 25_000;

export interface Breaker {
  /** Time until which the primary is skipped (epoch ms). */
  openUntil: number;
}

export interface FallbackOptions {
  breaker: Breaker;
  cooldownMs?: number;
  now?: () => number;
  /** Called once per call that went to the backup, with the reason (a fixed adapter message, never prompt text). */
  onFallback?: (purpose: string, reason: string) => void;
}

export function createFallbackLlm(primary: LlmClient, backup: LlmClient, options: FallbackOptions): LlmClient {
  const now = options.now ?? Date.now;
  const cooldownMs = options.cooldownMs ?? PRIMARY_COOLDOWN_MS;
  const { breaker } = options;

  const skipPrimary = () => now() < breaker.openUntil;

  /** True when the call should go to the backup after this primary failure. */
  function moveOn(purpose: string, error: unknown, signal: AbortSignal | undefined): boolean {
    if (signal?.aborted) return false;
    if (error instanceof LlmUnavailableError) breaker.openUntil = now() + cooldownMs;
    options.onFallback?.(purpose, error instanceof LlmError ? error.message : error instanceof Error ? error.name : "unknown");
    return true;
  }

  return {
    kind: primary.kind,

    async structured<T>(request: LlmStructuredRequest<T>, signal?: AbortSignal): Promise<T> {
      if (skipPrimary()) {
        options.onFallback?.(request.purpose, "primary cooling down");
        return backup.structured(request, signal);
      }
      const budget = request.deadlineAt === undefined ? null : request.deadlineAt - now() - BACKUP_RESERVE_MS;
      if (budget !== null && budget < MIN_PRIMARY_MS) {
        options.onFallback?.(request.purpose, "no time for the primary");
        return backup.structured(request, signal);
      }
      // The primary is given up on at its budget, so the backup still has time before the deadline.
      const own = new AbortController();
      const forward = () => own.abort();
      if (signal?.aborted) own.abort();
      else signal?.addEventListener("abort", forward, { once: true });
      let slow = false;
      const timer =
        budget === null
          ? null
          : setTimeout(() => {
              slow = true;
              own.abort();
            }, budget);
      try {
        return await primary.structured(request, own.signal);
      } catch (error) {
        if (signal?.aborted) throw error;
        if (slow) {
          if (budget !== null && budget >= SLOW_IS_DOWN_MS) breaker.openUntil = now() + cooldownMs;
          options.onFallback?.(request.purpose, "primary too slow for the deadline");
        } else if (!moveOn(request.purpose, error, signal)) throw error;
        return backup.structured(request, signal);
      } finally {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener("abort", forward);
      }
    },

    async *streamText(request: LlmTextRequest, signal?: AbortSignal): AsyncIterable<string> {
      if (skipPrimary()) {
        options.onFallback?.(request.purpose, "primary cooling down");
        request.onBackup?.();
        yield* backup.streamText(request, signal);
        return;
      }
      let started = false;
      // A primary slow to write its first word is given up on, for a reply someone is waiting on.
      const own = new AbortController();
      const forward = () => own.abort();
      if (signal?.aborted) own.abort();
      else signal?.addEventListener("abort", forward, { once: true });
      let slow = false;
      const deadline = request.firstWordMs
        ? setTimeout(() => {
            if (started) return;
            slow = true;
            own.abort();
          }, request.firstWordMs)
        : null;
      try {
        for await (const delta of primary.streamText(request, own.signal)) {
          if (!started) {
            started = true;
            if (deadline) clearTimeout(deadline);
          }
          yield delta;
        }
        return;
      } catch (error) {
        if (started || signal?.aborted) throw error;
        // Slow is not down: the primary is busy, not unreachable, so it is not skipped for the calls after this one.
        if (slow) options.onFallback?.(request.purpose, "primary slow to start");
        else if (!moveOn(request.purpose, error, signal)) throw error;
      } finally {
        if (deadline) clearTimeout(deadline);
        signal?.removeEventListener("abort", forward);
      }
      request.onBackup?.();
      yield* backup.streamText(request, signal);
    },
  };
}
