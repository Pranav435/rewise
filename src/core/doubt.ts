import { DOUBT_NEGATIONS, DOUBT_TRIGGERS, type DetectParkedDoubts, type ParkedDoubt } from "@shared/doubt";
import type { Segment } from "@shared/segment";

/** Minimum words of question content after a trigger. */
const MIN_QUESTION_WORDS = 2;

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
    norm: m[0].toLowerCase().replace(/['’‘]/g, ""),
    start: m.index,
    end: m.index + m[0].length,
  }));

const phraseTokens = (phrase: string): string[] => tokenise(phrase).map((t) => t.norm);

const TRIGGERS = new Set<string>(DOUBT_TRIGGERS.map((t) => t.toLowerCase()));
const NEGATION_PHRASES = [...DOUBT_NEGATIONS, ...EXTRA_NEGATIONS].map(phraseTokens);

const isNegated = (tokens: Token[], at: number): boolean =>
  NEGATION_PHRASES.some((phrase) => {
    for (let offset = 0; offset < phrase.length; offset++) {
      if (phrase[offset] !== tokens[at]?.norm) continue;
      const from = at - offset;
      if (from < 0) continue;
      if (phrase.every((w, i) => tokens[from + i]?.norm === w)) return true;
    }
    return false;
  });

export const detectParkedDoubts: DetectParkedDoubts = (segments: readonly Segment[]) => {
  const doubts: ParkedDoubt[] = [];
  segments.forEach((segment, index) => {
    const tokens = tokenise(segment.text);
    tokens.forEach((token, at) => {
      if (!TRIGGERS.has(token.norm) || isNegated(tokens, at)) return;
      let next = at + 1;
      while (next < tokens.length && !TRIGGERS.has(tokens[next]!.norm)) next++;
      const sameSegmentWords = next - at - 1;
      const cutAtNextTrigger = next < tokens.length;
      const quoteEnd = cutAtNextTrigger ? tokens[next]!.start : segment.text.length;
      const sameSegment = segment.text.slice(token.start, quoteEnd).trim();
      if (sameSegmentWords >= MIN_QUESTION_WORDS) {
        doubts.push({ segmentId: segment.id, quote: sameSegment });
        return;
      }
      if (cutAtNextTrigger) return;
      const following = segments[index + 1];
      if (!following) return;
      const followingWords = tokenise(following.text).length;
      if (sameSegmentWords + followingWords < MIN_QUESTION_WORDS) return;
      doubts.push({ segmentId: segment.id, quote: `${sameSegment} ${following.text.trim()}` });
    });
  });
  return doubts;
};

export function countParkedDoubts(segments: readonly Segment[]): number {
  return detectParkedDoubts(segments).length;
}
