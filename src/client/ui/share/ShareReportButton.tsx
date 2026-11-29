import type { Level } from "@shared/level";
import type { Report } from "@shared/report";
import { IconShare } from "../icons";
import { reportToText } from "./report-text";
import { shareReport } from "./share-report";

function dateLabel(d: Date): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(d);
  } catch {
    return d.toDateString();
  }
}

/** Secondary action beside Done. Renders nothing for a failed report. */
export function ShareReportButton({ report, level }: { report: Report; level?: Level }) {
  if (report.status === "failed") return null;
  const onClick = () => {
    const now = new Date();
    const title = `Rewise report — ${dateLabel(now)}`;
    const text = reportToText(report, { dateLabel: dateLabel(now), level });
    if (text) void shareReport(title, text, now);
  };
  return (
    <button type="button" className="btn btn--outline btn--share" onClick={onClick}>
      <IconShare />
      Share report
    </button>
  );
}
