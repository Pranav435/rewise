/**
 * Talk it through as one live voice conversation (owner, 2026-12-13): Gemini Live listens, thinks and speaks in one
 * stream, in one voice with an Indian accent, and handles the student cutting in itself. It replaces, where a key is
 * set, the classic chain of recogniser, tutor turns and the phone's voices, which switched accents between sentences,
 * stumbled on mixed text and took seconds to answer.
 *
 * The phone never sees the key or the prompt: the server builds the setup (model, voice, the tutor's instructions
 * from the report, memory, syllabus and language) and mints a short-lived token locked to it
 * (https://ai.google.dev/gemini-api/docs/ephemeral-tokens). The phone connects with the token and streams the
 * microphone; whatever setup it sends is ignored.
 *
 * Platform neutral: fetch is injected. Logging: counts and timings only, never what anyone said.
 */
import type { LiveTalkResponse } from "@shared/api";
import type { LanguageProfile } from "@shared/language";

export const LIVE_MODEL = "gemini-4-live";
/**
 * The voice: one of Gemini's library voices from India that speak Hinglish (GET /v1beta/voices?region_code=IN), so
 * the accent stays Indian in English, Hindi and the mix. Chosen 2026-12-13 from five, each recorded answering the same
 * question in English and in Hinglish (scripts/smoke-live-talk.ts) and judged blind by another model for accent and
 * how human it sounds: en-in-podcaster-11 (female, "clear, medium-pitch, friendly") was Indian English and Urban
 * Indian Hinglish, 7/10 in both, no problems heard, "a friendly Indian science tutor". The featured Sulafat with en-IN
 * conditioning scored 6 and 7; en-in-tutor-2 6; en-in-tutor-7 5 and 6. GEMINI_LIVE_VOICE overrides it.
 */
export const LIVE_VOICE = "en-in-podcaster-11";

const API = "https://generativelanguage.googleapis.com";
const TOKEN_URL = `${API}/v1beta/auth_tokens`;
const SOCKET_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
/** A token must open its session within this; the phone connects at once. */
const NEW_SESSION_MS = 2 * 60_000;
/**
 * Messages are accepted for this long. A connection lasts about 10 minutes anyway (Google sends goAway first): the
 * phone then asks for a fresh token with the conversation so far, so a token never needs to outlive one connection.
 */
const TOKEN_TTL_MS = 30 * 60_000;

/** Indian languages whose own Indian locale conditions the voice; any other mix is conditioned on Indian English. */
const INDIAN_LOCALES: Readonly<Record<string, string>> = {
  hi: "hi-IN",
  bn: "bn-IN",
  gu: "gu-IN",
  kn: "kn-IN",
  ml: "ml-IN",
  mr: "mr-IN",
  ta: "ta-IN",
  te: "te-IN",
};

/**
 * The accent the voice is conditioned on: the session's Indian language when it is most of what they speak, else
 * Indian English. Conditioning only: the model still speaks whatever mix the instructions ask for, but without it
 * every voice defaults to American English, which overrides accent instructions in the prompt.
 */
export function liveLanguageCode(language: LanguageProfile): string {
  const top = language.mix[0];
  if (top && top.share >= 0.5 && INDIAN_LOCALES[top.lang]) return INDIAN_LOCALES[top.lang]!;
  return "en-IN";
}

export interface LiveSetupInput {
  model: string;
  voice: string;
  languageCode: string;
  instruction: string;
}

/** The Live API setup the token locks (BidiGenerateContentSetup). */
export function liveSetup({ model, voice, languageCode, instruction }: LiveSetupInput) {
  return {
    model: `models/${model}`,
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        // A library voice ("en-in-tutor-7") goes by its id; a featured one ("Sulafat") by its name.
        voiceConfig: voice.includes("-") ? { voice } : { prebuiltVoiceConfig: { voiceName: voice } },
        languageCode,
      },
    },
    systemInstruction: { parts: [{ text: instruction }] },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    realtimeInputConfig: {
      automaticActivityDetection: {
        // Low: a "hmm" or Rewise's own voice coming back through the speaker does not cut it off.
        startOfSpeechSensitivity: "START_SENSITIVITY_LOW",
        // Low, with most of a second of silence: a student thinking mid-sentence ("and... matlab...") is not cut off.
        endOfSpeechSensitivity: "END_SENSITIVITY_LOW",
        prefixPaddingMs: 200,
        silenceDurationMs: 800,
      },
    },
    // Past 15 minutes of audio a session needs this, or it ends.
    contextWindowCompression: { slidingWindow: {} },
  };
}

export class LiveTokenError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Mints a one-use token locked to `setup`. Throws LiveTokenError when Google refuses or cannot be reached. */
export async function mintLiveToken(
  fetcher: typeof fetch,
  key: string,
  setup: ReturnType<typeof liveSetup>,
  now: number,
): Promise<LiveTalkResponse> {
  const expiresAt = now + NEW_SESSION_MS;
  const response = await fetcher(TOKEN_URL, {
    method: "POST",
    headers: { "x-goog-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(now + TOKEN_TTL_MS).toISOString(),
      newSessionExpireTime: new Date(expiresAt).toISOString(),
      bidiGenerateContentSetup: setup,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new LiveTokenError(`token ${response.status}`, response.status);
  const body = (await response.json()) as { name?: unknown };
  if (typeof body.name !== "string" || !body.name) throw new LiveTokenError("token without a name", 502);
  return { url: `${SOCKET_URL}?access_token=${encodeURIComponent(body.name)}`, model: setup.model, expiresAt };
}
