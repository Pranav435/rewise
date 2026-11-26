/**
 * HTTP client for the local Claude Code bridge (scripts/bridge.ts).
 * Protocol:
 *   GET  {base}/health      -> { ok: true }
 *   POST {base}/structured  -> 200 { output } | non-2xx { error: string, retryable: boolean }
 *   POST {base}/text        -> 200 text/plain, streamed chunks
 * Bridge calls can take up to 3 minutes, so the timeout is 4 minutes.
 */
import { LlmError, type LlmClient, type LlmStructuredRequest, type LlmTextRequest } from "@shared/llm";

export const BRIDGE_TIMEOUT_MS = 240_000;

export interface BridgeOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const trimBase = (url: string): string => url.replace(/\/+$/, "");

function linkSignals(signal: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("bridge timeout")), timeoutMs);
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

async function failure(response: Response): Promise<LlmError> {
  try {
    const body = (await response.json()) as { error?: unknown; retryable?: unknown };
    const message = typeof body.error === "string" ? body.error : `bridge status ${response.status}`;
    return new LlmError(message, typeof body.retryable === "boolean" ? body.retryable : response.status >= 500);
  } catch {
    return new LlmError(`bridge status ${response.status}`, response.status >= 500);
  }
}

export async function checkBridgeHealth(baseUrl: string, fetchImpl: typeof fetch = fetch, timeoutMs = 1500): Promise<boolean> {
  const link = linkSignals(undefined, timeoutMs);
  try {
    const response = await fetchImpl(`${trimBase(baseUrl)}/health`, { signal: link.signal });
    if (!response.ok) return false;
    const body = (await response.json()) as { ok?: unknown };
    return body.ok === true;
  } catch {
    return false;
  } finally {
    link.done();
  }
}

export function createBridgeLlm(options: BridgeOptions): LlmClient {
  const base = trimBase(options.baseUrl);
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? BRIDGE_TIMEOUT_MS;

  const post = async (path: string, body: unknown, link: { signal: AbortSignal }): Promise<Response> => {
    let response: Response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: link.signal,
      });
    } catch (cause) {
      throw new LlmError("bridge unreachable", !link.signal.aborted, cause);
    }
    if (!response.ok) throw await failure(response);
    return response;
  };

  return {
    kind: "bridge",

    async structured<T>(request: LlmStructuredRequest<T>, signal?: AbortSignal): Promise<T> {
      const link = linkSignals(signal, timeoutMs);
      try {
        const response = await post(
          "/structured",
          {
            purpose: request.purpose,
            system: request.system,
            content: request.content,
            jsonSchema: request.jsonSchema,
            effort: request.effort,
            maxTokens: request.maxTokens,
          },
          link,
        );
        let body: { output?: unknown };
        try {
          body = (await response.json()) as { output?: unknown };
        } catch (cause) {
          throw new LlmError("bridge returned invalid JSON", true, cause);
        }
        const parsed = request.schema.safeParse(body.output);
        if (!parsed.success) throw new LlmError("bridge output failed schema validation", true, parsed.error);
        return parsed.data;
      } finally {
        link.done();
      }
    },

    async *streamText(request: LlmTextRequest, signal?: AbortSignal): AsyncIterable<string> {
      const link = linkSignals(signal, timeoutMs);
      try {
        const response = await post(
          "/text",
          {
            purpose: request.purpose,
            system: request.system,
            content: request.content,
            effort: request.effort,
            maxTokens: request.maxTokens,
          },
          link,
        );
        if (!response.body) throw new LlmError("bridge sent no body", true);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        try {
          for (;;) {
            let chunk: ReadableStreamReadResult<Uint8Array>;
            try {
              chunk = await reader.read();
            } catch (cause) {
              throw new LlmError("bridge stream interrupted", true, cause);
            }
            if (chunk.done) break;
            const text = decoder.decode(chunk.value, { stream: true });
            if (text) yield text;
          }
          const rest = decoder.decode();
          if (rest) yield rest;
        } finally {
          await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      } finally {
        link.done();
      }
    },
  };
}
