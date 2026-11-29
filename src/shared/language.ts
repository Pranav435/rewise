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

/** Languages the recap voice reads (src/server/voice/azure.ts has one voice for each); others are read in English. */
export const RECAP_VOICE_LANGS = ["en", "hi", "bn", "gu", "kn", "ml", "mr", "ta", "te", "ur", "es", "fr", "de", "pt", "it", "nl", "ru", "ja"] as const;
export type RecapVoiceLang = (typeof RECAP_VOICE_LANGS)[number];
export const isRecapVoiceLang = (lang: string): lang is RecapVoiceLang => (RECAP_VOICE_LANGS as readonly string[]).includes(lang);
