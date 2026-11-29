export interface Env {
  DEEPGRAM_API_KEY?: string;
  GEMINI_API_KEY?: string;
  /** Optional. Overrides ANALYSIS_MODEL. */
  GEMINI_MODEL?: string;
  /** Per-IP limit on the Gemini routes (wrangler.jsonc "ratelimits"). Absent in unit tests. */
  LLM_RATE_LIMIT?: RateLimit;
  /** Per-IP limit on Deepgram token minting. */
  SPEECH_RATE_LIMIT?: RateLimit;
  /** "1" forces mock mode for every provider. */
  FORCE_MOCK?: string;
}
