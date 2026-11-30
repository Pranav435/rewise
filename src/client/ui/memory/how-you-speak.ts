/** How the memory page's "How you speak" puts the student into words: their measured mix, and how much Rewise has heard. */
import { languageName, type LanguageProfile } from "@shared/language";
import type { Memory } from "@shared/memory";

/** Shares as whole percentages in steps of 5 that add up to 100 (the largest takes the rounding). */
export function mixPercents(profile: LanguageProfile): Array<{ lang: string; name: string; percent: number }> {
  const rows = profile.mix.map((m) => ({ lang: m.lang, name: languageName(m.lang), percent: Math.max(5, Math.round(m.share * 20) * 5) }));
  const first = rows[0];
  if (first && rows.length > 1) first.percent = Math.max(5, 100 - rows.slice(1).reduce((n, r) => n + r.percent, 0));
  else if (first) first.percent = 100;
  return rows;
}

const list = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** "You study in English.", "You study in a mix: about 60% Hindi and 40% English." */
export function mixSentence(profile: LanguageProfile): string {
  const rows = mixPercents(profile);
  if (rows.length === 0) return "";
  if (rows.length === 1) return `You study in ${rows[0]!.name}.`;
  return `You study in a mix: about ${list(rows.map((r) => `${r.percent}% ${r.name}`))}.`;
}

/** Sessions behind what Rewise has learned: every session at least one learned memory came from. */
export function sessionsBehind(items: readonly Memory[]): number {
  return new Set(items.filter((m) => m.source === "learned").flatMap((m) => m.sessionIds)).size;
}

/** Whether Rewise knows the student's own words or way of talking (it borrows them when it writes). */
export const knowsHowTheyTalk = (items: readonly Memory[]): boolean =>
  items.some((m) => m.source === "learned" && (m.kind === "speaking" || m.kind === "words"));
