export interface PracticeItem {
  question: string;
  answer: string;
}

const DEVANAGARI_DIGITS = "०१२३४५६७८९";

/** Lowercases nothing; strips markdown emphasis and maps Devanagari digits to ASCII. */
function clean(raw: string): string {
  return raw
    .replace(/\*\*|__/g, "")
    .replace(/^#+\s*/, "")
    .replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)))
    .trim();
}

const QUESTION = /^(?:Q|प्रश्न)?\s*(\d+)\s*[.):]\s*(.*)$/i;
const ANSWER = /^(?:answer|ans|उत्तर)\s*[:.\-–]\s*(.*)$/i;

/**
 * Parses "1. question" / "Answer: ..." text (tolerates "Q1.", "**1.**", "1)", "1.Text", Devanagari
 * digits, "Ans:", "उत्तर:"). Numbering must run 1, 2, 3...; otherwise returns null so the caller can
 * fall back to plain text.
 */
export function parsePractice(text: string): PracticeItem[] | null {
  const items: Array<{ q: string[]; a: string[] | null }> = [];
  for (const raw of text.split("\n")) {
    const line = clean(raw);
    if (!line) continue;
    const a = ANSWER.exec(line);
    const q = a ? null : QUESTION.exec(line);
    const cur = items[items.length - 1];
    if (q) {
      if (Number(q[1]) !== items.length + 1) return null;
      items.push({ q: [q[2]!], a: null });
    } else if (a && cur && !cur.a) cur.a = [a[1]!];
    else if (cur) (cur.a ?? cur.q).push(line);
    else return null;
  }
  const parsed = items.map((i) => ({
    question: i.q.join(" ").trim(),
    answer: (i.a ?? []).join(" ").trim(),
  }));
  if (parsed.length === 0 || parsed.some((p) => !p.question || !p.answer))
    return null;
  return parsed;
}

/** Hides "Answer" lines (and their continuation) so answers are not shown before the student tries. */
export function questionsOnly(text: string): string {
  const out: string[] = [];
  let inAnswer = false;
  for (const raw of text.split("\n")) {
    const line = clean(raw);
    if (ANSWER.test(line)) inAnswer = true;
    else if (QUESTION.test(line)) inAnswer = false;
    if (!inAnswer) out.push(raw);
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
