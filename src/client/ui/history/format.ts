import type { Report } from "@shared/report";
import { BAND_NAMES } from "@shared/meter";

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** "Today" / "Yesterday" in the student's language where Intl can say it; English otherwise. */
function relativeDay(days: 0 | 1): string {
  try {
    const word = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-days, "day");
    // numeric:"auto" gives words ("today", "yesterday") for these two values; digits mean no such word exists.
    if (!/\d/.test(word)) return word.charAt(0).toLocaleUpperCase() + word.slice(1);
  } catch {
    /* Intl.RelativeTimeFormat missing: fall through */
  }
  return days === 0 ? "Today" : "Yesterday";
}

/** "Today, 7:40 pm", "Yesterday, 7:40 pm", "12 Nov, 7:40 pm" (adds the year when it is not this year). */
export function formatWhen(ms: number, now: number = Date.now()): string {
  if (Number.isNaN(new Date(ms).getTime()) || Number.isNaN(new Date(now).getTime())) return "Unknown time";
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(ms);
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / DAY);
  if (days === 0 || days === 1) return `${relativeDay(days)}, ${time}`;
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  const date = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(ms);
  return `${date}, ${time}`;
}

export function formatDuration(ms: number): string {
  if (!(ms >= 60_000)) return "Under 1 min"; // also covers NaN and negatives
  const mins = Math.round(ms / 60_000);
  if (mins <= 90) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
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
