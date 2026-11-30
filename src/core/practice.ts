/**
 * Checking practice answers on the phone: fill-in-the-blank answers that match the expected word, and the bundled
 * sample report's written answers (the sample never reaches the network). Written answers in a real session are
 * graded by the server (POST /api/practice/check).
 */
import type { PracticeCheckResponse } from "@shared/api";

const STOP = new Set(["a", "an", "the", "of", "to", "in", "is", "are", "and", "it", "its", "by", "for", "on", "with", "that", "this", "as", "only", "which", "they", "their", "from", "has", "have", "was", "were", "not", "but", "because"]);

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
