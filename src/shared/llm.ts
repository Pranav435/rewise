/**
 * Server-side LLM seam. Owned by the orchestrator.
 * Adapters (src/server/llm/):
 *   - workers-ai.ts: OpenAI-style chat completions: Cloudflare Workers AI (env.AI binding in the Worker, REST from
 *                    Node scripts) or the Mac Studio's local model (openAiTransport), structured outputs,
 *                    model = AI_MODEL or ANALYSIS_MODEL, images to VISION_MODEL.
 *   - fallback.ts:   the local model first, Workers AI when it cannot answer (select.ts, when LOCAL_LLM_URL is set).
 *   - fake.ts:       fixture responses, used in mock mode (FORCE_MOCK=1, or no AI binding).
 * The analysis pipeline depends only on this interface.
 */
import type { z } from "zod";

export type LlmEffort = "low" | "medium" | "high";

export type LlmContent =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: "image/jpeg" | "image/png" | "image/webp"; base64: string }
  | { type: "pdf"; base64: string };

export interface LlmStructuredRequest<T> {
  /** Short label for logs and fake-fixture lookup, e.g. "outline", "topic", "doubts", "material". */
  purpose: string;
  system: string;
  content: LlmContent[];
  /** Validates the parsed output. */
  schema: z.ZodType<T>;
  /** JSON Schema sent to the model for structured output (derived with z.toJSONSchema). */
  jsonSchema: Record<string, unknown>;
  effort: LlmEffort;
  maxTokens: number;
  /**
   * A second try after the first failed. Structured calls are seeded so the same input gives the same answer
   * (src/shared/config.ts STRUCTURED_SEED); a retry is sampled with a fresh seed instead, or an output that came back
   * unusable (broken JSON, a missing field, a reasoning loop cut off at maxTokens) would come back the same again,
   * on this retry and on every later re-run of the analysis.
   */
  retry?: boolean;
  /**
   * When the answer is needed by (epoch ms), for a call with a deadline (a report's passes). The fallback client gives
   * its primary only the time that leaves the backup room to answer, and goes straight to the backup when too little
   * is left. The caller's signal ends the call at the deadline itself.
   */
  deadlineAt?: number;
}

export interface LlmTextRequest {
  purpose: string;
  system: string;
  content: LlmContent[];
  effort: LlmEffort;
  maxTokens: number;
  /**
   * For a reply someone is waiting on (Talk it through): when the primary model has not written its first word by
   * then (busy with other work), the call goes to the backup instead. Only the fallback client reads it.
   */
  firstWordMs?: number;
  /** Called when the call goes to the backup model instead of the primary. Only the fallback client calls it. */
  onBackup?: () => void;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "LlmError";
  }
}

/**
 * The model's provider has no allowance left today (Workers AI 4006: the account's daily Neurons are used up; they
 * come back at 00:00 UTC, 05:30 in India). Retrying today does not help, so the student is told when it will.
 */
export class LlmQuotaError extends LlmError {
  constructor(message = "Workers AI daily free allocation used up (4006)") {
    super(message, false);
    this.name = "LlmQuotaError";
  }
}

/** What the student is told when the daily allowance is used up (LlmQuotaError). */
export const QUOTA_MESSAGE = "Rewise has reached its daily limit. Your session is saved: try again after 5:30 am.";

export interface LlmClient {
  readonly kind: "workers-ai" | "local" | "fake";
  /** Resolves with schema-validated output or rejects with LlmError. */
  structured<T>(request: LlmStructuredRequest<T>, signal?: AbortSignal): Promise<T>;
  /** Yields text deltas. Throws LlmError on failure. */
  streamText(request: LlmTextRequest, signal?: AbortSignal): AsyncIterable<string>;
}
