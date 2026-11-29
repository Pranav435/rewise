import type { LlmClient } from "@shared/llm";
import { createFakeLlm } from "./fake";
import { createGeminiLlm } from "./gemini";

export type AnalysisMode = "live" | "mock";

export interface LlmEnv {
  FORCE_MOCK?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

export interface ResolveOptions {
  fetch?: typeof fetch;
}

/** FORCE_MOCK=1 -> mock; GEMINI_API_KEY -> live (Gemini); else mock. */
export function resolveLlm(env: LlmEnv, options: ResolveOptions = {}): { llm: LlmClient; mode: AnalysisMode } {
  if (env.FORCE_MOCK === "1") return { llm: createFakeLlm(), mode: "mock" };
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (apiKey) {
    const model = env.GEMINI_MODEL?.trim();
    return {
      llm: createGeminiLlm({ apiKey, ...(model ? { model } : {}), ...(options.fetch ? { fetch: options.fetch } : {}) }),
      mode: "live",
    };
  }
  return { llm: createFakeLlm(), mode: "mock" };
}
