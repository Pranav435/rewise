/**
 * Gemini adapter (live mode). Plain fetch to the Gemini API (v1beta), no SDK, so the Worker bundle stays small.
 * Docs read 2026-11-29 (aistudio.google.com/docs: structured-output, thinking, document-processing,
 * api-reference/generate-content):
 *  - every call streams: POST models/{model}:streamGenerateContent?alt=sse, one GenerateContentResponse per SSE event
 *  - structured calls add generationConfig.responseMimeType "application/json" + responseJsonSchema; zod still validates
 *  - effort -> generationConfig.thinkingConfig.thinkingLevel (LOW | MEDIUM | HIGH); maxOutputTokens includes thinking
 *  - no temperature / topP / topK: ignored by current models and documented to become 400s
 *  - parts flagged `thought: true` are never part of the answer
 */
import { ANALYSIS_MODEL } from "@shared/config";
import { LlmError, type LlmClient, type LlmContent, type LlmEffort, type LlmStructuredRequest, type LlmTextRequest } from "@shared/llm";

export interface GeminiLlmOptions {
  apiKey: string;
  /** Defaults to ANALYSIS_MODEL. */
  model?: string;
  /** Injected in tests. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
export const GEMINI_TIMEOUT_MS = 240_000;

const THINKING_LEVEL: Record<LlmEffort, string> = { low: "LOW", medium: "MEDIUM", high: "HIGH" };

/** Finish reasons that mean the model will not answer this input: retrying the same request does not help. */
const DECLINED = new Set([
  "SAFETY",
  "RECITATION",
  "LANGUAGE",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
  "IMAGE_PROHIBITED_CONTENT",
]);
const FINISHED_OK = new Set(["STOP", "FINISH_REASON_UNSPECIFIED"]);

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

interface GeminiChunk {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: unknown; thought?: unknown }> };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
}

function toParts(content: readonly LlmContent[]): Part[] {
  return content.map((c): Part => {
    switch (c.type) {
      case "text":
        return { text: c.text };
      case "image":
        return { inlineData: { mimeType: c.mediaType, data: c.base64 } };
      case "pdf":
        return { inlineData: { mimeType: "application/pdf", data: c.base64 } };
    }
  });
}

/** Retryable: timeouts, conflicts, rate limits and server errors. Never 400 / 401 / 403 / 404. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

async function httpError(response: Response): Promise<LlmError> {
  let code = "";
  try {
    const body = (await response.json()) as { error?: { status?: unknown } };
    if (typeof body.error?.status === "string") code = ` ${body.error.status}`;
  } catch {
    // body is not JSON; the status code is enough
  }
  return new LlmError(`Gemini API error ${response.status}${code}`, isRetryableStatus(response.status));
}

/** Parses an SSE body into its `data` payloads (multi-line data joined with \n, per the SSE spec). */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = done ? "" : (lines.pop() ?? "");
      for (const line of lines) {
        if (line === "") {
          if (data.length > 0) yield data.join("\n");
          data = [];
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        }
      }
      if (done) break;
    }
    if (data.length > 0) yield data.join("\n");
  } finally {
    // Stops the download when the consumer leaves early; harmless after the end.
    await reader.cancel().catch(() => undefined);
  }
}

export function createGeminiLlm(options: GeminiLlmOptions): LlmClient {
  const model = options.model?.trim() || ANALYSIS_MODEL;
  const timeoutMs = options.timeoutMs ?? GEMINI_TIMEOUT_MS;
  const fetchImpl: typeof fetch = (input, init) => (options.fetch ?? globalThis.fetch)(input, init);
  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;

  /**
   * Yields answer text deltas. Throws LlmError: declined (not retryable), cut off at maxOutputTokens when
   * `truncationIsError` (not retryable), any other abnormal finish, HTTP, network or timeout failure.
   */
  async function* generate(request: LlmTextRequest, jsonSchema: Record<string, unknown> | null, truncationIsError: boolean, signal?: AbortSignal): AsyncGenerator<string> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: request.maxTokens,
      thinkingConfig: { thinkingLevel: THINKING_LEVEL[request.effort] },
      ...(jsonSchema ? { responseMimeType: "application/json", responseJsonSchema: jsonSchema } : {}),
    };
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": options.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: request.system }] },
          contents: [{ role: "user", parts: toParts(request.content) }],
          generationConfig,
        }),
        signal: combined,
      });
      if (!response.ok) throw await httpError(response);
      if (!response.body) throw new LlmError("Gemini returned an empty body", true);

      let finishReason: string | undefined;
      for await (const payload of sseData(response.body)) {
        let chunk: GeminiChunk;
        try {
          chunk = JSON.parse(payload) as GeminiChunk;
        } catch (cause) {
          throw new LlmError("Gemini sent an unreadable stream event", true, cause);
        }
        const blocked = chunk.promptFeedback?.blockReason;
        if (blocked) throw new LlmError(`Gemini blocked the prompt (${blocked})`, false);
        const candidate = chunk.candidates?.[0];
        if (!candidate) continue;
        for (const part of candidate.content?.parts ?? []) {
          if (part.thought === true || typeof part.text !== "string" || part.text === "") continue;
          yield part.text;
        }
        if (candidate.finishReason) finishReason = candidate.finishReason;
      }

      if (finishReason === undefined) throw new LlmError("Gemini stream ended without a finish reason", true);
      if (DECLINED.has(finishReason)) throw new LlmError(`model declined the request (${finishReason})`, false);
      if (finishReason === "MAX_TOKENS") {
        if (truncationIsError) throw new LlmError("model output hit maxOutputTokens", false);
      } else if (!FINISHED_OK.has(finishReason)) {
        throw new LlmError(`Gemini finished abnormally (${finishReason})`, true);
      }
    } catch (error) {
      if (error instanceof LlmError) throw error;
      if (signal?.aborted) throw new LlmError("request aborted", false, error);
      if (timeout.aborted) throw new LlmError("Gemini request timed out", true, error);
      throw new LlmError("connection to Gemini failed", true, error);
    }
  }

  return {
    kind: "gemini",

    async structured<T>(request: LlmStructuredRequest<T>, signal?: AbortSignal): Promise<T> {
      let text = "";
      for await (const delta of generate(request, request.jsonSchema, true, signal)) text += delta;
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch (cause) {
        throw new LlmError("model returned invalid JSON", true, cause);
      }
      const parsed = request.schema.safeParse(json);
      if (!parsed.success) throw new LlmError("model output failed schema validation", true, parsed.error);
      return parsed.data;
    },

    streamText(request: LlmTextRequest, signal?: AbortSignal): AsyncIterable<string> {
      return generate(request, null, false, signal);
    },
  };
}
