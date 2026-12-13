export interface Env {
  DEEPGRAM_API_KEY?: string;
  /** Workers AI (wrangler.jsonc "ai"). Absent in unit tests, which then run in mock mode. */
  AI?: Ai;
  /** Optional. Overrides ANALYSIS_MODEL, e.g. @cf/google/gemma-4-26b-a4b-it. */
  AI_MODEL?: string;
  /**
   * The Mac Studio's model (src/server/llm/select.ts): its gateway's OpenAI-compatible base URL, ending in /v1, and
   * the bearer secret it checks (wrangler secret). Both set: reports use it, with Workers AI as the backup.
   */
  LOCAL_LLM_URL?: string;
  LOCAL_LLM_TOKEN?: string;
  /** Optional. The local model's name in requests and logs (default LOCAL_MODEL). */
  LOCAL_LLM_MODEL?: string;
  /** Per-IP limit on the analysis routes (wrangler.jsonc "ratelimits"). Absent in unit tests. */
  LLM_RATE_LIMIT?: RateLimit;
  /** Per-IP limit on Deepgram token minting. */
  SPEECH_RATE_LIMIT?: RateLimit;
  /** Per-IP limit on sign-up, sign-in and starting a Google sign-in. */
  AUTH_RATE_LIMIT?: RateLimit;
  /** Per-IP limit on checking written practice answers, apart from the analysis routes' limit. */
  PRACTICE_RATE_LIMIT?: RateLimit;
  /** Per-IP limit on Talk it through's tutor turns (POST /api/tutor), apart from the analysis routes' limit. */
  TUTOR_RATE_LIMIT?: RateLimit;
  /**
   * Talk it through as one live voice conversation (Gemini Live, src/server/talk/live.ts). Set: Talk uses it; not set
   * (or FORCE_MOCK): the classic conversation. Free key: https://aistudio.google.com/apikey
   */
  GEMINI_API_KEY?: string;
  /** Optional. The Live model (default gemini-4-live). */
  GEMINI_LIVE_MODEL?: string;
  /** Optional. The Live voice (default in src/server/talk/live.ts). */
  GEMINI_LIVE_VOICE?: string;
  /** "1" forces mock mode for every provider. */
  FORCE_MOCK?: string;
  /** "1": reports in demo mode because this machine has no Cloudflare login (local dev only; scripts/sync-dev-vars.ts). */
  AI_OFFLINE?: string;

  /** Accounts, saved reports and cached syllabi (wrangler.jsonc "d1_databases"). Without it, sign-in is off. */
  DB?: D1Database;
  /** Sign in with Google: OAuth client from Google Cloud Console (wrangler secrets). Both or neither. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}
