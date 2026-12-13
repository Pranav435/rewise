import {
  DOUBT_CUES,
  DOUBT_CUE_EARLIER,
  DOUBT_CUE_EXCLUSIONS,
  DOUBT_CUE_NEGATIONS,
  DOUBT_CUE_OTHERS,
  DOUBT_CUE_RESOLVED,
  DOUBT_CUE_STOPS,
  DOUBT_NEGATIONS,
  DOUBT_QUESTION_WORDS,
  DOUBT_SOFT_TRIGGERS,
  DOUBT_TRIGGERS,
  type DetectParkedDoubts,
  type ParkedDoubt,
} from "@shared/doubt";
import type { Segment } from "@shared/segment";

/** Minimum words of question content after a trigger. */
const MIN_QUESTION_WORDS = 2;

/** Minimum words in the question next to a natural-language cue, question word included. */
const MIN_CUE_QUESTION_WORDS = 3;

/** How far back from an "unsure" cue its question word may be, in words. */
const MAX_LOOKBACK = 12;

/** Words an "unsure" cue may have after it and still end its sentence ("pata nahi yaar", "புரியல எனக்கு"). */
const MAX_TRAILING = 2;

/** Words an "unsure" cue may have before it when the question is the sentence before ("Honestly, I don't know."). */
const MAX_LEADING = 2;

/**
 * Past-tense forms ("doubt tha") mean the doubt is already resolved. Extra to the
 * contract's list; only ever suppresses a parked doubt (conservative).
 */
// "doubt the"/"doubts the" deliberately excluded: they collide with English "Doubt: the …".
const EXTRA_NEGATIONS = ["doubt tha", "doubt thi"];

interface Token {
  norm: string;
  start: number;
  end: number;
}

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’‘][\p{L}\p{M}\p{N}]+)*/gu;

const tokenise = (text: string): Token[] =>
  Array.from(text.matchAll(WORD), (m) => ({
    norm: m[0].normalize("NFC").toLowerCase().replace(/['’‘]/g, ""),
    start: m.index,
    end: m.index + m[0].length,
  }));

const phraseTokens = (phrase: string): string[] => tokenise(phrase).map((t) => t.norm);

const TRIGGERS = new Set<string>(DOUBT_TRIGGERS.map((t) => t.normalize("NFC").toLowerCase()));
const NEGATION_PHRASES = [...DOUBT_NEGATIONS, ...EXTRA_NEGATIONS].map(phraseTokens);

/** True when one of `phrases` covers token `at`. */
const covers = (phrases: readonly string[][], tokens: readonly Token[], at: number): boolean =>
  phrases.some((phrase) => {
    for (let offset = 0; offset < phrase.length; offset++) {
      if (phrase[offset] !== tokens[at]?.norm) continue;
      const from = at - offset;
      if (from < 0) continue;
      if (phrase.every((w, i) => tokens[from + i]?.norm === w)) return true;
    }
    return false;
  });

const isNegated = (tokens: Token[], at: number): boolean => covers(NEGATION_PHRASES, tokens, at);

// ------------------------------------------------------------------ segments with sentence and clause breaks

interface Seg {
  text: string;
  tokens: Token[];
  /** A sentence ends after token i (., ?, !, ।, …). */
  sentenceEnd: boolean[];
  /** A clause ends after token i (a comma, semicolon, colon or dash, or a sentence end). */
  clauseEnd: boolean[];
  /** A question mark follows token i. */
  asked: boolean[];
}

const SENTENCE_MARK = /[.?!।॥…？]/;
const CLAUSE_MARK = /[,;:—–،]/;
const QUESTION_MARK = /[?？]/;
const DIGIT = /^\p{N}+$/u;

function readSegment(text: string): Seg {
  const tokens = tokenise(text);
  const sentenceEnd: boolean[] = [];
  const clauseEnd: boolean[] = [];
  const asked: boolean[] = [];
  tokens.forEach((token, i) => {
    const next = tokens[i + 1];
    const gap = text.slice(token.end, next?.start ?? text.length);
    // "9.8" is one number, not two sentences.
    const decimal = gap === "." && next !== undefined && DIGIT.test(token.norm) && DIGIT.test(next.norm);
    const ends = !decimal && SENTENCE_MARK.test(gap);
    sentenceEnd.push(ends);
    clauseEnd.push(ends || CLAUSE_MARK.test(gap));
    asked.push(QUESTION_MARK.test(gap));
  });
  return { text, tokens, sentenceEnd, clauseEnd, asked };
}

/** Index one past the last token of the sentence that holds token `at`. */
const sentenceStop = (seg: Seg, at: number): number => {
  let i = at;
  while (i < seg.tokens.length && !seg.sentenceEnd[i]) i++;
  return Math.min(i + 1, seg.tokens.length);
};

/** Index of the first token of the sentence that holds token `at`. */
const sentenceStart = (seg: Seg, at: number): number => {
  let i = at;
  while (i > 0 && !seg.sentenceEnd[i - 1]) i--;
  return i;
};

/** Original text of tokens [from, to), with the punctuation right after the last one ("?" of a question). */
function spanText(seg: Seg, from: number, to: number): string {
  const first = seg.tokens[from];
  const last = seg.tokens[to - 1];
  if (!first || !last) return "";
  const after = seg.text.slice(last.end, seg.tokens[to]?.start ?? seg.text.length);
  const punctuation = /^[^\p{L}\p{M}\p{N}\s,;:—–،]*/u.exec(after)?.[0] ?? "";
  return seg.text.slice(first.start, last.end + punctuation.length).trim();
}

// ------------------------------------------------------------------ phrase patterns

/** One word slot of a cue: any of `words`; `optional` slots may be left out. */
interface Slot {
  words: ReadonlySet<string>;
  optional: boolean;
}

type CueKind = keyof typeof DOUBT_CUES;

interface Cue {
  kind: CueKind;
  slots: Slot[];
}

const norm = (word: string): string => word.normalize("NFC").toLowerCase();

function compileCue(kind: CueKind, pattern: string): Cue {
  const slots = pattern
    .trim()
    .split(/\s+/)
    .map((slot) => {
      const optional = slot.endsWith("?");
      const words = (optional ? slot.slice(0, -1) : slot).split("/").map(norm);
      return { words: new Set(words), optional };
    });
  if (slots[0]?.optional !== false) throw new Error(`doubt cue "${pattern}" must start with a required word`);
  return { kind, slots };
}

/** End index (exclusive) of `cue` matched at token `at`, or -1. Optional words are taken when they fit. */
function matchCue(cue: Cue, tokens: readonly Token[], at: number): number {
  const step = (slot: number, i: number): number => {
    const s = cue.slots[slot];
    if (!s) return i;
    if (i < tokens.length && s.words.has(tokens[i]!.norm)) {
      const taken = step(slot + 1, i + 1);
      if (taken >= 0) return taken;
    }
    return s.optional ? step(slot + 1, i) : -1;
  };
  return step(0, at);
}

/** Cues indexed by every word their first slot accepts. */
const CUES_BY_FIRST_WORD = new Map<string, Cue[]>();
for (const kind of Object.keys(DOUBT_CUES) as CueKind[]) {
  for (const pattern of DOUBT_CUES[kind]) {
    const cue = compileCue(kind, pattern);
    for (const word of cue.slots[0]!.words) {
      const list = CUES_BY_FIRST_WORD.get(word) ?? [];
      list.push(cue);
      CUES_BY_FIRST_WORD.set(word, list);
    }
  }
}

const QUESTION_WORDS = new Set<string>(DOUBT_QUESTION_WORDS.map(norm));
const OTHERS = new Set<string>(DOUBT_CUE_OTHERS.map(norm));
const EARLIER = new Set<string>(DOUBT_CUE_EARLIER.map(norm));
const STOPS = DOUBT_CUE_STOPS.map(phraseTokens);
const CUE_NEGATIONS = DOUBT_CUE_NEGATIONS.map(phraseTokens);
const EXCLUSIONS = DOUBT_CUE_EXCLUSIONS.map(phraseTokens);
const RESOLVED = DOUBT_CUE_RESOLVED.map(phraseTokens);

/** True when `phrase` starts at token `at`. */
const startsAt = (phrase: readonly string[], tokens: readonly Token[], at: number): boolean =>
  phrase.every((w, i) => tokens[at + i]?.norm === w);

/** True when one of `phrases` lies wholly inside tokens [from, to). */
const containsPhrase = (phrases: readonly string[][], tokens: readonly Token[], from: number, to: number): boolean => {
  for (let i = from; i < to; i++) {
    if (phrases.some((p) => i + p.length <= to && startsAt(p, tokens, i))) return true;
  }
  return false;
};

// ------------------------------------------------------------------ detection

/** A doubt being built: where it starts (segment, token), and its quote. */
interface Found extends ParkedDoubt {
  seg: number;
  at: number;
}

/** Tokens already inside a parked doubt, as "segment:token". */
type Claimed = Set<string>;
const key = (seg: number, i: number) => `${seg}:${i}`;
const claim = (claimed: Claimed, seg: number, from: number, to: number) => {
  for (let i = from; i < to; i++) claimed.add(key(seg, i));
};

const SOFT_TRIGGERS = new Set<string>(DOUBT_SOFT_TRIGGERS.map(norm));

/** A soft trigger ("Down." for a lone "Doubt.") at token `at`: the segment's first word, alone or cut off by punctuation. */
const softTriggerAt = (seg: Seg, at: number): boolean =>
  at === 0 && SOFT_TRIGGERS.has(seg.tokens[0]?.norm ?? "") && (seg.tokens.length === 1 || seg.clauseEnd[0] === true);

/** True when tokens [from, to) of `seg` hold a question word or a question mark. */
const asksIn = (seg: Seg, from: number, to: number): boolean => {
  for (let i = from; i < to; i++) if (QUESTION_WORDS.has(seg.tokens[i]!.norm) || seg.asked[i]) return true;
  return false;
};

/** Rule 1: the trigger word (and a soft trigger, before a question). */
function triggerDoubts(segments: readonly Segment[], segs: readonly Seg[], claimed: Claimed): Found[] {
  const found: Found[] = [];
  segs.forEach((seg, index) => {
    const segment = segments[index]!;
    const { tokens } = seg;
    tokens.forEach((token, at) => {
      const soft = !TRIGGERS.has(token.norm) && softTriggerAt(seg, at);
      if ((!TRIGGERS.has(token.norm) && !soft) || isNegated(tokens, at)) return;
      let next = at + 1;
      while (next < tokens.length && !TRIGGERS.has(tokens[next]!.norm)) next++;
      const sameSegmentWords = next - at - 1;
      const cutAtNextTrigger = next < tokens.length;
      const quoteEnd = cutAtNextTrigger ? tokens[next]!.start : segment.text.length;
      const sameSegment = segment.text.slice(token.start, quoteEnd).trim();
      if (sameSegmentWords >= MIN_QUESTION_WORDS) {
        if (soft && !asksIn(seg, at + 1, next)) return;
        found.push({ segmentId: segment.id, quote: sameSegment, seg: index, at });
        claim(claimed, index, at, next);
        return;
      }
      if (cutAtNextTrigger) return;
      const following = segments[index + 1];
      if (!following) return;
      const followingWords = segs[index + 1]!.tokens.length;
      if (sameSegmentWords + followingWords < MIN_QUESTION_WORDS) return;
      if (soft && !asksIn(seg, at + 1, tokens.length) && !asksIn(segs[index + 1]!, 0, followingWords)) return;
      found.push({ segmentId: segment.id, quote: `${sameSegment} ${following.text.trim()}`, seg: index, at });
      claim(claimed, index, at, tokens.length);
      claim(claimed, index + 1, 0, followingWords);
    });
  });
  return found;
}

/** A run of tokens [from, to) in one segment. */
interface Run {
  seg: number;
  from: number;
  to: number;
}

const runLength = (runs: readonly Run[]) => runs.reduce((n, r) => n + r.to - r.from, 0);

interface Context {
  segments: readonly Segment[];
  segs: readonly Seg[];
  claimed: Claimed;
}

/** True when a run holds a question: enough words, a question word or a question mark, nothing excluded. */
function isQuestion(ctx: Context, runs: readonly Run[]): boolean {
  if (runLength(runs) < MIN_CUE_QUESTION_WORDS) return false;
  return runs.some(({ seg, from, to }) => {
    const s = ctx.segs[seg]!;
    for (let i = from; i < to; i++) if (QUESTION_WORDS.has(s.tokens[i]!.norm)) return true;
    return to > from && s.asked[to - 1] === true;
  });
}

/** True when token i of segment `seg` may join a cue's question: not in another doubt, not a trigger. */
const free = (ctx: Context, seg: number, i: number) =>
  !ctx.claimed.has(key(seg, i)) && !TRIGGERS.has(ctx.segs[seg]!.tokens[i]!.norm);

/** End index (exclusive) of the longest cue starting at token `at`, or -1. */
function cueEnd(tokens: readonly Token[], at: number): number {
  let best = -1;
  for (const cue of CUES_BY_FIRST_WORD.get(tokens[at]?.norm ?? "") ?? []) best = Math.max(best, matchCue(cue, tokens, at));
  return best > at ? best : -1;
}

/**
 * Tokens from `from` to the end of the sentence, or of the clause for an "unsure" cue (so "pata nahi kya hua, Gandhi
 * ji ne ..." is not a question), stopping at a stop phrase, a trigger, another doubt or another cue.
 */
function forwardRun(ctx: Context, seg: number, from: number, bound: "sentence" | "clause"): Run {
  const s = ctx.segs[seg]!;
  const ends = bound === "clause" ? s.clauseEnd : s.sentenceEnd;
  let to = from;
  while (to < s.tokens.length) {
    if (!free(ctx, seg, to) || STOPS.some((p) => startsAt(p, s.tokens, to)) || cueEnd(s.tokens, to) > 0) break;
    to++;
    if (ends[to - 1]) break;
  }
  return { seg, from, to };
}

/**
 * The question after a cue that ends at token `end` of segment `seg`, or null. "announce": the rest of the cue's
 * sentence, else the next sentence. "unsure": the rest of the cue's clause, else the next clause when a comma comes
 * right after the cue ("pata nahi, X kaise hota hai"), never past the sentence. A sentence (or for "unsure", a clause)
 * left open at the end of a segment may go on in the next one, as with a trigger.
 */
function questionAfter(ctx: Context, kind: CueKind, seg: number, end: number): Run[] | null {
  const s = ctx.segs[seg]!;
  const n = s.tokens.length;
  const bound = kind === "announce" ? "sentence" : "clause";
  const marks = kind === "announce" ? s.sentenceEnd : s.clauseEnd;
  const runs: Run[] = [];
  let pos = end;
  if (pos < n && !marks[pos - 1]) {
    const rest = forwardRun(ctx, seg, pos, bound);
    if (isQuestion(ctx, [rest])) return [rest];
    // Cut by a stop phrase, a trigger, another doubt or another cue: its question, if any, was too short.
    if (rest.to < n && !marks[rest.to - 1]) return null;
    runs.push(rest);
    pos = rest.to;
  }
  const open = !marks[pos - 1];
  if (pos < n) {
    // The cue's sentence (clause) is over. "announce" reads the next sentence; "unsure" the next clause, when the
    // cue is right before a comma and the sentence goes on.
    if (kind === "unsure" && (runs.length > 0 || s.sentenceEnd[pos - 1])) return null;
    const next = forwardRun(ctx, seg, pos, bound);
    return isQuestion(ctx, [next]) ? [...runs, next] : null;
  }
  const following = ctx.segs[seg + 1];
  if (!following || following.tokens.length === 0 || (kind === "unsure" && !open)) return null;
  const next = forwardRun(ctx, seg + 1, 0, bound);
  const all = [...runs, next];
  return isQuestion(ctx, all) ? all : null;
}

/**
 * The question before an "unsure" cue at tokens [at, end) of segment `seg`, or null. The cue must end its sentence
 * (at most MAX_TRAILING words after it). The question is either earlier in the same sentence, from the start of the
 * clause holding its nearest question word, or the sentence just before, when that ends in "?".
 */
function questionBefore(ctx: Context, seg: number, at: number, end: number): { runs: Run[]; tail: Run } | null {
  const s = ctx.segs[seg]!;
  const stop = end < s.tokens.length && !s.sentenceEnd[end - 1] ? sentenceStop(s, end) : end;
  if (stop - end > MAX_TRAILING) return null;
  for (let i = end; i < stop; i++) if (!free(ctx, seg, i)) return null;

  // Earlier in the same sentence: "X kyun hota hai, pata nahi".
  const first = sentenceStart(s, at);
  for (let i = at - 1; i >= Math.max(first, at - MAX_LOOKBACK); i--) {
    if (!free(ctx, seg, i) || STOPS.some((p) => startsAt(p, s.tokens, i))) break;
    if (!QUESTION_WORDS.has(s.tokens[i]!.norm)) continue;
    let from = i;
    while (from > first && !s.clauseEnd[from - 1] && free(ctx, seg, from - 1)) from--;
    const run: Run = { seg, from, to: at };
    return isQuestion(ctx, [run]) ? { runs: [run], tail: { seg, from: at, to: stop } } : null;
  }

  // The sentence just before, when it is a question: "Why is the sky blue? I don't know."
  if (at - first > MAX_LEADING) return null;
  for (let i = first; i < at; i++) if (!free(ctx, seg, i)) return null;
  let prevSeg = seg;
  let prevEnd = first; // exclusive
  if (prevEnd === 0) {
    prevSeg = seg - 1;
    const p = ctx.segs[prevSeg];
    if (!p || p.tokens.length === 0) return null;
    prevEnd = p.tokens.length;
  }
  const p = ctx.segs[prevSeg]!;
  if (!p.asked[prevEnd - 1]) return null;
  const prevStart = sentenceStart(p, prevEnd - 1);
  for (let i = prevStart; i < prevEnd; i++) if (!free(ctx, prevSeg, i)) return null;
  const run: Run = { seg: prevSeg, from: prevStart, to: prevEnd };
  return isQuestion(ctx, [run]) ? { runs: [run], tail: { seg, from: first, to: stop } } : null;
}

/** Original text of consecutive runs, joined with one space across segments. */
function runsText(ctx: Context, runs: readonly Run[]): string {
  const bySeg: Run[] = [];
  for (const r of runs) {
    if (r.to <= r.from) continue;
    const last = bySeg.at(-1);
    if (last && last.seg === r.seg && last.to >= r.from) last.to = Math.max(last.to, r.to);
    else bySeg.push({ ...r });
  }
  return bySeg.map((r) => spanText(ctx.segs[r.seg]!, r.from, r.to)).join(" ");
}

/** Rule 2: natural language. */
function cueDoubts(ctx: Context): Found[] {
  const found: Found[] = [];
  ctx.segs.forEach((s, seg) => {
    const { tokens } = s;
    for (let at = 0; at < tokens.length; at++) {
      const candidates = CUES_BY_FIRST_WORD.get(tokens[at]!.norm);
      if (!candidates || !free(ctx, seg, at)) continue;
      // The longest cue that matches here.
      let best: { cue: Cue; end: number } | null = null;
      for (const cue of candidates) {
        const end = matchCue(cue, tokens, at);
        if (end > at && (!best || end > best.end)) best = { cue, end };
      }
      if (!best) continue;
      const { cue, end } = best;
      let cueFree = true;
      for (let i = at; i < end; i++) cueFree &&= free(ctx, seg, i);
      if (!cueFree) continue;
      if (Array.from({ length: end - at }, (_, k) => at + k).some((i) => covers(CUE_NEGATIONS, tokens, i))) continue;
      if ([at - 1, at - 2].some((i) => i >= 0 && OTHERS.has(tokens[i]!.norm))) continue;
      if ([at - 1, at - 2, at - 3].some((i) => i >= 0 && EARLIER.has(tokens[i]!.norm))) continue;
      if (containsPhrase(RESOLVED, tokens, end, tokens.length)) continue;

      // An "unsure" cue that ends its segment looks back first, so a question it spills into stays the next one's.
      const cueRun: Run = { seg, from: at, to: end };
      const before = (): Run[] | null => {
        const found = cue.kind === "unsure" ? questionBefore(ctx, seg, at, end) : null;
        return found ? [...found.runs, found.tail] : null;
      };
      const after = (): Run[] | null => {
        const found = questionAfter(ctx, cue.kind, seg, end);
        return found ? [cueRun, ...found] : null;
      };
      const runs = end >= tokens.length ? (before() ?? after()) : (after() ?? before());
      if (!runs) continue;
      // Exclusions may straddle the cue and its question ("pata nahi kya kya"): check each segment's whole span.
      const excluded = [...new Set(runs.map((r) => r.seg))].some((i) => {
        const mine = runs.filter((r) => r.seg === i);
        const lo = Math.min(...mine.map((r) => r.from));
        const hi = Math.max(...mine.map((r) => r.to));
        return containsPhrase(EXCLUSIONS, ctx.segs[i]!.tokens, lo, hi);
      });
      if (excluded) continue;

      const startRun = runs[0]!;
      found.push({
        segmentId: ctx.segments[startRun.seg]!.id,
        quote: runsText(ctx, runs),
        seg: startRun.seg,
        at: startRun.from,
      });
      for (const r of runs) claim(ctx.claimed, r.seg, r.from, r.to);
      at = end - 1;
    }
  });
  return found;
}

export const detectParkedDoubts: DetectParkedDoubts = (segments: readonly Segment[]) => {
  const segs = segments.map((s) => readSegment(s.text));
  const claimed: Claimed = new Set();
  const found = [...triggerDoubts(segments, segs, claimed), ...cueDoubts({ segments, segs, claimed })];
  found.sort((a, b) => a.seg - b.seg || a.at - b.at);
  return found.map(({ segmentId, quote }) => ({ segmentId, quote }));
};

export function countParkedDoubts(segments: readonly Segment[]): number {
  return detectParkedDoubts(segments).length;
}
