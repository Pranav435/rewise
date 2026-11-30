/**
 * Checking practice answers on the phone: fill-in-the-blank answers that match the expected word, and the bundled
 * sample report's written answers (the sample never reaches the network). Written answers in a real session are
 * graded by the server (POST /api/practice/check).
 */
import type { PracticeCheckResponse } from "@shared/api";

const STOP = new Set(["a", "an", "the", "of", "to", "in", "is", "are", "and", "it", "its", "by", "for", "on", "with", "that", "this", "as", "only", "which", "they", "their", "from", "has", "have", "was", "were", "not", "but", "because", "through", "into", "about", "then", "so", "also", "very"]);

/** Lowercase letters and digits only, with articles dropped: "The Chlorophyll." and "chlorophyll" are the same. */
export function normaliseAnswer(text: string): string {
  return (text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [])
    .filter((w) => w !== "a" && w !== "an" && w !== "the")
    .join(" ");
}

/** True when the student's word matches any of the accepted wordings ("carbon dioxide / CO2"). */
export function blankMatches(answer: string, expected: string): boolean {
  const got = normaliseAnswer(answer);
  if (!got) return false;
  return expected
    .split(/\s*\/\s*|\s+or\s+/i)
    .map(normaliseAnswer)
    .some((want) => want && (want === got || want.replace(/s$/, "") === got.replace(/s$/, "")));
}

const contentWords = (text: string): Set<string> =>
  new Set(normaliseAnswer(text).split(" ").filter((w) => w.length > 2 && !STOP.has(w)));

/** A rough check by shared content words, for the sample report: no model, so it points to the model answer. */
export function overlapCheck(answer: string, modelAnswer: string): PracticeCheckResponse {
  const want = contentWords(modelAnswer);
  const got = contentWords(answer);
  const hit = [...want].filter((w) => got.has(w) || got.has(w.replace(/s$/, ""))).length;
  // A long model answer has more words than a good short answer needs: five of them are enough.
  const share = want.size ? hit / Math.min(want.size, 5) : 0;
  if (share >= 0.6) return { verdict: "correct", feedback: "That has the main ideas of the model answer." };
  if (share >= 0.3) return { verdict: "partly", feedback: "Part of it is there. Compare with the model answer to see what is missing." };
  return { verdict: "wrong", feedback: "That misses the main idea. Read the model answer and try saying it in your own words." };
}

/** Words that can flip a sentence's meaning: an answer with one only counts as right on the phone when the model answer has one too. */
const NEGATION = new Set(["not", "no", "never", "none", "nothing", "neither", "nor", "cannot", "cant", "dont", "doesnt", "isnt", "arent", "wasnt", "werent", "wont", "didnt", "nahi", "nahin", "nhi", "mat"]);

/** Words for matching: normalised, apostrophes joined ("doesn't" is "doesnt"), plurals folded ("stomata", "leaves" stay; "cells" is "cell"). */
function stems(text: string): string[] {
  return normaliseAnswer(text.replace(/['’]/g, ""))
    .split(" ")
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

const negated = (words: readonly string[]): boolean => words.some((w) => NEGATION.has(w));

/** True when `phrase` appears in `words` as whole words, in order. */
function hasPhrase(words: readonly string[], phrase: readonly string[]): boolean {
  if (!phrase.length) return false;
  for (let i = 0; i + phrase.length <= words.length; i++) {
    if (phrase.every((p, j) => words[i + j] === p)) return true;
  }
  return false;
}

/**
 * True when the phone can mark a written answer right without asking Rewise: it has every key word (any of each one's
 * wordings: "chlorophyll; light / sunlight"), or, with no key words, every content word of a model answer of at most
 * four. An answer with a "not" the model answer lacks, or one far longer than the model answer (a list of guesses),
 * is left to Rewise. Never says wrong: anything it cannot confirm is checked by Rewise.
 */
export function writtenRight(answer: string, modelAnswer: string, keyWords: string): boolean {
  const words = stems(answer);
  const model = stems(modelAnswer);
  if (!words.length) return false;
  if (negated(words) && !negated(model)) return false;
  if (words.length > model.length * 2 + 6) return false;
  const groups = keyWords
    .split(";")
    .map((g) => g.split(/\s+\/\s+|\s*\/\s*/).map(stems).filter((alt) => alt.length))
    .filter((g) => g.length);
  if (groups.length) return groups.every((alts) => alts.some((alt) => hasPhrase(words, alt)));
  const content = [...new Set(model.filter((w) => w.length > 2 && !STOP.has(w)))];
  return content.length > 0 && content.length <= 4 && content.every((w) => words.includes(w));
}
