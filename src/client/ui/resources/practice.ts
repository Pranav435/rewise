import type { PracticeType } from "@shared/api";

export interface PracticeItem {
  type: PracticeType;
  question: string;
  /** Multiple choice only: the options' text, without their letters. */
  options: string[];
  /** Multiple choice: the right option's index as a string ("1" for B); true/false: "true" or "false"; otherwise the model answer. */
  answer: string;
  /** One sentence on why the answer is right; may be empty. */
  why: string;
  /** Short and long answers: the words a right answer must contain ("chlorophyll; light / sunlight"); may be empty. */
  keyWords: string;
}

export const PRACTICE_TYPE_LABELS: Record<PracticeType, string> = {
  mcq: "Multiple choice",
  "true-false": "True or false",
  "fill-blank": "Fill in the blank",
  short: "Short answer",
  long: "Long answer",
};

const DEVANAGARI_DIGITS = "०१२३४५६७८९";

/** Lowercases nothing; strips markdown emphasis and maps Devanagari digits to ASCII. */
function clean(raw: string): string {
  return raw
    .replace(/\*\*|(?<!_)__(?!_)/g, "")
    .replace(/^#+\s*/, "")
    .replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)))
    .trim();
}

const QUESTION = /^(?:Q|प्रश्न)?\s*(\d+)\s*[.):]\s*(.*)$/i;
const ANSWER = /^(?:answer|ans|उत्तर)\s*[:.\-–]\s*(.*)$/i;
const WHY = /^(?:why|explanation|reason)\s*[:.\-–]\s*(.*)$/i;
const KEYS = /^(?:key\s*words?|key\s*terms?)\s*[:.\-–]\s*(.*)$/i;
const OPTION = /^\(?([A-Fa-f])\s*[).:]\s+(.*)$/;
const TAG = /^\[\s*(MCQ|MULTIPLE[ -]CHOICE|TRUE[ -/]?(?:OR[ -])?FALSE|T\/F|FILL(?:[ -]IN[ -]THE[ -]BLANK)?|SHORT(?:[ -]ANSWER)?|LONG(?:[ -]ANSWER)?)\s*\]\s*/i;

function typeOfTag(tag: string): PracticeType {
  const t = tag.toUpperCase();
  if (t.startsWith("MCQ") || t.startsWith("MULTIPLE")) return "mcq";
  if (t.startsWith("TRUE") || t === "T/F") return "true-false";
  if (t.startsWith("FILL")) return "fill-blank";
  if (t.startsWith("LONG")) return "long";
  return "short";
}

interface Draft {
  type: PracticeType;
  q: string[];
  options: string[];
  a: string[] | null;
  why: string[] | null;
  keys: string | null;
}

/** Turns a parsed draft into an item, or downgrades a malformed choice question to a short answer. */
function finish(d: Draft): PracticeItem {
  const question = d.q.join(" ").trim();
  const answer = (d.a ?? []).join(" ").trim();
  const why = (d.why ?? []).join(" ").trim();
  const keyWords = d.type === "short" || d.type === "long" ? (d.keys ?? "").trim() : "";
  if (d.type === "mcq") {
    const letter = /^\(?([A-Fa-f])\b/.exec(answer)?.[1];
    const said = answer.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const index = letter
      ? letter.toUpperCase().charCodeAt(0) - 65
      : d.options.findIndex((o) => o.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() === said);
    if (d.options.length >= 2 && index >= 0 && index < d.options.length) {
      return { type: "mcq", question, options: d.options, answer: String(index), why, keyWords };
    }
    const shown = index >= 0 && d.options[index] ? d.options[index]! : answer;
    return { type: "short", question, options: [], answer: shown, why, keyWords };
  }
  if (d.type === "true-false") {
    const tf = /^(true|false)\b/i.exec(answer)?.[1]?.toLowerCase();
    if (tf) return { type: "true-false", question, options: [], answer: tf, why, keyWords };
    return { type: "short", question, options: [], answer, why, keyWords };
  }
  return { type: d.type, question, options: [], answer, why, keyWords };
}

/**
 * Parses the practice text: "1. [MCQ] question", options "A) ...", "Answer: ...", "Why: ..." (see the practice prompt in
 * src/server/analysis/prompts.ts). Untagged questions are short answers, as older practice text was. Tolerates "Q1.",
 * "**1.**", "1)", Devanagari digits, "Ans:", "उत्तर:". Numbering must run 1, 2, 3...; otherwise returns null so the
 * caller can fall back to plain text.
 */
export function parsePractice(text: string): PracticeItem[] | null {
  const items: Draft[] = [];
  for (const raw of text.split("\n")) {
    const line = clean(raw);
    if (!line) continue;
    const cur = items[items.length - 1];
    const a = ANSWER.exec(line);
    const k = a ? null : KEYS.exec(line);
    const w = a || k ? null : WHY.exec(line);
    const opt = a || k || w || !cur || cur.type !== "mcq" || cur.a ? null : OPTION.exec(line);
    const q = a || k || w || opt ? null : QUESTION.exec(line);
    if (q) {
      if (Number(q[1]) !== items.length + 1) return null;
      const tag = TAG.exec(q[2]!);
      items.push({ type: tag ? typeOfTag(tag[1]!) : "short", q: [tag ? q[2]!.slice(tag[0].length) : q[2]!], options: [], a: null, why: null, keys: null });
    } else if (a && cur && !cur.a) cur.a = [a[1]!];
    else if (k && cur && cur.a && cur.keys === null) cur.keys = k[1]!;
    else if (w && cur && cur.a && !cur.why) cur.why = [w[1]!];
    else if (opt && cur) cur.options.push(opt[2]!.trim());
    else if (cur) (cur.why ?? cur.a ?? (cur.options.length ? null : cur.q))?.push(line);
    else return null;
  }
  const parsed = items.map(finish);
  if (parsed.length === 0 || parsed.some((p) => !p.question || !p.answer)) return null;
  return parsed;
}

/** Keeps only the types the student asked for, unless none of them came back. */
export function onlyTypes(items: PracticeItem[], types: readonly PracticeType[] | null): PracticeItem[] {
  if (!types?.length) return items;
  const kept = items.filter((i) => types.includes(i.type));
  return kept.length ? kept : items;
}

/** Hides "Answer"/"Why" lines (and their continuation) so answers are not shown before the student tries. */
export function questionsOnly(text: string): string {
  const out: string[] = [];
  let inAnswer = false;
  for (const raw of text.split("\n")) {
    const line = clean(raw);
    if (ANSWER.test(line)) inAnswer = true;
    else if (QUESTION.test(line)) inAnswer = false;
    if (!inAnswer) out.push(raw.replace(TAG, "").replace(/^(\s*\d+\s*[.):]\s*)\[[^\]]*\]\s*/, "$1"));
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
