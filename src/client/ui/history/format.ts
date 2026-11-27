import type { Report } from "@shared/report";
import { BAND_NAMES } from "@shared/meter";

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** "Today, 7:40 pm", "Yesterday, 7:40 pm", "12 Nov, 7:40 pm" (adds the year when it is not this year). */
export function formatWhen(ms: number, now: number = Date.now()): string {
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(ms);
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / DAY);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  const date = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(ms);
  return `${date}, ${time}`;
}

export function formatDuration(ms: number): string {
  if (ms < 60_000) return "Under 1 min";
  return `${Math.round(ms / 60_000)} min`;
}

/** Distinct band names in topic order, as text. Never numbers. */
export function bandNames(report: Report | null | undefined): string[] {
  if (!report) return [];
  const seen: string[] = [];
  for (const t of report.topics) {
    const name = BAND_NAMES[t.band];
    if (!seen.includes(name)) seen.push(name);
  }
  return seen;
}
