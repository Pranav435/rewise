export interface PracticeItem {
  question: string;
  answer: string;
}

/**
 * Parses "1. question" / "Answer: ..." text. Returns null when the shape is not recognised so the
 * caller can fall back to plain text.
 */
export function parsePractice(text: string): PracticeItem[] | null {
  const items: Array<{ q: string[]; a: string[] | null }> = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const q = /^(\d+)[.)]\s+(.*)$/.exec(line);
    const a = /^answer\s*:\s*(.*)$/i.exec(line);
    const cur = items[items.length - 1];
    if (q) items.push({ q: [q[2]!], a: null });
    else if (a && cur && !cur.a) cur.a = [a[1]!];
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

/** Streaming view: hides "Answer:" lines so answers are not read before the student tries. */
export function questionsOnly(text: string): string {
  const out: string[] = [];
  let inAnswer = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^answer\s*:/i.test(line)) inAnswer = true;
    else if (/^\d+[.)]\s/.test(line)) inAnswer = false;
    if (!inAnswer) out.push(raw);
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
