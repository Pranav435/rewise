/**
 * Azure AI Speech neural text-to-speech (REST), for the audio recap. Free tier (F0): 0.5 million characters a month,
 * 20 requests a minute; a two-minute recap is about 1,800 characters, so roughly 270 recaps a month.
 * Docs: https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-text-to-speech
 *
 * The hi-IN and en-IN Kavya voices are Microsoft's bilingual Indian voices ("seamless transitions between English and
 * Hindi words"), so a Hinglish script with Hindi in Devanagari and English in Latin script is read in one voice.
 * Logging: status codes, character counts and timings only. Never the text.
 */
import { isRecapVoiceLang, type RecapVoiceLang } from "@shared/language";

export interface AzureVoiceConfig {
  key: string;
  /** Azure region of the Speech resource, e.g. "centralindia". */
  region: string;
}

export interface AzureVoice {
  locale: string;
  name: string;
}

/** One voice per recap language. Latin-script European languages use multilingual voices. */
export const AZURE_VOICES: Readonly<Record<RecapVoiceLang, AzureVoice>> = {
  en: { locale: "en-IN", name: "en-IN-KavyaNeural" },
  hi: { locale: "hi-IN", name: "hi-IN-KavyaNeural" },
  bn: { locale: "bn-IN", name: "bn-IN-TanishaaNeural" },
  gu: { locale: "gu-IN", name: "gu-IN-DhwaniNeural" },
  kn: { locale: "kn-IN", name: "kn-IN-SapnaNeural" },
  ml: { locale: "ml-IN", name: "ml-IN-SobhanaNeural" },
  mr: { locale: "mr-IN", name: "mr-IN-AarohiNeural" },
  ta: { locale: "ta-IN", name: "ta-IN-PallaviNeural" },
  te: { locale: "te-IN", name: "te-IN-ShrutiNeural" },
  ur: { locale: "ur-IN", name: "ur-IN-GulNeural" },
  es: { locale: "es-ES", name: "es-ES-ArabellaMultilingualNeural" },
  fr: { locale: "fr-FR", name: "fr-FR-VivienneMultilingualNeural" },
  de: { locale: "de-DE", name: "de-DE-SeraphinaMultilingualNeural" },
  pt: { locale: "pt-BR", name: "pt-BR-ThalitaMultilingualNeural" },
  it: { locale: "it-IT", name: "it-IT-IsabellaMultilingualNeural" },
  nl: { locale: "nl-NL", name: "nl-NL-FennaNeural" },
  ru: { locale: "ru-RU", name: "ru-RU-SvetlanaNeural" },
  ja: { locale: "ja-JP", name: "ja-JP-NanamiNeural" },
};

export const voiceFor = (lang: string): AzureVoice => (isRecapVoiceLang(lang) ? AZURE_VOICES[lang] : AZURE_VOICES.en);

/** 24 kHz mono MP3 at 48 kbit/s: about 720 KB for two minutes, and every browser plays it. */
export const AZURE_OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const PARAGRAPH_PAUSE = '<break time="450ms"/>';
const TIMEOUT_MS = 30_000;

const escapeXml = (text: string): string =>
  text.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c] ?? c);

export function buildSsml(voice: AzureVoice, paragraphs: readonly (readonly string[])[]): string {
  const body = paragraphs.map((p) => escapeXml(p.join(" "))).join(` ${PARAGRAPH_PAUSE} `);
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${voice.locale}"><voice name="${voice.name}">${body}</voice></speak>`;
}

export class VoiceError extends Error {
  constructor(
    message: string,
    /** Upstream HTTP status, 0 when the request never got an answer. */
    readonly status: number,
  ) {
    super(message);
    this.name = "VoiceError";
  }
}

/** Region names are lowercase letters and digits ("centralindia", "eastus2"); anything else is a config mistake. */
export const isAzureRegion = (region: string): boolean => /^[a-z0-9]{3,30}$/.test(region);

/**
 * Synthesises the paragraphs in one request and resolves with the MP3 bytes. One retry after a short pause on 429:
 * Microsoft says most text-to-speech 429s come from momentary voice capacity, not the quota.
 */
export async function synthesize(
  config: AzureVoiceConfig,
  lang: string,
  paragraphs: readonly (readonly string[])[],
  doFetch: typeof fetch,
  signal?: AbortSignal,
  retryDelayMs = 1000,
): Promise<ArrayBuffer> {
  const ssml = buildSsml(voiceFor(lang), paragraphs);
  const url = `https://${config.region}.tts.speech.microsoft.com/cognitiveservices/v1`;
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await doFetch(url, {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": config.key,
          "Content-Type": "application/ssml+xml",
          "X-Microsoft-OutputFormat": AZURE_OUTPUT_FORMAT,
          "User-Agent": "rewise",
        },
        body: ssml,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new VoiceError("voice request failed", 0);
    }
    if (response.ok) return response.arrayBuffer();
    await response.body?.cancel();
    if (response.status === 429 && attempt === 0 && !signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      continue;
    }
    throw new VoiceError(`voice provider answered ${response.status}`, response.status);
  }
}
