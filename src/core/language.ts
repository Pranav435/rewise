/**
 * Measures a session's language mix (see src/shared/language.ts). Per word, in order of trust:
 *  1. the speech provider's language tag (Deepgram nova-3 "multi" tags every word),
 *  2. the script (Devanagari is Hindi, or Marathi when a segment reads as Marathi; Tamil script is Tamil, ...),
 *  3. for Latin script, a list of common Romanised Hindi words; anything else in Latin script counts as English.
 * A provider tag naming another language written in the same script (Marathi on a Devanagari word) is believed.
 * Words that read the same in English and Romanised Hindi ("to", "me", "the", "do") are left out rather than guessed.
 */
import { MIN_LANGUAGE_SHARE, MIN_PROFILE_WORDS, type LanguageProfile } from "@shared/language";
import type { Segment } from "@shared/segment";

/**
 * Common Romanised Hindi words: function words, pronouns, connectives and everyday verb forms. A Hinglish sentence
 * is full of these, so they mark Hindi well even though content words ("paani", "roshni") are open-ended.
 * Words that are also English words are in SHARED_WORDS instead.
 */
const ROMAN_HINDI = new Set(
  `
hai hain ho hoga hogi honge hota hoti hote hua hui hue hona tha thi thay thhe
ka ki ke ko se mein mai mujhe humein hume humko tumhe tumko unhe unko inhe inko isko usko isse usse
pe aur ya nahi nahin nai bhi toh jo jab tab agar lekin magar kyunki kyuki kyun kyon kya kaise kaisa kaun
kahan kab kitna kitni kitne yeh ye woh wo vo voh yahan wahan idhar udhar isliye isiliye iska iski iske
uska uski uske inka inki inke unka unki unke isme usme ismein usmein apna apni apne hum hamara hamari
hamare mera meri mere tera teri tere tumhara tumhari tumhare aap aapka aapki aapke tum kuch kuchh sab
sabhi saare sare bahut bohot bahot zyada jyada kam thoda thodi thode aisa aisi aise waisa waise jaisa
jaise matlab yaani yani wala wali wale waala waali waale liye saath sath baad pehle pahle phir fir abhi
accha acha achha achchha theek thik haan bas bilkul sirf ek dono pura poora puri poori dusra dusri
dusre doosra doosri doosre pehla pehli pehle andar bahar upar neeche niche beech taraf tarah jagah
cheez cheezein chiz baat baatein paani pani hawa khana roshni garmi sardi raat saal samay waqt kaam
zaroor zaroori jaruri asal asli sahi galat yaad dhyan shuru shuruaat chalo chaliye dekho dekhiye socho
samjho samajh samjha samjhe samjhi samajhna batao bataya batata batati batate bolte bolta bolti bola
kehte kehta kehti kaha kahte karna karta karti karte karke kar karo karenge karega karegi kiya kiye
kiyaa raha rahi rahe rehta rehti rehte jata jaata jati jaati jate jaate jaana jana gaya gayi gaye
aata aati aate aana aaya aayi aaye aa deta deti dete diya diye dena leta leti lete liya lena milta
milti milte mila mili banta banti bante banata banati banate bana bani bane lagta lagti lagte laga
lagi chahiye sakta sakti sakte nikalta nikalti nikalte nikla nikli chalta chalti chalte padta padti
padte dekh dekhte dekha rakhta rakhte rakho pata pakka yaar arre arey haanji ji
ne koi kisi kisko kise tak har sabse kabhi hamesha aage peeche piche paas wahi yahi vahi bada badi bade
chhota chhoti chhote humari humare jitna jitni jitne utna utni utne jisko jiska jiski jiske unpe inpe chaar
bhai milke leke dekar lekar karne hone jaane aane dene lene rehne banane samajhne padhne likhne dekhne bolne
hoga karega karegi jayega jaayega aayega milega banega rahega rahegi niklega payega chahte chahta chahti
le jaaye jaye ruk ruki ruka chal chala chali seedha achanak warna varna waapas wapas ulta
`
    .split(/\s+/)
    .filter(Boolean),
);

/** Read the same in English and Romanised Hindi ("to" / "toh", "me" / "mein", "main", "log", "char"): not counted. */
const SHARED_WORDS = new Set(
  "to me the hi do so is a main log char teen ab han na banana pa par bat mile bus kit sale more din".split(" "),
);

/**
 * Marathi and Hindi share Devanagari. These everyday Marathi words are not Hindi words, and the Hindi ones are not
 * Marathi: an untagged segment with more of the first counts its Devanagari as Marathi. Words both use ("तो", "का",
 * "की", "जाते", "होते", "होता", "करते"), or common in both with another meaning ("आता": Marathi "now", Hindi
 * "comes"; "परत": Marathi "back", Hindi "layer"), are in neither list.
 */
const MARATHI_DEVANAGARI = new Set(
  `आहे आहेत आहोत नाही नाहीत आणि मध्ये म्हणजे म्हणून म्हणतात म्हणतो त्यामुळे झाले झाला झाली करतो करतात असतो असते
असतात आपण मला तुला तुम्ही आम्ही खूप पण काय कसे कशी कसा मग याचा याची याला त्याचा त्याची त्याला तिला जातो येतो
येते होतो पुन्हा सगळे सगळं बघा सांगा`.split(/\s+/),
);
const HINDI_DEVANAGARI = new Set(
  `है हैं नहीं और में से था थी थे क्या क्यों कैसे यह ये वो वह भी हम मैं मुझे इसका उसका इसलिए लेकिन हूँ हूं गया गई गए
रहा रही रहे होगा होगी सकता सकते चाहिए बहुत पानी हमें उन्हें अगर जब तब`.split(/\s+/),
);

/** "mr" when a Devanagari text reads as Marathi, else "hi" (the default for Devanagari). */
function devanagariLang(tokens: readonly string[]): "hi" | "mr" {
  let marathi = 0;
  let hindi = 0;
  for (const token of tokens) {
    const word = token.match(LETTERS)?.join("") ?? "";
    if (MARATHI_DEVANAGARI.has(word)) marathi++;
    else if (HINDI_DEVANAGARI.has(word)) hindi++;
  }
  return marathi > hindi ? "mr" : "hi";
}

const DEVANAGARI = /\p{Script=Devanagari}/u;

/** "mr" for a Devanagari word in a segment that reads as Marathi; every other classification unchanged. */
const withDevanagari = (word: string, lang: string | null, devanagari: "hi" | "mr"): string | null =>
  lang === "hi" && devanagari === "mr" && DEVANAGARI.test(word) ? "mr" : lang;

/**
 * Languages that share a script. A provider tag naming another language of the word's script beats what the script
 * alone says (Deepgram tags Marathi "mr"; Devanagari alone says Hindi).
 */
const SCRIPT_FAMILIES: ReadonlyArray<readonly string[]> = [
  ["hi", "mr"],
  ["ur", "ar", "fa"],
  ["ru", "uk", "bg", "sr", "mk", "be"],
  ["zh", "ja"],
];
const sameScript = (a: string, b: string): boolean => a !== b && SCRIPT_FAMILIES.some((f) => f.includes(a) && f.includes(b));

/** Scripts that name one language on their own. Latin is handled separately. */
const SCRIPTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\p{Script=Devanagari}/u, "hi"],
  [/\p{Script=Bengali}/u, "bn"],
  [/\p{Script=Gujarati}/u, "gu"],
  [/\p{Script=Gurmukhi}/u, "pa"],
  [/\p{Script=Tamil}/u, "ta"],
  [/\p{Script=Telugu}/u, "te"],
  [/\p{Script=Kannada}/u, "kn"],
  [/\p{Script=Malayalam}/u, "ml"],
  [/\p{Script=Arabic}/u, "ur"],
  [/\p{Script=Cyrillic}/u, "ru"],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, "ja"],
  [/\p{Script=Hangul}/u, "ko"],
  [/\p{Script=Han}/u, "zh"],
];

const LETTERS = /[\p{L}\p{M}]+/gu;
const LATIN = /^\p{Script=Latin}+$/u;

/** The provider tag reduced to its base code ("en-IN" → "en"), or null when absent or unusable. */
function baseTag(tag: string | undefined): string | null {
  const base = tag?.toLowerCase().split(/[-_]/)[0];
  return base && /^[a-z]{2,3}$/.test(base) ? base : null;
}

/** The language one written word belongs to, or null when it cannot be told (numbers, shared words). */
export function classifyWord(word: string): string | null {
  const letters = word.toLowerCase().match(LETTERS)?.join("") ?? "";
  if (!letters) return null;
  for (const [script, lang] of SCRIPTS) if (script.test(letters)) return lang;
  if (!LATIN.test(letters)) return null;
  if (ROMAN_HINDI.has(letters)) return "hi";
  return SHARED_WORDS.has(letters) ? null : "en";
}

const hasLetters = (word: string): boolean => /[\p{L}]/u.test(word);
const isLatin = (word: string): boolean => LATIN.test(word.match(LETTERS)?.join("") ?? "");

function profileOf(counts: Map<string, number>): LanguageProfile {
  const words = [...counts.values()].reduce((a, b) => a + b, 0);
  if (words === 0) return { words: 0, mix: [] };
  const kept = [...counts].filter(([, n]) => n / words >= MIN_LANGUAGE_SHARE);
  const keptTotal = kept.reduce((a, [, n]) => a + n, 0);
  const mix = kept
    .map(([lang, n]) => ({ lang, share: Math.round((n / keptTotal) * 100) / 100 }))
    .sort((a, b) => b.share - a.share || a.lang.localeCompare(b.lang))
    .slice(0, 12);
  return { words, mix };
}

function count(counts: Map<string, number>, lang: string | null): void {
  if (lang) counts.set(lang, (counts.get(lang) ?? 0) + 1);
}

/**
 * The provider tags this session also puts on words written in that language's own (non-Latin) script: "hi" on
 * Devanagari, "mr" on Devanagari, "ta" on Tamil script. Romanised Hindi from the word list does not count.
 */
function writtenNatively(segments: readonly Pick<Segment, "text" | "words">[]): ReadonlySet<string> {
  const native = new Set<string>();
  for (const segment of segments) {
    for (const w of segment.words ?? []) {
      const tag = baseTag(w.lang);
      if (!tag || tag === "en" || native.has(tag) || isLatin(w.text)) continue;
      const script = classifyWord(w.text);
      if (script && (script === tag || sameScript(script, tag))) native.add(tag);
    }
  }
  return native;
}

/**
 * The language mix of a session. A word carries the provider's tag when the speech provider gave one; a tag of
 * "en" on a word in another script (or on a Romanised Hindi word) is overruled by what the word itself shows, and a
 * tag naming another language of the word's script ("mr" on Devanagari) overrules the script.
 */
export function languageProfile(segments: readonly Pick<Segment, "text" | "words">[]): LanguageProfile {
  const counts = new Map<string, number>();
  const native = writtenNatively(segments);
  for (const segment of segments) {
    if (segment.words?.length && segment.words.some((w) => w.lang)) {
      const devanagari = devanagariLang(segment.words.map((w) => w.text));
      for (const w of segment.words) {
        const seen = withDevanagari(w.text, classifyWord(w.text), devanagari);
        const tag = baseTag(w.lang);
        // The provider knows Latin-script languages (and shared words) we cannot tell apart. A script beats its tag
        // unless the tag names another language of the same script; the Romanised Hindi list beats only an "en"
        // tag ("ki", "ke" are Bengali too, so a "bn" tag wins). An English word tagged with a language this session
        // writes in its own script is English: Deepgram tags code-mixed speech by the utterance, so in real Devanagari
        // Hinglish "state", "government" and "majority" all come tagged "hi" (2026-12-13, C1: measured as 100% Hindi,
        // the report was told to write Roman Hindi only, its quotes stopped matching the transcript and every key
        // point came back missed). Where the language never appears in its own script ("romba" in Romanised Tamil),
        // the tag is all there is to go on, and it is believed.
        if (seen === null) count(counts, tag && hasLetters(w.text) ? tag : null);
        else if (seen === "en" && tag && tag !== "en" && native.has(tag)) count(counts, "en");
        else count(counts, tag && (seen === "en" || sameScript(seen, tag) || (tag !== "en" && isLatin(w.text))) ? tag : seen);
      }
    } else {
      const tokens = segment.text.split(/\s+/);
      const devanagari = devanagariLang(tokens);
      for (const token of tokens) count(counts, withDevanagari(token, classifyWord(token), devanagari));
    }
  }
  return profileOf(counts);
}

/** The language mix of plain text (no provider tags). */
export function languageProfileOfText(text: string): LanguageProfile {
  return languageProfile([{ text }]);
}

/** Share of one language in a profile, 0 when absent. */
export function shareOf(profile: LanguageProfile, lang: string): number {
  return profile.mix.find((m) => m.lang === lang)?.share ?? 0;
}

/**
 * A student's usual mix across sessions: the profiles' word counts added up, so a long session weighs more than a
 * short one. Profiles too thin to trust are left out.
 */
export function mergeProfiles(profiles: readonly LanguageProfile[]): LanguageProfile {
  const counts = new Map<string, number>();
  for (const p of profiles) {
    if (p.words < MIN_PROFILE_WORDS) continue;
    for (const m of p.mix) counts.set(m.lang, (counts.get(m.lang) ?? 0) + m.share * p.words);
  }
  const merged = profileOf(new Map([...counts].map(([lang, n]) => [lang, Math.round(n)])));
  return merged;
}

/**
 * The mix of many short stretches of speech, such as the turns of a conversation: every profile counts, however few
 * words it has (mergeProfiles leaves thin ones out, which would drop every short spoken question).
 */
export function sumProfiles(profiles: readonly LanguageProfile[]): LanguageProfile {
  const counts = new Map<string, number>();
  for (const p of profiles) for (const m of p.mix) counts.set(m.lang, (counts.get(m.lang) ?? 0) + m.share * p.words);
  const summed = profileOf(new Map([...counts].map(([lang, n]) => [lang, Math.round(n)])));
  return summed;
}

/**
 * `a` and `b` mixed: `weightA` (0 to 1) of `a`'s shares and the rest of `b`'s, languages under MIN_LANGUAGE_SHARE
 * dropped. Talk it through mirrors how the student is talking now (their turns, `a`) over how they spoke in the
 * session (`b`), more so the more they have said.
 */
export function blendProfiles(a: LanguageProfile, b: LanguageProfile, weightA: number): LanguageProfile {
  const w = a.mix.length === 0 ? 0 : b.mix.length === 0 ? 1 : Math.min(1, Math.max(0, weightA));
  const shares = new Map<string, number>();
  for (const m of a.mix) shares.set(m.lang, (shares.get(m.lang) ?? 0) + w * m.share);
  for (const m of b.mix) shares.set(m.lang, (shares.get(m.lang) ?? 0) + (1 - w) * m.share);
  const kept = [...shares].filter(([, s]) => s >= MIN_LANGUAGE_SHARE);
  const total = kept.reduce((n, [, s]) => n + s, 0);
  if (total === 0) return { words: a.words + b.words, mix: [] };
  const mix = kept
    .map(([lang, s]) => ({ lang, share: Math.round((s / total) * 100) / 100 }))
    .sort((x, y) => y.share - x.share || x.lang.localeCompare(y.lang));
  return { words: a.words + b.words, mix };
}

/**
 * `profile` with only the languages in `langs`, their shares renormalised and its word count scaled to what is left.
 * Empty when it has none of them.
 */
export function onlyLanguages(profile: LanguageProfile, langs: readonly string[]): LanguageProfile {
  const kept = profile.mix.filter((m) => langs.includes(m.lang));
  const total = kept.reduce((n, m) => n + m.share, 0);
  if (total === 0) return { words: 0, mix: [] };
  return {
    words: Math.round(profile.words * Math.min(1, total)),
    mix: kept.map((m) => ({ lang: m.lang, share: Math.round((m.share / total) * 100) / 100 })),
  };
}

/** This session's mix, or the student's usual one when this session has too little speech to tell. */
export function pickLanguage(measured: LanguageProfile, usual: LanguageProfile | undefined): LanguageProfile {
  if (measured.words >= MIN_PROFILE_WORDS || !usual || usual.words < MIN_PROFILE_WORDS) return measured;
  return usual;
}
