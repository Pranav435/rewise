export interface Env {
  DEEPGRAM_API_KEY?: string;
  GEMINI_API_KEY?: string;
  /** Optional. Overrides ANALYSIS_MODEL. */
  GEMINI_MODEL?: string;
  /** "1" forces mock mode for every provider. */
  FORCE_MOCK?: string;
}
