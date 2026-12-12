import type { Report, Verdict } from "@shared/report";
import { BAND_NAMES } from "@shared/meter";
import { displayGaps } from "../gaps";
import { LEVEL_LABELS, type Level } from "@shared/level";

export interface ReportTextOptions {
  /** Already formatted for a person, e.g. "27 Nov 2026". */
  dateLabel: string;
  level?: Level;
}

const SECTIONS: ReadonlyArray<readonly [Verdict, string]> = [
  ["solid", "Solid"],
  ["partial", "Partial"],
  ["missed", "Missed"],
  ["wrong", "Wrong"],
];

function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Collapses line breaks so a quote or answer cannot fake a new section. */
const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/**
 * Plain-text summary of a report for sharing. Bands only, never a number for understanding
 * (prompt.md invariant 4). No markdown beyond "- " bullets, so a screen reader reads it cleanly.
 * Returns null for a failed report: there is nothing honest to share.
 */
export function reportToText(report: Report, opts: ReportTextOptions): string | null {
  if (report.status === "failed") return null;
  const lines: string[] = [`Rewise report — ${opts.dateLabel}`];
  if (opts.level) lines.push(LEVEL_LABELS[opts.level]);

  if (report.status === "insufficient") {
    lines.push("", "Not enough to assess yet. This session was too short or too quiet for a fair report.");
  }

  for (const topic of report.topics) {
    lines.push("", `${oneLine(topic.title)} — ${BAND_NAMES[topic.band]}`);
    for (const [verdict, label] of SECTIONS) {
      const kps = topic.keyPoints.filter((k) => k.verdict === verdict);
      if (kps.length === 0) continue;
      lines.push("", `${label}:`);
      for (const kp of kps) {
        lines.push(`- ${oneLine(kp.statement)}`);
        if (verdict === "wrong" && kp.correction) lines.push(`  Correction: ${oneLine(kp.correction)}`);
        if (verdict !== "missed" && kp.evidence) lines.push(`  You said: “${oneLine(kp.evidence)}”`);
      }
    }
  }

  if (report.unfinished?.length) {
    lines.push("", `Not checked yet: ${report.unfinished.map((t) => oneLine(t.title)).join(", ")}.`);
  }

  if (report.doubts.length > 0) {
    lines.push("", "Your doubts:");
    for (const d of report.doubts) {
      lines.push(`- Q: ${oneLine(d.question)}`, `  A: ${oneLine(d.answer)}`);
    }
  }

  const gaps = displayGaps(report.gaps);
  if (gaps.length > 0) {
    lines.push("");
    for (const g of gaps) lines.push(`Not heard: ${clock(g.fromMs)}–${clock(g.toMs)}`);
  }

  return `${lines.join("\n")}\n`;
}
