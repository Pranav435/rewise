/**
 * Anthropic adapter (live mode). Official SDK, model from ANALYSIS_MODEL only.
 * Followed: claude-api skill, typescript/claude-api/README.md (thinking, streaming, errors) and
 * shared/tool-use-concepts.md (structured outputs), shared/model-migration.md (Opus 5.5, fallbacks).
 *  - adaptive thinking, effort set explicitly (Opus 5.5 defaults to medium)
 *  - structured calls: output_config.format json_schema, streamed, read with finalMessage()
 *  - server-side fallbacks ("default") via beta server-side-fallback-2026-07-01
 */
import Anthropic from "@anthropic-ai/sdk";
import { ANALYSIS_MODEL } from "@shared/config";
import {
  LlmError,
  type LlmClient,
  type LlmContent,
  type LlmStructuredRequest,
  type LlmTextRequest,
} from "@shared/llm";
import { sanitiseJsonSchema } from "./json-schema";

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type BetaContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;

export interface AnthropicLlmOptions {
  apiKey: string;
  /** Injected in tests. */
  fetch?: typeof fetch;
  maxRetries?: number;
}

export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

function toBlocks(content: readonly LlmContent[]): BetaContentBlockParam[] {
  return content.map((c): BetaContentBlockParam => {
    switch (c.type) {
      case "text":
        return { type: "text", text: c.text };
      case "image":
        return { type: "image", source: { type: "base64", media_type: c.mediaType, data: c.base64 } };
      case "pdf":
        return { type: "document", source: { type: "base64", media_type: "application/pdf", data: c.base64 } };
    }
  });
}

export function mapAnthropicError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  if (error instanceof Anthropic.APIUserAbortError) return new LlmError("request aborted", false, error);
  if (error instanceof Anthropic.APIConnectionError) return new LlmError("connection to Anthropic failed", true, error);
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? 0;
    const retryable = status === 408 || status === 409 || status === 429 || status >= 500;
    return new LlmError(`Anthropic API error ${status}`, retryable, error);
  }
  return new LlmError("unexpected LLM failure", false, error);
}

/** After a mid-stream fallback only the text following the last fallback marker is the answer. */
function textOf(message: BetaMessage): string {
  const lastFallback = message.content.map((b) => b.type).lastIndexOf("fallback");
  return message.content
    .slice(lastFallback + 1)
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("");
}

function checkStop(message: BetaMessage, truncationIsError: boolean): void {
  if (message.stop_reason === "refusal") throw new LlmError("model declined the request", false);
  if (truncationIsError && message.stop_reason === "max_tokens") throw new LlmError("model output hit max_tokens", false);
}

export function createAnthropicLlm(options: AnthropicLlmOptions): LlmClient {
  const client = new Anthropic({
    apiKey: options.apiKey,
    // The pipeline does the one retry; the SDK must not stack a second.
    maxRetries: options.maxRetries ?? 0,
    timeout: 240_000,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  type Params = Parameters<typeof client.beta.messages.stream>[0];
  const base = (request: LlmTextRequest): Params => ({
    model: ANALYSIS_MODEL,
    max_tokens: request.maxTokens,
    thinking: { type: "adaptive" },
    betas: [FALLBACK_BETA],
    fallbacks: "default",
    system: request.system,
    messages: [{ role: "user", content: toBlocks(request.content) }],
  });

  return {
    kind: "anthropic",

    async structured<T>(request: LlmStructuredRequest<T>, signal?: AbortSignal): Promise<T> {
      try {
        const stream = client.beta.messages.stream(
          {
            ...base(request),
            output_config: {
              effort: request.effort,
              format: { type: "json_schema", schema: sanitiseJsonSchema(request.jsonSchema) as Record<string, unknown> },
            },
          },
          signal ? { signal } : undefined,
        );
        const message = await stream.finalMessage();
        checkStop(message, true);
        let json: unknown;
        try {
          json = JSON.parse(textOf(message));
        } catch (cause) {
          throw new LlmError("model returned invalid JSON", true, cause);
        }
        const parsed = request.schema.safeParse(json);
        if (!parsed.success) throw new LlmError("model output failed schema validation", true, parsed.error);
        return parsed.data;
      } catch (error) {
        throw mapAnthropicError(error);
      }
    },

    async *streamText(request: LlmTextRequest, signal?: AbortSignal): AsyncIterable<string> {
      try {
        const stream = client.beta.messages.stream(
          { ...base(request), output_config: { effort: request.effort } },
          signal ? { signal } : undefined,
        );
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") yield event.delta.text;
        }
        checkStop(await stream.finalMessage(), false);
      } catch (error) {
        throw mapAnthropicError(error);
      }
    },
  };
}
