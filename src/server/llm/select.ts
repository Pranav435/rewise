import { LlmError, type LlmClient } from "@shared/llm";
import { createFakeLlm } from "./fake";
import { bindingTransport, createWorkersAiLlm, type AiBinding } from "./workers-ai";

export type AnalysisMode = "live" | "mock";

export interface LlmEnv {
  FORCE_MOCK?: string;
  /** Local dev without a Cloudflare login (scripts/sync-dev-vars.ts): Workers AI is out of reach. */
  AI_OFFLINE?: string;
  AI?: AiBinding;
  AI_MODEL?: string;
}

/** PDF -> Markdown text with Workers AI's converter (free for PDFs), for the text-only analysis model. */
export async function pdfToMarkdown(ai: AiBinding, base64: string): Promise<string> {
  const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
  const out = await ai.toMarkdown({ name: "material.pdf", blob: new Blob([bytes], { type: "application/pdf" }) });
  if (out.format === "error" || !out.data?.trim()) throw new LlmError("could not read text from the PDF", false);
  return out.data;
}

/** FORCE_MOCK=1 or AI_OFFLINE=1 -> mock; an AI binding -> live (Workers AI); else mock. */
export function resolveLlm(env: LlmEnv): { llm: LlmClient; mode: AnalysisMode } {
  const ai = env.AI;
  if (env.FORCE_MOCK === "1" || env.AI_OFFLINE === "1" || !ai) return { llm: createFakeLlm(), mode: "mock" };
  const model = env.AI_MODEL?.trim();
  return {
    llm: createWorkersAiLlm({
      transport: bindingTransport(ai),
      ...(model ? { model } : {}),
      pdfToText: (base64) => pdfToMarkdown(ai, base64),
    }),
    mode: "live",
  };
}
