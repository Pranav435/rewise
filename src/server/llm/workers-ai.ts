/**
 * Workers AI adapter (live mode): OpenAI-style chat completions on Cloudflare Workers AI. Free allocation:
 * 10,000 Neurons a day per account; Cloudflare does not train on Workers AI inputs.
 * Two transports, one request body:
 *   - binding: env.AI.run(model, body) inside the Worker. No key; bills the account's Neurons.
 *   - rest:    POST https://api.cloudflare.com/client/v4/accounts/{id}/ai/v1/chat/completions (Node: evals, smoke).
 * Structured calls: non-streaming. The JSON Schema goes in the system prompt and the reply is parsed and validated
 * with zod. Not response_format json_schema on Workers AI: under that grammar gpt-oss-120b sometimes emits whitespace
 * until max_tokens (measured 2026-11-29: 3 of 15 eval outlines, about 2 minutes and 575 Neurons each). The local
 * model does get it (`grammar: true`): MTPLX enforces it token by token (llguidance) after the model's reasoning, and
 * without it Qwen answered a Hinglish doubts call in plain text 2 times in 6 (measured 2026-12-12).
 * Text calls: stream: true, OpenAI SSE chunks (choices[0].delta.content); reasoning deltas are never part of the answer.
 * Images go to the vision model; PDFs become text first through the caller's pdfToText (env.AI.toMarkdown).
 * Sources (read 2026-11-29): worker-configuration.d.ts (Ai.run, ChatCompletionsInput, gpt-oss-120b inputs),
 * developers.cloudflare.com/workers-ai (pricing, json-mode, markdown-conversion, data-usage).
 */
import { ANALYSIS_MODEL, STRUCTURED_SEED, STRUCTURED_TEMPERATURE, VISION_MODEL } from "@shared/config";
import { LlmError, type LlmClient, type LlmContent, type LlmStructuredRequest, type LlmTextRequest } from "@shared/llm";

export const WORKERS_AI_TIMEOUT_MS = 240_000;

/**
 * The provider could not be reached or would not answer: an HTTP error, a broken connection or a timeout, never
 * the model's output. The fallback client (fallback.ts) skips a provider for a while after one.
 */
export class LlmUnavailableError extends LlmError {
  constructor(message: string, retryable: boolean, cause?: unknown) {
    super(message, retryable, cause);
    this.name = "LlmUnavailableError";
  }
}

/** A seed for a structured call's retry: any but STRUCTURED_SEED. */
function retrySeed(): number {
  const seed = 1 + Math.floor(Math.random() * 2 ** 30);
  return seed === STRUCTURED_SEED ? seed + 1 : seed;
}

type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface ChatBody {
  model: string;
  messages: Array<{ role: "system" | "user"; content: string | ContentPart[] }>;
  max_tokens: number;
  reasoning_effort?: "low" | "medium" | "high";
  temperature?: number;
  seed?: number;
  response_format?: { type: "json_schema"; json_schema: { name: string; schema: Record<string, unknown>; strict: true } };
  stream?: true;
}

/** How a chat body reaches Workers AI. Both methods reject with LlmError. */
export interface ChatTransport {
  /** Non-streaming: the parsed chat-completions object. */
  complete(body: ChatBody, signal: AbortSignal): Promise<unknown>;
  /** Streaming: the SSE byte stream. */
  stream(body: ChatBody, signal: AbortSignal): Promise<ReadableStream<Uint8Array>>;
}

/** The slice of the Workers AI binding (env.AI) this app uses. */
export interface AiBinding {
  run(model: string, inputs: unknown, options?: { signal?: AbortSignal }): Promise<unknown>;
  toMarkdown(file: { name: string; blob: Blob }): Promise<{ format: string; data?: string; error?: string }>;
}

export interface Usage {
  model: string;
  neurons?: number;
  promptTokens?: number;
  completionTokens?: number;
}

export interface WorkersAiOptions {
  transport: ChatTransport;
  /** "local" for the Mac Studio's model over openAiTransport: its errors and logs say "local model". Default "workers-ai". */
  kind?: "workers-ai" | "local";
  /** Structured calls also send the schema as response_format json_schema, for a server that enforces it. */
  grammar?: boolean;
  /** Text model. Defaults to ANALYSIS_MODEL. */
  model?: string;
  /** Used when the content has an image. Defaults to VISION_MODEL. */
  visionModel?: string;
  /** PDF base64 -> plain text. Without it, PDF content is refused. */
  pdfToText?: (base64: string, signal: AbortSignal) => Promise<string>;
  timeoutMs?: number;
  /** Called once per finished call with what Workers AI reported (evals measure Neurons per report with it). */
  onUsage?: (usage: Usage) => void;
}

interface ChatChoice {
  message?: { content?: unknown };
  delta?: { content?: unknown };
  finish_reason?: unknown;
}
interface ChatResponse {
  choices?: ChatChoice[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; neurons?: unknown };
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/**
 * Workers AI error codes worth telling apart (developers.cloudflare.com/workers-ai/platform/errors):
 * 4006 = the account's daily free Neurons are used up (retrying today does not help); 3040 = capacity, 3007 = timeout.
 */
export function workersAiError(code: number | undefined, status?: number): LlmError {
  if (code === 4006) return new LlmError("Workers AI daily free allocation used up (4006)", false);
  const label = `Workers AI error${code ? ` ${code}` : ""}${status ? ` (HTTP ${status})` : ""}`;
  if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) return new LlmError(label, false);
  return new LlmError(label, true);
}

/** First 4-digit Workers AI error code in a message ("AiError: 4006: ..."), never the message itself. */
const codeIn = (message: string): number | undefined => {
  const m = /\b([3-9]\d{3})\b/.exec(message);
  return m ? Number(m[1]) : undefined;
};

/** env.AI inside the Worker. */
export function bindingTransport(ai: AiBinding): ChatTransport {
  const call = async (body: ChatBody, signal: AbortSignal): Promise<unknown> => {
    try {
      return await ai.run(body.model, body, { signal });
    } catch (error) {
      if (error instanceof LlmError || signal.aborted) throw error;
      throw workersAiError(codeIn(error instanceof Error ? error.message : String(error)));
    }
  };
  return {
    complete: (body, signal) => call(body, signal),
    async stream(body, signal) {
      const out = await call({ ...body, stream: true }, signal);
      if (!(out instanceof ReadableStream)) throw new LlmError("Workers AI did not return a stream", true);
      return out as ReadableStream<Uint8Array>;
    },
  };
}

/** The REST API, for Node scripts (evals, smoke). */
export function restTransport(options: { accountId: string; apiToken: string; fetch?: typeof fetch }): ChatTransport {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(options.accountId)}/ai/v1/chat/completions`;
  const doFetch: typeof fetch = (input, init) => (options.fetch ?? globalThis.fetch)(input, init);
  const post = async (body: ChatBody, signal: AbortSignal): Promise<Response> => {
    const response = await doFetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${options.apiToken}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (response.ok) return response;
    let code: number | undefined;
    try {
      const err = (await response.json()) as { errors?: Array<{ code?: unknown }> };
      code = num(err.errors?.[0]?.code);
    } catch {
      // not JSON
    }
    throw workersAiError(code, response.status);
  };
  return {
    async complete(body, signal) {
      return (await post(body, signal)).json();
    },
    async stream(body, signal) {
      const response = await post({ ...body, stream: true }, signal);
      if (!response.body) throw new LlmError("Workers AI returned an empty body", true);
      return response.body;
    },
  };
}

/**
 * Any OpenAI-compatible chat-completions server, such as the Mac Studio's local model (LOCAL_LLM_URL, behind a
 * Cloudflare Tunnel) or the same server over an SSH forward for evals. `baseUrl` ends in /v1.
 * HTTP 408, 429 and 5xx are retryable (the tunnel answers 502/530 while the Studio is asleep or offline).
 */
export function openAiTransport(options: { baseUrl: string; headers?: Record<string, string>; fetch?: typeof fetch }): ChatTransport {
  const url = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const doFetch: typeof fetch = (input, init) => (options.fetch ?? globalThis.fetch)(input, init);
  const post = async (body: ChatBody, signal: AbortSignal): Promise<Response> => {
    const response = await doFetch(url, {
      method: "POST",
      headers: { ...options.headers, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (response.ok) return response;
    await response.body?.cancel().catch(() => undefined);
    const { status } = response;
    const message = `local model error (HTTP ${status})`;
    // Down, busy or timed out (the tunnel's 502/530, the gateway's 503) is unavailability; any other 4xx is this request.
    if (status >= 500 || status === 408 || status === 429) throw new LlmUnavailableError(message, true);
    throw new LlmError(message, false);
  };
  return {
    async complete(body, signal) {
      return (await post(body, signal)).json();
    },
    async stream(body, signal) {
      const response = await post({ ...body, stream: true }, signal);
      if (!response.body) throw new LlmUnavailableError("local model returned an empty body", true);
      return response.body;
    },
  };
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

/** The outermost {...} in a reply, so a stray code fence or sentence around the JSON does not fail the call. */
export function jsonObjectIn(text: string): string {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

function checkFinish(finish: unknown, truncationIsError: boolean): void {
  if (finish === "content_filter") throw new LlmError("model declined the request (content_filter)", false);
  if (finish === "length" && truncationIsError) throw new LlmError("model output hit max_tokens", false);
}

export function createWorkersAiLlm(options: WorkersAiOptions): LlmClient {
  const textModel = options.model?.trim() || ANALYSIS_MODEL;
  const visionModel = options.visionModel?.trim() || VISION_MODEL;
  const timeoutMs = options.timeoutMs ?? WORKERS_AI_TIMEOUT_MS;
  const kind = options.kind ?? "workers-ai";
  const name = kind === "local" ? "local model" : "Workers AI";

  async function body(
    request: LlmTextRequest & Pick<LlmStructuredRequest<unknown>, "retry">,
    signal: AbortSignal,
    jsonSchema: Record<string, unknown> | null,
  ): Promise<ChatBody> {
    const parts: ContentPart[] = [];
    let hasImage = false;
    for (const c of request.content as readonly LlmContent[]) {
      if (c.type === "text") parts.push({ type: "text", text: c.text });
      else if (c.type === "image") {
        hasImage = true;
        parts.push({ type: "image_url", image_url: { url: `data:${c.mediaType};base64,${c.base64}` } });
      } else {
        if (!options.pdfToText) throw new LlmError("PDF input needs a PDF-to-text converter", false);
        let text: string;
        try {
          text = await options.pdfToText(c.base64, signal);
        } catch (error) {
          if (error instanceof LlmError) throw error;
          throw new LlmError("could not read the PDF", false, error);
        }
        parts.push({ type: "text", text: `<document_text>\n${text}\n</document_text>` });
      }
    }
    const model = hasImage ? visionModel : textModel;
    const system = jsonSchema
      ? `${request.system}\n\nOutput format: reply with one JSON object and nothing else: no prose before or after it, no code fence. It must match this JSON Schema exactly (every listed property present):\n${JSON.stringify(jsonSchema)}`
      : request.system;
    return {
      model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: hasImage ? parts : parts.map((p) => (p.type === "text" ? p.text : "")).join("\n\n") },
      ],
      max_tokens: request.maxTokens,
      ...(jsonSchema && options.grammar ? { response_format: { type: "json_schema" as const, json_schema: { name: "output", schema: jsonSchema, strict: true as const } } } : {}),
      // gpt-oss reasons at low | medium | high and cannot turn it off; other Workers AI models get their defaults.
      // A local model (any name outside @cf/) gets it too: the Studio's Qwen server defaults to high, which is slow.
      ...(model.includes("gpt-oss") || !model.startsWith("@cf/") ? { reasoning_effort: request.effort } : {}),
      // Structured calls mark and sort: the same input should give the same answer (src/shared/config.ts). A retry
      // gets a fresh seed: the fixed one would give back the same unusable output that made it retry.
      ...(jsonSchema ? { temperature: STRUCTURED_TEMPERATURE, seed: request.retry ? retrySeed() : STRUCTURED_SEED } : {}),
    };
  }

  function report(model: string, usage: ChatResponse["usage"]): void {
    const neurons = num(usage?.neurons);
    const promptTokens = num(usage?.prompt_tokens);
    const completionTokens = num(usage?.completion_tokens);
    options.onUsage?.({
      model,
      ...(neurons !== undefined ? { neurons } : {}),
      ...(promptTokens !== undefined ? { promptTokens } : {}),
      ...(completionTokens !== undefined ? { completionTokens } : {}),
    });
  }

  /** The caller's signal plus the timeout, and the mapping of whatever went wrong under them to an LlmError. */
  function deadline(signal: AbortSignal | undefined) {
    const timeout = AbortSignal.timeout(timeoutMs);
    return {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      fail(error: unknown): LlmError {
        if (signal?.aborted) return new LlmError("request aborted", false, error);
        if (timeout.aborted) return new LlmUnavailableError(`${name} request timed out`, true, error);
        if (error instanceof LlmError) return error;
        return new LlmUnavailableError(`connection to ${name} failed`, true, error);
      },
    };
  }

  return {
    kind,

    async structured<T>(request: LlmStructuredRequest<T>, signal?: AbortSignal): Promise<T> {
      const d = deadline(signal);
      let chat: ChatBody;
      let out: ChatResponse;
      try {
        chat = await body(request, d.signal, request.jsonSchema);
        out = (await options.transport.complete(chat, d.signal)) as ChatResponse;
      } catch (error) {
        throw d.fail(error);
      }
      report(chat.model, out.usage);
      const choice = out.choices?.[0];
      if (!choice) throw new LlmError(`${name} returned no choices`, true);
      checkFinish(choice.finish_reason, true);
      const content = choice.message?.content;
      let json: unknown;
      try {
        json = typeof content === "string" ? JSON.parse(jsonObjectIn(content)) : content;
      } catch (cause) {
        throw new LlmError("model returned invalid JSON", true, cause);
      }
      const parsed = request.schema.safeParse(json);
      if (!parsed.success) throw new LlmError("model output failed schema validation", true, parsed.error);
      return parsed.data;
    },

    async *streamText(request: LlmTextRequest, signal?: AbortSignal): AsyncIterable<string> {
      const d = deadline(signal);
      let chat: ChatBody;
      let stream: ReadableStream<Uint8Array>;
      try {
        chat = await body(request, d.signal, null);
        stream = await options.transport.stream(chat, d.signal);
      } catch (error) {
        throw d.fail(error);
      }
      let finish: unknown;
      let usage: ChatResponse["usage"];
      try {
        for await (const payload of sseData(stream)) {
          if (payload === "[DONE]") break;
          let chunk: ChatResponse & { response?: unknown };
          try {
            chunk = JSON.parse(payload) as ChatResponse & { response?: unknown };
          } catch (cause) {
            throw new LlmError(`${name} sent an unreadable stream event`, true, cause);
          }
          if (chunk.usage) usage = chunk.usage;
          const choice = chunk.choices?.[0];
          // Older Workers AI text models stream { response: "..." } instead of OpenAI chunks.
          const delta = choice ? choice.delta?.content : chunk.response;
          if (typeof delta === "string" && delta !== "") yield delta;
          if (choice?.finish_reason) finish = choice.finish_reason;
        }
      } catch (error) {
        throw d.fail(error);
      }
      report(chat.model, usage);
      checkFinish(finish, false);
    },
  };
}
