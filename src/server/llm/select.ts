import type { LlmClient } from "@shared/llm";
import { createAnthropicLlm } from "./anthropic";
import { checkBridgeHealth, createBridgeLlm } from "./bridge";
import { createFakeLlm } from "./fake";

export type AnalysisMode = "live" | "bridge" | "mock";

export interface LlmEnv {
  FORCE_MOCK?: string;
  ANTHROPIC_API_KEY?: string;
  CLAUDE_BRIDGE_URL?: string;
}

export interface ResolveOptions {
  fetch?: typeof fetch;
  now?: () => number;
}

const HEALTH_TTL_MS = 30_000;
/** Isolate-wide cache of the bridge health probe (not request data). */
const healthCache = new Map<string, { ok: boolean; at: number }>();

export function resetBridgeHealthCache(): void {
  healthCache.clear();
}

async function bridgeReachable(url: string, options: ResolveOptions): Promise<boolean> {
  const now = options.now ?? Date.now;
  const hit = healthCache.get(url);
  if (hit && now() - hit.at < HEALTH_TTL_MS) return hit.ok;
  const ok = await checkBridgeHealth(url, options.fetch ?? fetch, 1500);
  healthCache.set(url, { ok, at: now() });
  return ok;
}

/** FORCE_MOCK=1 -> mock; ANTHROPIC_API_KEY -> live; reachable bridge -> bridge; else mock. */
export async function resolveLlm(
  env: LlmEnv,
  options: ResolveOptions = {},
): Promise<{ llm: LlmClient; mode: AnalysisMode }> {
  if (env.FORCE_MOCK === "1") return { llm: createFakeLlm(), mode: "mock" };
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (apiKey) {
    return { llm: createAnthropicLlm({ apiKey, ...(options.fetch ? { fetch: options.fetch } : {}) }), mode: "live" };
  }
  const bridgeUrl = env.CLAUDE_BRIDGE_URL?.trim();
  if (bridgeUrl && (await bridgeReachable(bridgeUrl, options))) {
    return {
      llm: createBridgeLlm({ baseUrl: bridgeUrl, ...(options.fetch ? { fetch: options.fetch } : {}) }),
      mode: "bridge",
    };
  }
  return { llm: createFakeLlm(), mode: "mock" };
}
