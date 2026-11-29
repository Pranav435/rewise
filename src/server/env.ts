export interface Env {
  DEEPGRAM_API_KEY?: string;
  /** Workers AI (wrangler.jsonc "ai"). Absent in unit tests, which then run in mock mode. */
  AI?: Ai;
  /** Optional. Overrides ANALYSIS_MODEL, e.g. @cf/google/gemma-4-26b-a4b-it. */
  AI_MODEL?: string;
  /** Per-IP limit on the analysis routes (wrangler.jsonc "ratelimits"). Absent in unit tests. */
  LLM_RATE_LIMIT?: RateLimit;
  /** Per-IP limit on Deepgram token minting. */
  SPEECH_RATE_LIMIT?: RateLimit;
  /** Azure AI Speech key for the recap voice (free F0 tier). Blank: the phone's own voice reads the recap. */
  AZURE_SPEECH_KEY?: string;
  /** Region of that Speech resource, e.g. "centralindia". */
  AZURE_SPEECH_REGION?: string;
  /** "1" forces mock mode for every provider. */
  FORCE_MOCK?: string;
}
