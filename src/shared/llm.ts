/**
 * Server-side LLM seam. Owned by the orchestrator.
 * Adapters (src/server/llm/):
 *   - gemini.ts: Gemini API over fetch, structured outputs, model = GEMINI_MODEL or ANALYSIS_MODEL.
 *   - fake.ts:   fixture responses, used when there is no key (mock mode).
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
}

export interface LlmTextRequest {
  purpose: string;
  system: string;
  content: LlmContent[];
  effort: LlmEffort;
  maxTokens: number;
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

export interface LlmClient {
  readonly kind: "gemini" | "fake";
  /** Resolves with schema-validated output or rejects with LlmError. */
  structured<T>(request: LlmStructuredRequest<T>, signal?: AbortSignal): Promise<T>;
  /** Yields text deltas. Throws LlmError on failure. */
  streamText(request: LlmTextRequest, signal?: AbortSignal): AsyncIterable<string>;
}
