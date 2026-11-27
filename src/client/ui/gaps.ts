import type { Gap } from "@shared/report";

/** Gaps worth showing: 3 s or longer, from rounded down to whole seconds and to rounded up; touching ones merge. */
export function displayGaps(gaps: readonly Gap[]): Gap[] {
  const out: Gap[] = [];
  const sorted = gaps
    .filter((g) => g.toMs - g.fromMs >= 3000)
    .map((g) => ({
      fromMs: Math.floor(g.fromMs / 1000) * 1000,
      toMs: Math.ceil(g.toMs / 1000) * 1000,
    }))
    .sort((a, b) => a.fromMs - b.fromMs);
  for (const g of sorted) {
    const last = out[out.length - 1];
    if (last && g.fromMs <= last.toMs) last.toMs = Math.max(last.toMs, g.toMs);
    else out.push({ ...g });
  }
  return out;
}

/** The header's topic list; empty for a single topic, whose h2 already says it. */
export function topicNamesLine(topics: readonly { title: string }[]): string {
  return topics.length >= 2 ? topics.map((t) => t.title).join(" · ") : "";
}
