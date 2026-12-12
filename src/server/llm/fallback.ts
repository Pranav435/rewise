/**
 * Primary model with a backup: the Mac Studio's local model first, Workers AI when the Studio cannot answer.
 *
 * Any failure of the primary except the caller's own abort moves that call to the backup: the Studio asleep or
 * offline (the tunnel answers 502/530), busy (the gateway answers 503), timed out, or a reply that is not valid
 * JSON. A text stream moves only if it fails before its first word; after that the caller has shown text, so the
 * error is the caller's to handle.
 *
 * When the primary cannot be reached (LlmUnavailableError), it is skipped for `cooldownMs`, so a session does not
 * wait on a dead tunnel call after call. The state lives in the `breaker` the caller passes: one per Worker
 * isolate in production (module scope in select.ts), one per test.
 */
import { LlmError, type LlmClient, type LlmStructuredRequest, type LlmTextRequest } from "@shared/llm";
import { LlmUnavailableError } from "./workers-ai";

export const PRIMARY_COOLDOWN_MS = 60_000;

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
      try {
        return await primary.structured(request, signal);
      } catch (error) {
        if (!moveOn(request.purpose, error, signal)) throw error;
        return backup.structured(request, signal);
      }
    },

    async *streamText(request: LlmTextRequest, signal?: AbortSignal): AsyncIterable<string> {
      if (skipPrimary()) {
        options.onFallback?.(request.purpose, "primary cooling down");
        yield* backup.streamText(request, signal);
        return;
      }
      let started = false;
      try {
        for await (const delta of primary.streamText(request, signal)) {
          started = true;
          yield delta;
        }
        return;
      } catch (error) {
        if (started || !moveOn(request.purpose, error, signal)) throw error;
      }
      yield* backup.streamText(request, signal);
    },
  };
}
