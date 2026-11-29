/**
 * Live doubt detection contract (for the on-screen counter only). Owned by the orchestrator.
 * Implementation: src/core/doubt.ts (pure, TDD). The analysis pass over the full transcript
 * overrides this in the report.
 *
 * Rule: a doubt is parked where a trigger token appears (case-insensitive, word-bounded)
 * AND it is not inside a negation phrase AND at least 2 words of question content follow the
 * trigger, either later in the same segment or at the start of the next segment.
 * Each trigger occurrence parks at most one doubt. "doubt clear ho gaya" is not a parked doubt.
 */
import type { Segment } from "./segment";

/**
 * The English word, as the speech provider may spell it inside a sentence in each supported language
 * (src/shared/language.ts INDIAN_LANGS): Devanagari for Hindi and Marathi, then Bengali, Gujarati, Tamil, Telugu and
 * Kannada script. Tamil, Telugu and Kannada speakers often add a vowel ("doubt-u"), so that form is listed too.
 */
export const DOUBT_TRIGGERS = [
  "doubt",
  "doubts",
  "dout",
  "daut",
  "डाउट",
  "डाउट्स",
  "डौट",
  "ডাউট",
  "ডাউটস",
  "ડાઉટ",
  "ડાઉટ્સ",
  "டவுட்",
  "டவுட்டு",
  "டவுட்ஸ்",
  "டௌட்",
  // Deepgram's spelling of a spoken "doubt" in a Tamil sentence, 2026-11-29.
  "டவுத்",
  "డౌట్",
  "డౌటు",
  "డౌట్స్",
  "ಡೌಟ್",
  "ಡೌಟು",
  "ಡೌಟ್ಸ್",
] as const;

/**
 * Phrases that contain a trigger but park nothing. Matched case-insensitively after
 * collapsing whitespace and stripping punctuation. Both the Roman and the native-script forms
 * the speech provider may emit, for each supported language.
 */
export const DOUBT_NEGATIONS = [
  "no doubt",
  "no doubts",
  "without a doubt",
  "without any doubt",
  "beyond doubt",
  "have no doubt",
  "don't have any doubt",
  "dont have any doubt",
  "do not have any doubt",
  "don't have any doubts",
  "koi doubt nahi",
  "koi doubt nahin",
  "koi doubt nhi",
  "doubt nahi",
  "doubt nahin",
  "doubt nhi",
  "doubt clear",
  "doubt clear ho gaya",
  "doubt ho gaya clear",
  "कोई डाउट नहीं",
  "डाउट नहीं",
  "डाउट क्लियर",
  // Marathi ("doubt nahi" as in Hindi)
  "kahi doubt nahi",
  "डाउट नाही",
  "काही डाउट नाही",
  // Bengali
  "doubt nei",
  "kono doubt nei",
  "ডাউট নেই",
  "কোনো ডাউট নেই",
  "ডাউট ক্লিয়ার",
  // Gujarati
  "doubt nathi",
  "koi doubt nathi",
  "ડાઉટ નથી",
  "કોઈ ડાઉટ નથી",
  "ડાઉટ ક્લિયર",
  // Tamil
  "doubt illa",
  "doubt illai",
  "doubt u illa",
  "டவுட் இல்ல",
  "டவுட் இல்லை",
  "டவுட்டு இல்ல",
  "டவுட் க்ளியர்",
  // "without a doubt"
  "doubt illama",
  "doubt illaama",
  "டவுட் இல்லாம",
  "டவுட் இல்லாமல்",
  // Telugu
  "doubt ledu",
  "doubt emi ledu",
  "డౌట్ లేదు",
  "డౌట్ ఏమీ లేదు",
  "డౌటు లేదు",
  "డౌట్ క్లియర్",
  "doubt lekunda",
  "డౌట్ లేకుండా",
  // Kannada ("doubt illa" as in Tamil)
  "ಡೌಟ್ ಇಲ್ಲ",
  "ಡೌಟು ಇಲ್ಲ",
  "ಡೌಟ್ ಕ್ಲಿಯರ್",
  "ಡೌಟ್ ಇಲ್ಲದೆ",
] as const;

export interface ParkedDoubt {
  /** Segment where the trigger was spoken. */
  segmentId: string;
  /** The trigger plus the question content that follows it, verbatim. */
  quote: string;
}

/** Pure. Same segments in, same doubts out. */
export type DetectParkedDoubts = (segments: readonly Segment[]) => ParkedDoubt[];
