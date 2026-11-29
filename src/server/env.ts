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
  /** Per-IP limit on sign-up, sign-in and starting a Google or Microsoft sign-in. */
  AUTH_RATE_LIMIT?: RateLimit;
  /** "1" forces mock mode for every provider. */
  FORCE_MOCK?: string;

  /** Accounts, saved reports and cached syllabi (wrangler.jsonc "d1_databases"). Without it, sign-in is off. */
  DB?: D1Database;
  /** Sign in with Google: OAuth client from Google Cloud Console (wrangler secrets). Both or neither. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Sign in with Microsoft: app registration in Microsoft Entra ID (wrangler secrets). Both or neither. */
  MICROSOFT_CLIENT_ID?: string;
  MICROSOFT_CLIENT_SECRET?: string;
  /** Optional Entra ID tenant; default "common" (personal and work or school accounts). */
  MICROSOFT_TENANT?: string;
}
