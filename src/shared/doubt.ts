/**
 * Live doubt detection contract (for the on-screen counter only). Owned by the orchestrator.
 * Implementation: src/core/doubt.ts (pure, TDD). The analysis pass over the full transcript
 * overrides this in the report.
 *
 * Rule 1, the trigger word: a doubt is parked where a trigger token appears (case-insensitive, word-bounded)
 * AND it is not inside a negation phrase AND at least 2 words of question content follow the
 * trigger, either later in the same segment or at the start of the next segment. A soft trigger (DOUBT_SOFT_TRIGGERS,
 * "Down." for a lone "Doubt.") counts only at the start of its segment and only before a question.
 * Each trigger occurrence parks at most one doubt. "doubt clear ho gaya" is not a parked doubt.
 *
 * Rule 2, natural language (decision 27): a doubt is also parked where a cue (DOUBT_CUES) says the student does not
 * know or understand something, or announces a question, AND a question sits next to it: at least 3 words holding a
 * question word (DOUBT_QUESTION_WORDS) or ending in "?". For an "announce" cue the question follows it, in the rest of
 * its sentence or the next one. For an "unsure" cue the question follows it in the same sentence ("I don't understand
 * why ..."), or, when the cue ends its sentence, comes before it in that sentence ("X kyun hota hai, pata nahi") or is
 * the question just before ("Why is the sky blue? I don't know."). A sentence that ends a segment may continue into the
 * next segment, as with a trigger. Words a cue sits inside of a trigger's doubt park nothing more.
 *
 * Rule 2 parks nothing (tight on purpose: a missed doubt costs less than a false one) when:
 * - the question is cut off by a guess or a contrast first (DOUBT_CUE_STOPS: "I'm not sure, but I think ...");
 * - an excluded phrase is inside the doubt (DOUBT_CUE_EXCLUSIONS: past confusion, idioms, searching for a word or for
 *   how to say something, checking their own answer);
 * - the confusion is someone else's (DOUBT_CUE_OTHERS just before the cue: "students ko samajh nahi aata");
 * - it was earlier (DOUBT_CUE_EARLIER just before the cue: "pehle samajh nahi aaya ...");
 * - it is resolved later in the same segment (DOUBT_CUE_RESOLVED: "... ab clear ho gaya").
 * The live counter cannot see whether the student answers their own question in a later segment; the analysis pass
 * judges that for the report.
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
  // Deepgram's spelling in a Marathi sentence, 2026-12-13 (C9).
  "डाऊट",
  "डाऊट्स",
  "ডাউট",
  "ডাউটস",
  "ડાઉટ",
  "ડાઉટ્સ",
  "டவுட்",
  "டவுட்டு",
  "டவுட்ஸ்",
  "டௌட்",
  // Deepgram's spellings of a spoken "doubt" in a Tamil sentence, 2026-11-29 and 2026-12-13 (C9).
  "டவுத்",
  "தவுட்",
  "தவுட்டு",
  "డౌట్",
  "డౌటు",
  "డౌట్స్",
  "ಡೌಟ್",
  "ಡೌಟು",
  "ಡೌಟ್ಸ್",
] as const;

/**
 * "Doubt." said on its own is heard as "Down." (C3, 2026-12-13: with endpointing at 100 ms the lone keyword is a
 * whole utterance). Such a word parks a doubt only as the first word of its segment, said alone or cut off by
 * punctuation ("Down." / "Down,"), and only when a question follows it (a question word or "?"), in the rest of the
 * segment or the next one: "down" is an everyday word.
 */
export const DOUBT_SOFT_TRIGGERS = ["down"] as const;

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
  "कोई डाऊट नहीं",
  "डाऊट नहीं",
  "डाऊट क्लियर",
  // Marathi ("doubt nahi" as in Hindi)
  "kahi doubt nahi",
  "डाउट नाही",
  "काही डाउट नाही",
  "डाऊट नाही",
  "काही डाऊट नाही",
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
  "தவுட் இல்ல",
  "தவுட் இல்லை",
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

/**
 * Natural-language doubt cues (rule 2), written as normalised words: lowercase, apostrophes dropped ("don't" is
 * "dont", "I'm" is "im"). "a/b" is either word; a word ending in "?" may be left out. The first word is never optional.
 *
 * - announce: the student announces a question; it follows the cue.
 * - unsure: the student says they do not know or do not understand, or will ask or check later; the question follows
 *   the cue or, when the cue ends its sentence, comes before it.
 *
 * Every phrase is first person or subject-less; third-person forms ("they don't understand") are never cues.
 * Native-script forms are each language's usual spelling, not yet checked against what the speech provider writes.
 */
export const DOUBT_CUES = {
  announce: [
    // English
    "i have a/one quick/small? question",
    "ive got a question",
    "i got a question",
    "my question is",
    "quick question",
    "i want/wanted/need to ask",
    "can/could someone/anyone/you explain",
    // Hindi, Roman and Devanagari
    "mera/meri/mere ek? question/sawaal/sawal/savaal/sawaal/prashn/prashna",
    "ek question/sawaal/sawal/savaal hai",
    "मेरा/मेरी/मेरे एक? सवाल/क्वेश्चन/प्रश्न",
    "एक सवाल/क्वेश्चन/प्रश्न है",
    // Marathi
    "माझा/माझी/माझे एक? प्रश्न/सवाल/क्वेश्चन",
    "एक प्रश्न/सवाल आहे",
    // Bengali
    "আমার একটা/একটি? প্রশ্ন/কোয়েশ্চেন/কোশ্চেন",
    // Gujarati
    "મારો/મારી/મારે એક? પ્રશ્ન/સવાલ",
    // Tamil
    "எனக்கு ஒரு கேள்வி/question",
    "என்/என்னோட கேள்வி",
    "enakku oru kelvi/question",
    // Telugu
    "నాకు ఒక ప్రశ్న/క్వశ్చన్/question",
    "నా ప్రశ్న",
    "naaku/naku oka question/prashna",
    // Kannada
    "ನನಗೆ/ನಂಗೆ ಒಂದು ಪ್ರಶ್ನೆ/ಕ್ವಶ್ಚನ್/question",
    "ನನ್ನ ಪ್ರಶ್ನೆ",
    "nanage/nange ondu question/prashne",
  ],
  unsure: [
    // English
    "i really/still/just/honestly? dont/didnt/cant/couldnt/cannot really/quite/fully? understand/get/follow",
    "i really/still/just/honestly? do/did/can/could not really/quite/fully? understand/get/follow",
    "i really/still/just/honestly? dont really? know",
    "i really/still/just/honestly? do not really? know",
    "i never understood/got",
    "im still? not sure/clear/certain",
    "i am still? not sure/clear/certain",
    "im still? confused",
    "i am still? confused",
    "i always/still? get confused",
    "i wonder",
    "im wondering",
    "i am wondering",
    "no idea",
    "not clear to me",
    "i need/have/should to? check/google",
    "i need/have/should to find out",
    "i need/have/should to look up",
    "ill/i ask",
    // Hindi, Roman
    "samajh/samaj/samjh/samjha/samjhi/samjhe mein/me/main/mai? nahi/nahin/nhi/nai",
    "nahi/nahin/nhi/nai samjha/samjhi/samjhe/samajh/samaj",
    "pata/patta/pta nahi/nahin/nhi/nai",
    "nahi/nahin/nhi/nai pata/patta/pta",
    "khabar/khabr nahi/nahin/nhi",
    "koi idea nahi/nahin/nhi",
    "idea nahi/nahin/nhi",
    "clear nahi/nahin/nhi/nai",
    "confuse/confused ho/hu/hoon/hun",
    "mujhe confusion",
    "confusion hai/ho",
    "poochna/puchna/pochna/poochhna/puchhna hai/tha/padega/hoga",
    "poochunga/puchunga/poochungi/puchungi/poochhunga/puchhunga/poochenge/puchenge",
    "baad/bad mein/me check",
    "check karunga/karungi",
    // Hindi, Devanagari
    "समझ में/मे? नहीं/नही",
    "नहीं/नही समझा/समझी/समझे/समझ",
    "पता नहीं/नही",
    "नहीं/नही पता",
    "क्लियर नहीं/नही",
    "कन्फ्यूज़/कन्फ्यूज/कंफ्यूज/कंफ्यूज़/कन्फ्यूज्ड हो/हूँ/हूं/हु",
    "कोई आइडिया नहीं/नही",
    "आइडिया नहीं/नही",
    "पूछना है/था/पड़ेगा",
    "पूछूंगा/पूछूँगा/पूछूंगी/पूछूँगी",
    // Marathi
    "समजलं/समजले/समजला/समजली/समजत/कळलं/कळले/कळला/कळत नाही",
    "माहीत/माहित नाही",
    "samajla/samajle/samajat/kalla/kalat/mahit/maahit nahi",
    // Bengali
    "বুঝতে পারছি/পারলাম/পারি না",
    "বুঝতে পারিনি/পারছিনা",
    "বুঝিনি",
    "বুঝলাম/বুঝছি/বুঝি না",
    "জানি না",
    "bujhte parchi/parchhi/parlam na",
    "bujhini",
    "bujhlam/bujhchi na",
    "jani na",
    // Gujarati
    "સમજાયું/સમજાતું/સમજાતી નહીં/નથી/ના",
    "સમજ નથી/ન પડતી/પડી/પડતું",
    "ખબર નથી/નહીં/નહિ",
    "samjayu/samjatu nahi/nathi",
    "khabar nathi",
    // Tamil
    "புரியல/புரியலை/புரியவில்லை/புரியலே",
    "தெரியல/தெரியலை/தெரியவில்லை/தெரியாது",
    "puriyala/puriyalai/puriyale/puriyavillai",
    "theriyala/theriyalai/theriyadhu/theriyathu/teriyala/teriyadhu",
    // Telugu
    "అర్థం/అర్ధం కాలేదు/కావట్లేదు/అవ్వలేదు",
    "అర్థం/అర్ధం కావడం లేదు",
    "తెలియదు/తెలీదు/తెలియట్లేదు/తెలియలేదు",
    "artham/ardham/artam kaledu/kavatledu/avvaledu",
    "teliyadu/teliyadhu/teledu/teliyatledu",
    // Kannada
    "ಅರ್ಥ ಆಗಿಲ್ಲ/ಆಗ್ತಿಲ್ಲ/ಆಗಲಿಲ್ಲ/ಆಗುತ್ತಿಲ್ಲ",
    "ಅರ್ಥವಾಗಿಲ್ಲ/ಅರ್ಥವಾಗುತ್ತಿಲ್ಲ/ಅರ್ಥವಾಗಲಿಲ್ಲ",
    "ಗೊತ್ತಿಲ್ಲ/ಗೊತ್ತಾಗ್ತಿಲ್ಲ/ಗೊತ್ತಾಗುತ್ತಿಲ್ಲ/ಗೊತ್ತಾಗಲಿಲ್ಲ",
    "artha aagilla/agilla/aagtilla/aagalilla",
    "gottilla/gotilla/gottagtilla",
  ],
} as const satisfies Record<"announce" | "unsure", readonly string[]>;

/**
 * Words that make the words next to a cue a question. Left out because they are also everyday particles: Marathi
 * "का", Bengali "কি" (yes/no markers), Tamil "எங்க" (also "our"), Hindi "kaha" (also "said"). "kyunki" and
 * "क्योंकि" ("because") are other words. "difference" words count: "X aur Y mein farak samajh nahi aaya".
 */
export const DOUBT_QUESTION_WORDS = [
  // English
  "why", "how", "what", "whats", "when", "where", "which", "who", "whom", "whose", "whether", "difference",
  // Hindi, Roman
  "kyun", "kyu", "kyon", "kyoon", "kaise", "kese", "kaisa", "kaisi", "kya", "kab", "kahan", "kahaan", "kidhar",
  "kaun", "kon", "kaunsa", "konsa", "kaunsi", "konsi", "kitna", "kitne", "kitni", "kis", "kisliye", "farak", "fark",
  "farq", "antar",
  // Hindi, Devanagari
  "क्यों", "क्यूँ", "क्यूं", "कैसे", "कैसा", "कैसी", "क्या", "कब", "कहाँ", "कहां", "किधर", "कौन", "कौनसा", "कौनसी",
  "कितना", "कितने", "कितनी", "किस", "किसलिए", "फर्क", "फ़र्क", "अंतर", "डिफरेंस",
  // Marathi
  "कसं", "कसे", "कसा", "कशी", "काय", "कधी", "केव्हा", "कुठे", "कोण", "किती", "कोणता", "कोणती", "कोणते", "कशामुळे",
  "कशाला", "फरक", "kay", "kasa", "kase", "kashi", "kiti", "kuthe", "kadhi", "kashamule",
  // Bengali
  "কেন", "কিভাবে", "কীভাবে", "কী", "কখন", "কোথায়", "কোন", "কোনটা", "কত", "কতটা", "পার্থক্য", "তফাত", "ডিফারেন্স",
  "keno", "kibhabe", "kokhon", "kothay", "koto",
  // Gujarati
  "કેમ", "કેવી", "કેવું", "કેવો", "શું", "ક્યારે", "ક્યાં", "કોણ", "કયું", "કયો", "કઈ", "કયા", "કેટલું", "કેટલા", "કેટલી",
  "ફરક", "તફાવત", "kem", "shu", "kyare", "ketlu",
  // Tamil
  "ஏன்", "எப்படி", "என்ன", "எப்போ", "எப்போது", "எங்கே", "யார்", "எந்த", "எது", "எவ்வளவு", "எத்தனை", "எதுக்கு",
  "எதனால்", "வித்தியாசம்", "yen", "yaen", "eppadi", "enna", "eppo", "yaaru", "endha", "edhu", "evvalavu", "ethana",
  "ethukku", "edhukku", "ethanala", "vithiyasam",
  // Telugu
  "ఎందుకు", "ఎలా", "ఏమిటి", "ఏంటి", "ఏమి", "ఎప్పుడు", "ఎక్కడ", "ఎవరు", "ఏది", "ఎంత", "ఎన్ని", "తేడా", "enduku", "ela",
  "emiti", "enti", "eppudu", "ekkada", "evaru", "entha", "enni", "teda",
  // Kannada
  "ಯಾಕೆ", "ಏಕೆ", "ಹೇಗೆ", "ಏನು", "ಯಾವಾಗ", "ಎಲ್ಲಿ", "ಯಾರು", "ಯಾವ", "ಯಾವುದು", "ಎಷ್ಟು", "ವ್ಯತ್ಯಾಸ", "yaake", "yake",
  "hege", "enu", "yavaga", "elli", "yaaru", "yava", "eshtu",
] as const;

/**
 * Phrases that end a cue's question before it starts: a contrast or a guess comes first ("I'm not sure, but I think
 * that's why it rains", "pata nahi, shayad 9.8"). Scanning back from an "unsure" cue stops at them too.
 */
export const DOUBT_CUE_STOPS = [
  "but", "however", "anyway", "anyways", "though", "although", "maybe", "probably", "perhaps", "i think", "i guess",
  "lekin", "magar", "shayad", "lagta", "लेकिन", "मगर", "शायद", "लगता",
  "पण", "कदाचित", "কিন্তু", "হয়তো", "કદાચ", "ஆனா", "ஆனால்", "ஒருவேளை", "కానీ", "బహుశా", "ಆದರೆ", "ಬಹುಶಃ",
] as const;

/**
 * Phrases that cancel a cue when they share a word with it: the past ("pata nahi tha" is "didn't know", and now they
 * do) and "you can't tell" ("pata nahi chalta"). Matched like DOUBT_NEGATIONS.
 */
export const DOUBT_CUE_NEGATIONS = [
  "nahi aaya tha", "nahi aayi thi", "nahi aata tha", "nahi aati thi", "nahi tha", "nahi thi", "nahin tha", "nhi tha",
  "pata tha", "had no idea", "नहीं आया था", "नहीं आता था", "नहीं था", "नहीं थी", "पता था",
  "nahi chalta", "nahi chala", "nahi chalti", "नहीं चलता", "नहीं चला",
] as const;

/** Phrases that cancel a cue's doubt when they are anywhere inside it. */
export const DOUBT_CUE_EXCLUSIONS = [
  // Idioms, not questions ("and who knows what else", "for some reason I ...", "God knows why people ...").
  "kya kya", "kahan kahan", "kaise kaise", "kyun mujhe", "kyun main", "kyun hum", "kyun log", "kyun sab", "why people",
  "क्या क्या", "क्यों मुझे", "क्यों लोग",
  // Searching for a word, or for how to say it.
  "kya kehte", "kya kahte", "kya bolte", "kya naam", "naam kya", "what its called", "what it is called",
  "what they call", "what you call", "what do you call", "how to explain", "how to say", "how to put", "how do i explain",
  "how do i say", "what to say", "what to do", "what to write", "kaise bolu", "kaise bolun", "kaise boloon",
  "kaise explain", "kaise samjhau", "kaise samjhaun", "kaise samjhaoon", "kya bolu", "kya bolun", "kya likhu",
  "kya likhun", "क्या कहते", "क्या बोलते", "कैसे बोलूं", "कैसे बोलूँ", "कैसे समझाऊं", "कैसे समझाऊँ", "क्या बोलूं",
  // Checking their own answer: the verdict pass judges it. "Whether it's X or Y" stays a doubt.
  "this is right", "this is correct", "this is wrong", "thats right", "thats correct", "thats wrong", "its right",
  "its correct", "its wrong", "im right", "i am right", "im wrong", "i am wrong", "is this right", "is this correct",
  "is that right", "is that correct", "is it right", "is it correct", "am i right", "sahi hai ya", "sahi hai ki",
  "sahi hai kya", "sahi hai na", "kya ye sahi", "kya yeh sahi", "right hai ya", "correct hai ya", "galat hai ya",
  "theek hai ya", "thik hai ya", "सही है या", "सही है कि", "सही है क्या", "क्या ये सही", "क्या यह सही",
] as const;

/** Words just before a cue (up to 2) that make the confusion someone else's. */
export const DOUBT_CUE_OTHERS = [
  "they", "he", "she", "people", "students", "kids", "log", "logon", "logo", "bachon", "bacchon", "bachche", "bacche",
  "unko", "inko", "unhe", "unhein", "sabko", "kisiko", "kisi", "उनको", "इनको", "लोगों", "बच्चों", "किसी", "सबको",
] as const;

/** Words just before a cue (up to 3) that put the confusion in the past. */
export const DOUBT_CUE_EARLIER = [
  "pehle", "pahle", "pehele", "earlier", "पहले", "আগে", "પહેલા", "முன்னாடி", "ముందు", "ಮೊದಲು",
] as const;

/** Phrases later in the same segment that say the confusion is resolved. */
export const DOUBT_CUE_RESOLVED = [
  "now i get it", "now i understand", "now i know", "now its clear", "now it is clear", "now it makes sense",
  "got it now", "ab clear hai", "ab pata hai", "ab pata chala", "clear ho gaya", "clear ho gayi", "samajh aa gaya",
  "samajh aa gayi", "samajh gaya", "samajh gayi", "samjh gaya", "samjh gayi",
  "अब क्लियर है", "अब पता है", "समझ आ गया", "समझ आ गई", "क्लियर हो गया", "समझ गया", "समझ गई",
  "आता समजलं", "आता कळलं", "বুঝে গেছি", "ক্লিয়ার হয়ে গেছে", "સમજાઈ ગયું", "புரிஞ்சுது", "புரிஞ்சிடுச்சு",
  "purinjudhu", "అర్థమైంది", "ಅರ್ಥ ಆಯ್ತು", "ಅರ್ಥವಾಯಿತು",
] as const;

export interface ParkedDoubt {
  /** Segment where the doubt starts: the trigger, the cue, or the question before a cue. */
  segmentId: string;
  /** The doubt's words, verbatim: the trigger or cue and the question next to it. */
  quote: string;
}

/** Pure. Same segments in, same doubts out. */
export type DetectParkedDoubts = (segments: readonly Segment[]) => ParkedDoubt[];
