import { LOCAL_MODEL } from "@shared/config";
import { LlmError, type LlmClient } from "@shared/llm";
import { createFakeLlm } from "./fake";
import { createFallbackLlm, type Breaker } from "./fallback";
import { bindingTransport, createWorkersAiLlm, openAiTransport, type AiBinding } from "./workers-ai";

export type AnalysisMode = "live" | "mock";

export interface LlmEnv {
  FORCE_MOCK?: string;
  /** Local dev without a Cloudflare login (scripts/sync-dev-vars.ts): Workers AI is out of reach. */
  AI_OFFLINE?: string;
  AI?: AiBinding;
  AI_MODEL?: string;
  /** The Mac Studio's model: OpenAI-compatible base URL ending in /v1 (its rewise-llm gateway, behind a tunnel). */
  LOCAL_LLM_URL?: string;
  /** Bearer secret the gateway checks. Both URL and token, or the local model is off. */
  LOCAL_LLM_TOKEN?: string;
  /** Model name in requests and usage logs; the gateway serves its own model whatever this says. */
  LOCAL_LLM_MODEL?: string;
}

/** A local model call that has not answered by now goes to Workers AI. Measured: the longest topic pass took about 40 s. */
export const LOCAL_LLM_TIMEOUT_MS = 120_000;

/** One per Worker isolate: after the Studio could not be reached, sessions skip it for a minute. */
const localBreaker: Breaker = { openUntil: 0 };

/** PDF -> Markdown text with Workers AI's converter (free for PDFs), for the text-only analysis model. */
export async function pdfToMarkdown(ai: AiBinding, base64: string): Promise<string> {
  return pdfBytesToMarkdown(ai, Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0)));
}

/** The same from the PDF's bytes: an uploaded PDF (up to MAX_PDF_BYTES) is not copied into base64 and back. */
export async function pdfBytesToMarkdown(ai: AiBinding, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const out = await ai.toMarkdown({ name: "material.pdf", blob: new Blob([bytes], { type: "application/pdf" }) });
  if (out.format === "error" || !out.data?.trim()) throw new LlmError("could not read text from the PDF", false);
  return out.data;
}

/**
 * Notes' text sent to the model in one call: about 20 pages of dense notes. Only a PDF sent as a document block (mock
 * builds and tests) is held to it; uploaded notes are read in parts of this size (PDF_PART_CHARS in pipeline.ts).
 */
export const MAX_NOTES_PDF_CHARS = 80_000;

/**
 * Notes' PDF to text once per request: the local model, Workers AI and a retry each ask for the same document. A
 * failed conversion is not kept, so the next attempt tries again.
 */
export function notesPdfToText(convert: (base64: string) => Promise<string>): (base64: string) => Promise<string> {
  let last: { base64: string; text: Promise<string> } | null = null;
  return (base64) => {
    if (last?.base64 === base64) return last.text;
    const text = convert(base64).then((t) => (t.length > MAX_NOTES_PDF_CHARS ? t.slice(0, MAX_NOTES_PDF_CHARS) : t));
    const entry = { base64, text };
    last = entry;
    text.catch(() => {
      if (last === entry) last = null;
    });
    return text;
  };
}

const set = (value: string | undefined): string | undefined => {
  const v = value?.trim();
  return v && !v.startsWith("your_") ? v : undefined;
};

/**
 * FORCE_MOCK=1 -> mock. LOCAL_LLM_URL and LOCAL_LLM_TOKEN -> live on the Mac Studio's model, with Workers AI as the
 * backup when the binding is reachable. Else an AI binding (and no AI_OFFLINE=1) -> live on Workers AI; else mock.
 */
export function resolveLlm(
  env: LlmEnv,
  options: {
    breaker?: Breaker;
    log?: (event: string, data: Record<string, string>) => void;
    /** Mock mode's simulated model latency per call. Default: the fake's own (a report streams in as it would live). */
    fakeDelayMs?: number;
  } = {},
): {
  llm: LlmClient;
  mode: AnalysisMode;
} {
  const fake = () => createFakeLlm(options.fakeDelayMs === undefined ? {} : { delayMs: options.fakeDelayMs });
  if (env.FORCE_MOCK === "1") return { llm: fake(), mode: "mock" };
  const ai = env.AI_OFFLINE === "1" ? undefined : env.AI;
  const pdfToText = ai ? notesPdfToText((base64) => pdfToMarkdown(ai, base64)) : undefined;
  const workersAi = ai
    ? createWorkersAiLlm({
        transport: bindingTransport(ai),
        ...(set(env.AI_MODEL) ? { model: set(env.AI_MODEL) } : {}),
        ...(pdfToText ? { pdfToText } : {}),
      })
    : null;

  const url = set(env.LOCAL_LLM_URL);
  const token = set(env.LOCAL_LLM_TOKEN);
  if (url && token) {
    const model = set(env.LOCAL_LLM_MODEL) ?? LOCAL_MODEL;
    const local = createWorkersAiLlm({
      kind: "local",
      grammar: true,
      transport: openAiTransport({ baseUrl: url, headers: { authorization: `Bearer ${token}` } }),
      model,
      visionModel: model,
      timeoutMs: LOCAL_LLM_TIMEOUT_MS,
      ...(pdfToText ? { pdfToText } : {}),
    });
    if (!workersAi) return { llm: local, mode: "live" };
    const log = options.log ?? ((event, data) => console.log(JSON.stringify({ event, ...data })));
    return {
      llm: createFallbackLlm(local, workersAi, {
        breaker: options.breaker ?? localBreaker,
        onFallback: (purpose, reason) => log("llm.fallback", { purpose, reason }),
      }),
      mode: "live",
    };
  }
  return workersAi ? { llm: workersAi, mode: "live" } : { llm: fake(), mode: "mock" };
}
