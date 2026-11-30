/**
 * Talk markers: the small words that show how someone talks rather than what they know. Fillers and connectives
 * ("basically", "matlab", "அதாவது"), friendly words and exclamations ("yaar", "arre", "ಗುರು"), and commands to the
 * listener, whose form says which "you" they use ("dekh" is tu, "dekho" tum, "dekhiye" aap). Counted in code from a
 * session's transcript and handed to the learning call as hints (src/server/analysis/prompts.ts memoryPrompt): told
 * only to listen for them, gpt-oss-120b noted "basically" but never "matlab", said seven times over three sessions, or
 * "dekh" (measured 2026-11-30, docs/RUNLOG.md). The model still decides what is a habit; a "words" note must quote
 * the transcript either way (src/server/analysis/pipeline.ts).
 *
 * Kept to words that are almost never anything else (reviewed per language 2026-11-30): "so", "like", "na" and "toh"
 * are habits for some speakers but ordinary grammar for everyone, so they are left out; so are words that are often
 * something else in a school explanation: "simple" (a simple machine), "kind of" (this kind of reaction), "bas" and
 * "बस" (also a bus), Hinglish "sun" (the sun), Gujarati "જો" ("if") and bare "એટલે" ("so"), Bengali "বুঝলে" ("if you
 * understand"), Tamil "சரி" and Kannada "ಸರಿ" ("correct"), Kannada "ಗುರು" (Jupiter, a teacher) and "ಮಗ" (a son).
 */
import type { Segment } from "@shared/segment";

/** What a marker says about the speaker, when it says more than "a word they lean on". */
type Form = "tu" | "tum" | "aap" | "tui" | "tumi" | "apni" | "tumhi" | "tame" | "nee" | "neenga" | "nuvvu" | "meeru" | "neenu" | "neevu";

const FORM_NOTES: Readonly<Record<Form, string>> = {
  tu: 'a command to the listener in the "tu" form',
  tum: 'a command to the listener in the "tum" form',
  aap: 'a command to the listener in the respectful "aap" form',
  tui: 'a command to the listener in the "tui" form',
  tumi: 'a command to the listener in the "tumi" form',
  apni: 'a command to the listener in the respectful "apni" form',
  tumhi: 'a command to the listener in the "tumhi" form',
  tame: 'a command to the listener in the "tame" form',
  nee: 'a command to the listener in the "nee" form',
  neenga: 'a command to the listener in the respectful "neenga" form',
  nuvvu: 'a command to the listener in the "nuvvu" form',
  meeru: 'a command to the listener in the respectful "meeru" form',
  neenu: 'a command to the listener in the "neenu" form',
  neevu: 'a command to the listener in the respectful "neevu" form',
};

/** Marker → the form of "you" it shows, or null for a filler, connective or friendly word. Lower case. */
const MARKERS: ReadonlyMap<string, Form | null> = new Map<string, Form | null>([
  // English, and English inside any mix
  ...["basically", "actually", "literally", "obviously", "anyway", "you know", "i mean", "so yeah"].map((w) => [w, null] as const),
  // Hindi, as Hinglish is typed and in Devanagari
  ...["matlab", "yaani", "yani", "yaar", "bhai", "bro", "accha", "acha", "achha", "arre", "arey", "chalo", "hai na"].map((w) => [w, null] as const),
  ...["मतलब", "यानी", "यानि", "यार", "भाई", "अच्छा", "अरे", "चलो", "है ना", "है न", "बेसिकली"].map((w) => [w, null] as const),
  ["dekh", "tu"],
  ["dekho", "tum"],
  ["suno", "tum"],
  ["samjho", "tum"],
  ["dekhiye", "aap"],
  ["suniye", "aap"],
  ["देख", "tu"],
  ["सुन", "tu"],
  ["देखो", "tum"],
  ["सुनो", "tum"],
  ["समझो", "tum"],
  ["देखिए", "aap"],
  ["देखिये", "aap"],
  ["सुनिए", "aap"],
  ["सुनिये", "aap"],
  ["समझिए", "aap"],
  ["समझिये", "aap"],
  // Marathi
  ["म्हणजे", null],
  ["बघ", "tu"],
  ["ऐक", "tu"],
  ["बघा", "tumhi"],
  ["ऐका", "tumhi"],
  // Bengali
  ...["মানে", "আচ্ছা", "আরে"].map((w) => [w, null] as const),
  ["দেখ", "tui"],
  ["শোন", "tui"],
  ["বুঝলি", "tui"],
  ["দেখো", "tumi"],
  ["শোনো", "tumi"],
  ["দেখুন", "apni"],
  ["শুনুন", "apni"],
  // Gujarati
  ...["એટલે કે", "અરે"].map((w) => [w, null] as const),
  ["જુઓ", "tame"],
  ["સાંભળો", "tame"],
  ["સમજો", "tame"],
  // Tamil
  ...["அதாவது", "ஐயோ", "டா", "மச்சான்", "புரியுதா"].map((w) => [w, null] as const),
  ["பாரு", "nee"],
  ["பாருங்க", "neenga"],
  // Telugu
  ...["అంటే", "సరే", "కదా", "అరే", "అయ్యో"].map((w) => [w, null] as const),
  ["చూడు", "nuvvu"],
  ["విను", "nuvvu"],
  ["చూడండి", "meeru"],
  ["వినండి", "meeru"],
  // Kannada
  ...["ಅಂದ್ರೆ", "ಅಂದರೆ", "ಅಲ್ವಾ", "ಅಯ್ಯೋ"].map((w) => [w, null] as const),
  ["ನೋಡು", "neenu"],
  ["ನೋಡಿ", "neevu"],
]);

/**
 * A Hindi "tu" command is also the bare verb stem before these words ("dekh kar", "देख सकते"), which says nothing
 * about the listener: not counted there.
 */
const STEM_BEFORE = new Set(
  "kar ke karke sakte sakta sakti liya liye li lo le raha rahe rahi paate paaye कर के करके सकते सकता सकती लिया लिए ली लो ले रहा रहे रही".split(" "),
);
const STEMS = new Set(["dekh", "देख", "सुन"]);

/** Words with word-internal apostrophes and hyphens kept, as the evidence check reads them (src/core/evidence.ts). */
const WORD = /[\p{L}\p{M}\p{N}]+(?:['’‐-][\p{L}\p{M}\p{N}]+)*/gu;

export interface TalkMarker {
  /** The marker as listed (lower case). */
  word: string;
  /** Times it was said in the session. */
  count: number;
  /** What it shows beyond "a word they lean on", such as the form of "you". */
  note?: string;
}

/** Markers shown to the learning call at most. */
export const MAX_TALK_MARKERS = 10;

/** The talk markers a session's transcript has, most said first (ties in list order). */
export function talkMarkers(segments: readonly Pick<Segment, "text">[]): TalkMarker[] {
  const counts = new Map<string, number>();
  for (const s of segments) {
    const words = (s.text.toLowerCase().match(WORD) ?? []).map((w) => w.replace(/’/g, "'"));
    for (let i = 0; i < words.length; i++) {
      if (STEMS.has(words[i]!) && STEM_BEFORE.has(words[i + 1] ?? "")) continue;
      for (const span of [words[i]!, i + 1 < words.length ? `${words[i]} ${words[i + 1]}` : ""]) {
        if (span && MARKERS.has(span)) counts.set(span, (counts.get(span) ?? 0) + 1);
      }
    }
  }
  const order = [...MARKERS.keys()];
  return [...counts]
    .sort((a, b) => b[1] - a[1] || order.indexOf(a[0]) - order.indexOf(b[0]))
    .slice(0, MAX_TALK_MARKERS)
    .map(([word, count]) => {
      const form = MARKERS.get(word);
      return form ? { word, count, note: FORM_NOTES[form] } : { word, count };
    });
}
