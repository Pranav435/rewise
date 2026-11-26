export interface Env {
  DEEPGRAM_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  CLAUDE_BRIDGE_URL?: string;
  /** "1" forces mock mode for every provider. */
  FORCE_MOCK?: string;
}
