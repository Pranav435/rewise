import type { RecapVoiceLang } from "@shared/language";

/**
 * The recap's neural voices: Piper (https://github.com/rhasspy/piper) models run on the phone, downloaded once from
 * Hugging Face and kept in Cache Storage. A fixed revision, so a voice never changes under a student.
 *
 * Chosen 2026-11-29: female voices where there is a choice. Hindi: priyamvada, which Deepgram transcribed best of the
 * three Hindi voices (98% of Hindi words, 100% of English terms written in Devanagari; Apple's Lekha 96% and 92%).
 * Russian and Japanese have no entry (espeak-ng's Russian dictionary alone is 8.5 MB), so the phone's voice reads them.
 */
export const PIPER_VOICES_BASE =
  "https://huggingface.co/rhasspy/piper-voices/resolve/7d1912925c997866f80a3948d2122926c87a6058";

export interface PiperVoice {
  /** e.g. "hi_IN-priyamvada-medium" */
  id: string;
  /** Folder in rhasspy/piper-voices. */
  dir: string;
  /** Model size in bytes (download progress when the server sends no length). */
  bytes: number;
  /** The model's espeak-ng voice (its .onnx.json "espeak.voice"); scripts/vendor-piper-phonemize.ts keeps its dictionary. */
  espeak: string;
  /** Licence of the training data (MODEL_CARD). */
  licence: string;
}

const voice = (id: string, bytes: number, espeak: string, licence: string): PiperVoice => {
  const [locale, name, quality] = id.split("-") as [string, string, string];
  return { id, dir: `${locale.split("_")[0]}/${locale}/${name}/${quality}`, bytes, espeak, licence };
};

export const PIPER_VOICES: Partial<Record<RecapVoiceLang, PiperVoice>> = {
  en: voice("en_GB-cori-medium", 63_221_984, "en-gb-x-rp", "CC BY 4.0"),
  hi: voice("hi_IN-priyamvada-medium", 63_516_050, "hi", "CC BY-NC-SA 4.0"),
  bn: voice("bn_BD-google-medium", 76_782_515, "bn", "CC BY-SA 4.0"),
  gu: voice("gu_IN-google-medium", 76_821_427, "gu", "CC BY-SA 4.0"),
  kn: voice("kn_IN-google-medium", 76_841_907, "kn", "CC BY-SA 4.0"),
  ml: voice("ml_IN-meera-medium", 62_950_044, "ml", "unstated (see MODEL_CARD)"),
  mr: voice("mr_IN-google-medium", 76_768_179, "mr", "CC BY-SA 4.0"),
  ta: voice("ta_IN-google-medium", 76_831_667, "ta", "CC BY-SA 4.0"),
  te: voice("te_IN-padmavathi-medium", 63_516_050, "te", "CC BY 4.0"),
  ur: voice("ur_PK-aegis_female-medium", 63_515_589, "ur", "MIT"),
  es: voice("es_MX-claude-high", 63_122_309, "es-419", "Apache 2.0"),
  fr: voice("fr_FR-siwis-medium", 63_221_984, "fr", "CC BY 4.0"),
  de: voice("de_DE-thorsten-medium", 63_221_984, "de", "CC0"),
  pt: voice("pt_BR-faber-medium", 63_221_984, "pt-br", "CC0"),
  it: voice("it_IT-paola-medium", 63_221_984, "it", "CC0"),
  nl: voice("nl_BE-nathalie-medium", 63_221_984, "nl", "CC0"),
};

export function piperVoiceFor(lang: string): PiperVoice | null {
  return (PIPER_VOICES as Record<string, PiperVoice | undefined>)[lang] ?? null;
}

export const modelUrl = (v: PiperVoice): string => `${PIPER_VOICES_BASE}/${v.dir}/${v.id}.onnx`;
export const configUrl = (v: PiperVoice): string => `${PIPER_VOICES_BASE}/${v.dir}/${v.id}.onnx.json`;
