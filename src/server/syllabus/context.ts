/**
 * Turns a cached syllabus into the few lines a prompt needs: the board, and the chapters that match what the student
 * is talking about (by shared words with the topic title and their speech). With no match, the subjects' chapter
 * names only, so the model can still place the topic in the board's own terms.
 */
import { BOARD_LABELS } from "@shared/account";
import { LEVEL_LABELS } from "@shared/level";
import type { Syllabus } from "@shared/syllabus";

export interface CurriculumPrompt {
  /** e.g. "CBSE". */
  boardLabel: string;
  /** Lines for the prompt, starting with "Official syllabus: …". */
  block: string;
}

const MAX_MATCHED_UNITS = 3;
const MAX_OVERVIEW_CHARS = 1600;

const STOP = new Set([
  "about", "after", "also", "and", "are", "because", "been", "between", "both", "but", "can", "does", "each", "from",
  "have", "here", "into", "its", "like", "more", "most", "other", "over", "same", "some", "such", "than", "that", "their",
  "them", "then", "there", "these", "they", "this", "those", "through", "under", "very", "what", "when", "where", "which",
  "while", "with", "your", "hai", "hain", "hota", "hoti", "karte", "kya", "nahi", "aur", "jo", "ki", "ka", "ke", "se",
  "mein", "toh", "bhi", "class", "chapter", "unit", "introduction", "basic", "concept", "concepts",
]);

/** Lower-case word stems of length ≥ 4 (a trailing "s" or "es" dropped), so "reactions" meets "reaction". */
function stems(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[a-z]{4,}/g) ?? []) {
    if (STOP.has(raw)) continue;
    out.add(raw.replace(/(es|s)$/, ""));
  }
  return out;
}

export function curriculumPrompt(syllabus: Syllabus, focus: string): CurriculumPrompt {
  const boardLabel = BOARD_LABELS[syllabus.board];
  const first = syllabus.subjects[0]?.source;
  const from = first ? ` (read from ${new URL(first.url).hostname}${first.year ? `, ${first.year}` : ""})` : "";
  const head = `Official syllabus: ${boardLabel}, ${LEVEL_LABELS[syllabus.level]}${from}.`;

  const want = stems(focus);
  const units = syllabus.subjects.flatMap((s) =>
    s.units.map((u) => ({ subject: s.subject, unit: u, words: stems(`${u.title} ${u.topics.join(" ")}`), title: stems(u.title) })),
  );
  // A word shared by many chapters ("current", "electric") says less than one only a single chapter uses
  // ("resistance"): weight each match by 1 / the number of chapters that use the word.
  const chaptersUsing = new Map<string, number>();
  for (const u of units) for (const w of u.words) chaptersUsing.set(w, (chaptersUsing.get(w) ?? 0) + 1);
  const scored = units.map((u) => {
    let score = 0;
    for (const w of u.words) if (want.has(w)) score += 1 / chaptersUsing.get(w)!;
    // A match in the chapter's own title counts a little extra: it names the chapter.
    for (const w of u.title) if (want.has(w)) score += 0.5 / chaptersUsing.get(w)!;
    return { subject: u.subject, unit: u.unit, score };
  });
  const matched = scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_MATCHED_UNITS);

  if (matched.length > 0) {
    const lines = matched.map((m) => `- ${m.subject}, "${m.unit.title}": ${m.unit.topics.join("; ")}`);
    return { boardLabel, block: `${head}\nChapters on this topic:\n${lines.join("\n")}` };
  }

  let overview = "";
  for (const s of syllabus.subjects) {
    const line = `- ${s.subject}: ${s.units.map((u) => u.title).join("; ")}\n`;
    if (overview.length + line.length > MAX_OVERVIEW_CHARS) break;
    overview += line;
  }
  // Nothing on file matches (a subject Rewise has no document for, or off-syllabus talk): say so, so the model
  // keeps to the class's usual scope instead of reading these chapters as this topic's.
  return {
    boardLabel,
    block: `${head}\nNo chapter on file matches this topic; keep to the usual scope for this class. The syllabus on file covers:\n${overview.trimEnd()}`,
  };
}
