/**
 * Language profile: which languages a student speaks in a session, and in what proportion. It is measured from the
 * transcript (src/core/language.ts) and tells every student-facing prompt which language mix to write in.
 */
import { z } from "zod";

export const LanguageShareSchema = z.object({
  /** ISO 639-1 code, e.g. "en", "hi". */
  lang: z.string().regex(/^[a-z]{2,3}$/),
  /** Fraction of the classified words, 0 to 1. */
  share: z.number().min(0).max(1),
});
export type LanguageShare = z.infer<typeof LanguageShareSchema>;

export const LanguageProfileSchema = z.object({
  /** Words that could be assigned a language (numbers, symbols and words both languages share are left out). */
  words: z.number().int().min(0),
  /** Largest share first. Languages under MIN_LANGUAGE_SHARE are dropped and the rest renormalised. */
  mix: z.array(LanguageShareSchema).max(12),
});
export type LanguageProfile = z.infer<typeof LanguageProfileSchema>;

/** A language below this share is treated as noise (a borrowed word, a recognition slip). */
export const MIN_LANGUAGE_SHARE = 0.06;

/** Fewer classified words than this and the profile is too thin to trust. */
export const MIN_PROFILE_WORDS = 8;

export const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  en: "English",
  hi: "Hindi",
  bn: "Bengali",
  gu: "Gujarati",
  kn: "Kannada",
  ml: "Malayalam",
  mr: "Marathi",
  pa: "Punjabi",
  ta: "Tamil",
  te: "Telugu",
  ur: "Urdu",
  es: "Spanish",
  fr: "French",
  de: "German",
  pt: "Portuguese",
  it: "Italian",
  nl: "Dutch",
  ru: "Russian",
  ja: "Japanese",
  zh: "Chinese",
  ko: "Korean",
  ar: "Arabic",
};

export const languageName = (lang: string): string => LANGUAGE_NAMES[lang] ?? lang;

/**
 * The Indian languages Rewise listens for, each on its own or mixed with English inside one sentence. Deepgram's
 * nova-3 "multi" model recognises all of them with per-word language tags (its 55-language model, 2026-10-23).
 * Malayalam, Punjabi, Urdu and Odia have only single-language models there, which cannot follow a switch into
 * English mid-sentence, so they are not offered.
 */
export const INDIAN_LANGS = ["hi", "bn", "mr", "gu", "ta", "te", "kn"] as const;
export type IndianLang = (typeof INDIAN_LANGS)[number];
export const isIndianLang = (lang: string): lang is IndianLang => (INDIAN_LANGS as readonly string[]).includes(lang);

/**
 * Languages close enough that a recogniser listening for both mistakes one for the other: Hindi heard as Gujarati,
 * Marathi or Bengali; Tamil as Telugu or Kannada (decision 33).
 */
const LOOKALIKE_FAMILIES: ReadonlyArray<readonly string[]> = [
  ["hi", "mr", "gu", "bn", "pa", "ur"],
  ["ta", "te", "kn", "ml"],
];
/** True when a recogniser listening for both `a` and `b` may write one as the other. */
export const lookalike = (a: string, b: string): boolean => a !== b && LOOKALIKE_FAMILIES.some((f) => f.includes(a) && f.includes(b));

/** Every language a session is recognised in: the speech provider's language hints (src/shared/speech.ts). */
export const SPOKEN_LANGS = ["en", ...INDIAN_LANGS] as const;

/**
 * Languages the recap voice reads; others are read in English. All but ru and ja have a neural voice on the phone
 * (src/client/audio/piper/voices.ts); those two, and any phone that cannot run one, use the phone's own voice.
 */
export const RECAP_VOICE_LANGS = ["en", "hi", "bn", "gu", "kn", "ml", "mr", "ta", "te", "ur", "es", "fr", "de", "pt", "it", "nl", "ru", "ja"] as const;
export type RecapVoiceLang = (typeof RECAP_VOICE_LANGS)[number];
export const isRecapVoiceLang = (lang: string): lang is RecapVoiceLang => (RECAP_VOICE_LANGS as readonly string[]).includes(lang);

/**
 * Voice languages written in a non-Latin script. Their neural voices skip or garble Latin-script words, so the speech
 * script writes everything, English terms included, in this script (measured 2026-11-29 on the Hindi voices:
 * English terms left in Latin script were understood 54-69% of the time, in Devanagari 96-100%).
 */
export const VOICE_SCRIPTS: Partial<Record<RecapVoiceLang, string>> = {
  hi: "Devanagari",
  mr: "Devanagari",
  bn: "Bengali",
  gu: "Gujarati",
  kn: "Kannada",
  ml: "Malayalam",
  ta: "Tamil",
  te: "Telugu",
  ur: "Urdu (Perso-Arabic)",
};

/**
 * The largest supported Indian language in a mix (INDIAN_LANGS: each has a voice that reads its own script), or null
 * when none reaches MIN_LANGUAGE_SHARE. Even a little of one decides the voice: an English voice cannot read Tamil
 * script or Romanised Hindi, but the Tamil voice reads English terms well once they are re-spelled in Tamil script.
 * Other own-script voice languages (Urdu, Malayalam) are not recognised in a session, so a sliver of their script is
 * noise; they get their voice only as the main language (likelyRecapLang, recapVoice).
 */
export function ownScriptVoiceLang(profile: LanguageProfile | undefined): IndianLang | null {
  for (const m of profile?.mix ?? []) {
    if (m.share >= MIN_LANGUAGE_SHARE && isIndianLang(m.lang)) return m.lang;
  }
  return null;
}

/**
 * The voice language the recap will most likely need, from the session's language mix alone (the server decides from
 * the recap text, src/server/analysis/pipeline.ts recapVoice). The phone starts downloading that voice early. Null
 * when there is too little speech to tell: a wrong guess costs a whole voice download (60-80 MB).
 */
export function likelyRecapLang(profile: LanguageProfile | undefined): RecapVoiceLang | null {
  if (!profile || profile.words < MIN_PROFILE_WORDS) return null;
  const mix = profile.mix;
  const own = ownScriptVoiceLang(profile);
  if (own) return own;
  const top = mix[0];
  if (top && top.lang !== "en" && top.share >= 0.5 && isRecapVoiceLang(top.lang)) return top.lang;
  return "en";
}
