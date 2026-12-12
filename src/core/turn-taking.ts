/**
 * Who speaks when, in Talk it through (decision 32): pure rules, tested on their own.
 *
 * Full barge-in: the microphone stays open while Rewise speaks, so the student can cut in at any time. The browser's
 * echo cancellation removes most of Rewise's own voice, but on a phone speaker some comes back and the recogniser
 * writes it down; a screen reader reading the screen aloud is heard the same way. EchoGuard tells those words from the
 * student's by comparing what was heard with what Rewise is saying (the shown text and the speech script, which is in
 * the voice's own script) and with the screen's own labels, word by word, allowing a recognition slip or two.
 * isBargeIn decides when what is left is the student cutting in rather than a stray word or a "haan".
 *
 * End of turn: the student has finished when nothing new has been heard for turnEndDelay(text) ms, longer when their
 * last word promises more ("and", "matlab", "ki").
 */

/** Lowercase, composed, letters (with their vowel signs), digits only: how heard and reference words are compared. */
export function normWord(word: string): string {
  return word.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
}

/** The normalised words of a text, empty ones left out. */
export function talkWords(text: string): string[] {
  return text.split(/\s+/).map(normWord).filter(Boolean);
}


const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

/** A number as an English voice says it: "25" → "twenty five", "9.8" → "nine point eight", "1200" → "one thousand two hundred". */
export function numberWords(digits: string): string {
  const [whole = "", fraction] = digits.split(".");
  const under1000 = (n: number): string[] => {
    const out: string[] = [];
    if (n >= 100) out.push(ONES[Math.floor(n / 100)]!, "hundred");
    const rest = n % 100;
    if (rest >= 20) out.push(TENS[Math.floor(rest / 10)]!, ...(rest % 10 ? [ONES[rest % 10]!] : []));
    else if (rest > 0 || out.length === 0) out.push(ONES[rest]!);
    return out;
  };
  const n = Number(whole);
  let words: string[];
  if (!Number.isFinite(n) || whole.length > 9) words = [...whole].map((d) => ONES[Number(d)]!);
  else if (n >= 1000) words = [...under1000(Math.floor(n / 1000)), "thousand", ...(n % 1000 ? under1000(n % 1000) : [])];
  else words = under1000(n);
  return [...words, ...(fraction ? ["point", ...[...fraction].map((d) => ONES[Number(d)]!)] : [])].join(" ");
}

/** Words that say a number, digits, and single Latin letters (a voice spelling "CO2" as "C O two"). */
const NUMBER_WORDS: ReadonlySet<string> = new Set([...ONES, ...TENS.filter((t) => t !== "_"), "hundred", "thousand", "lakh", "crore", "point"]);
const notCounted = (w: string): boolean => NUMBER_WORDS.has(w) || /\d/.test(w) || /^\p{Script=Latin}$/u.test(w);

/** Levenshtein distance, giving up (returning max + 1) once it is past `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      row.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev = row;
  }
  return prev[b.length]!;
}

/** How far a heard word may be from a reference word and still be the same word misheard. */
const slack = (length: number): number => (length >= 8 ? 2 : length >= 4 ? 1 : 0);

/** The words Rewise is saying (and the screen's labels): heard words close to one of them are taken for echo. */
export class EchoGuard {
  private readonly exact = new Set<string>();
  private readonly byLength = new Map<number, Set<string>>();

  constructor(texts: readonly string[] = []) {
    for (const t of texts) this.add(t);
  }

  add(text: string): void {
    // A voice says "25" as "twenty five" and "9.8" as "nine point eight": those words come back too.
    const spoken = (text.match(/\d+(?:\.\d+)?/g) ?? []).map(numberWords).join(" ");
    for (const w of talkWords(`${text} ${spoken}`)) {
      if (this.exact.has(w)) continue;
      this.exact.add(w);
      const bucket = this.byLength.get(w.length) ?? new Set<string>();
      bucket.add(w);
      this.byLength.set(w.length, bucket);
    }
  }

  get size(): number {
    return this.exact.size;
  }

  /** True when a (normalised) heard word is one of the reference words, or one misheard by a letter or two. */
  isEcho(word: string): boolean {
    if (!word) return false;
    if (this.exact.has(word)) return true;
    const max = slack(word.length);
    if (max === 0) return false;
    for (let len = word.length - max; len <= word.length + max; len++) {
      for (const ref of this.byLength.get(len) ?? []) {
        if (slack(ref.length) > 0 && distance(word, ref, max) <= max) return true;
      }
    }
    return false;
  }

  /** The heard words that are not echo, normalised, in order. */
  fresh(heard: string): string[] {
    return talkWords(heard).filter((w) => !this.isEcho(w));
  }

  /**
   * The heard text with Rewise's words taken out: every run of `minRun` or more echo words in a row, and a run of two
   * or more at the start (the recogniser hears the end of Rewise's sentence just before the student's words). Single
   * shared words ("the", "photosynthesis") stay: the student says them too.
   */
  strip(heard: string, minRun = 3): string {
    const tokens = heard.split(/\s+/).filter(Boolean);
    const echo = tokens.map((t) => {
      const w = normWord(t);
      // Punctuation alone ("-", "…") goes with whatever is around it.
      return w ? this.isEcho(w) : null;
    });
    const keep = tokens.map(() => true);
    let i = 0;
    while (i < tokens.length) {
      if (echo[i] !== true) {
        i++;
        continue;
      }
      let j = i;
      let words = 0;
      while (j < tokens.length && echo[j] !== false) {
        if (echo[j] === true) words++;
        j++;
      }
      if (words >= minRun || (i === 0 && words >= 2)) for (let k = i; k < j; k++) keep[k] = false;
      i = j;
    }
    return tokens.filter((_, k) => keep[k]).join(" ");
  }
}

/**
 * One of these heard on its own is enough to cut Rewise off: the student is asking it to stop. English and the
 * everyday forms in each language Rewise listens in, Romanised and in their scripts, as the recogniser writes them.
 */
export const STOP_WORDS: ReadonlySet<string> = new Set(
  `stop wait pause hold sorry excuse ruko ruk rukiye rukko rukna roko suno suniye
रुको रुकिए रुक रुकना सुनो सुनिए स्टॉप वेट थांब थांबा
ஸ்டாப் வெயிட் நில்லு நில்லுங்க
స్టాప్ వెయిట్ ఆగు ఆగండి
ಸ್ಟಾಪ್ ವೇಟ್ ನಿಲ್ಲು ನಿಲ್ಲಿ
স্টপ ওয়েট দাঁড়াও থামো
સ્ટોપ વેઇટ રોકો ઊભા`
    .split(/\s+/)
    .map(normWord)
    .filter(Boolean),
);

/**
 * Listening noises, fillers and affirmations: said while someone else talks, they mean "go on", not "my turn". They
 * never count towards cutting in. Said when Rewise is waiting, an affirmation ("haan", "okay") is an answer; only the
 * noises (NOISE) are never a turn.
 */
export const BACKCHANNEL: ReadonlySet<string> = new Set(
  `hmm hm mm mmm mhm mmhmm uh uhh um umm erm ah aah oh ooh huh okay ok k yes yeah ya yah yup yep right sure alright
haan han haa haanji hanji ji accha acha achha achcha theek thik sahi
हाँ हां हम्म अच्छा ठीक जी सही ओके बरं
ஆமா ஆம் சரி ஓகே ம்ம்
అవును సరే ఓకే
ಹೌದು ಸರಿ ಓಕೆ
হ্যাঁ আচ্ছা ঠিক ওকে
હા સારું ઓકે બરાબર`
    .split(/\s+/)
    .map(normWord)
    .filter(Boolean),
);

/** Sounds that are never a turn on their own, whenever they come: hesitation, not an answer. */
export const NOISE: ReadonlySet<string> = new Set(
  "hmm hm mm mmm mhm mmhmm uh uhh um umm erm ah aah oh ooh huh हम्म ம்ம்".split(" ").map(normWord).filter(Boolean),
);

/**
 * True when what was heard while Rewise speaks is the student cutting in: a stop word, or at least `threshold` words
 * that are neither echo nor listening noises (nor numbers or single letters, which a voice reads out differently from
 * how they are written), and enough of what was heard (a third) that they are not a few slips in a long stretch of
 * echo. Four such words are enough on their own.
 */
export function isBargeIn(heard: string, guard: EchoGuard, threshold = 2): boolean {
  const all = talkWords(heard);
  if (all.length === 0) return false;
  const fresh = all.filter((w) => !guard.isEcho(w));
  if (fresh.some((w) => STOP_WORDS.has(w))) return true;
  const meaningful = fresh.filter((w) => !BACKCHANNEL.has(w) && !notCounted(w));
  if (meaningful.length >= threshold + 2) return true;
  return meaningful.length >= threshold && meaningful.length / all.length >= 0.3;
}

/** True when a heard turn has nothing in it but listening noises, fillers and affirmations (or nothing at all). */
export function isFillerOnly(text: string): boolean {
  return talkWords(text).every((w) => BACKCHANNEL.has(w));
}

/** True when a heard turn is only hesitation ("umm", "hmm"): never a turn, even when Rewise is waiting. */
export function isNoiseOnly(text: string): boolean {
  return talkWords(text).every((w) => NOISE.has(w));
}

/**
 * Words that promise more when a student stops on them: connectives, articles and prepositions, fillers, and the
 * Hindi postpositions and conjunctions that come before what they are about ("ki", "matlab", "aur").
 */
const CONTINUERS: ReadonlySet<string> = new Set(
  `and but so because or the a an of to in on at for with from by is are was were like then if when which that
what why how um uh umm uhh er erm hmm basically means mean actually also just very
aur ya ki ke ka ko se mein me pe par toh to lekin magar kyunki kyuki matlab yaani jaise agar jab ki wo woh ye yeh
और या की के का को से में पे पर तो लेकिन क्योंकि मतलब जैसे अगर जब कि`
    .split(/\s+/)
    .map(normWord)
    .filter(Boolean),
);

/**
 * Wait this long after the student's last words before answering (ms). Shortened 2026-12-12 (from 900, 1200, 1600 and
 * 2600) when Rewise began asking for its reply before the wait is over (PREFETCH_MS): the wait now holds back only
 * the voice, and words heard before it is over still take the turn back.
 */
export const TURN_END_MS = { question: 700, complete: 1000, short: 1300, trailing: 2200 } as const;

/**
 * Rewise asks for its reply this long after the student's last words, while it still waits to be sure they have
 * finished (TURN_END_MS), so the reply is being written during the wait; it is spoken only once the wait is over, and
 * thrown away if they say more. After a word that promises more, it asks PREFETCH_LEAD_MS before the wait ends.
 */
export const PREFETCH_MS = 300;
export const PREFETCH_LEAD_MS = 1500;

/** When to ask for the reply to a turn that ends after `wait` ms. */
export const prefetchDelay = (wait: number): number => Math.max(PREFETCH_MS, wait - PREFETCH_LEAD_MS);

/**
 * How long after the student's last words to take it that they have finished: shortest after a question mark,
 * longest when they stopped on a word that promises more ("so the chlorophyll is, matlab..."), and a little longer
 * for a very short start ("so").
 */
export function turnEndDelay(text: string): number {
  const trimmed = text.trim();
  const words = talkWords(trimmed);
  const last = words.at(-1);
  if (!last) return TURN_END_MS.complete;
  // The recogniser writes "?" for a question's intonation: "...but why?" is finished, though "why" alone may not be.
  if (/[?？]$/.test(trimmed)) return TURN_END_MS.question;
  if (CONTINUERS.has(last) || /[,…-]$/.test(trimmed)) return TURN_END_MS.trailing;
  if (words.length < 3) return TURN_END_MS.short;
  return TURN_END_MS.complete;
}
