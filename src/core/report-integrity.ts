import type { KeyPoint, Report, Topic } from "@shared/report";
import { computeMeter } from "./meter";

export function finaliseTopic(input: { id: string; title: string; keyPoints: KeyPoint[] }): Topic {
  const { meter, band } = computeMeter(input.keyPoints);
  return { id: input.id, title: input.title, keyPoints: input.keyPoints, meter, band };
}

const duplicates = (ids: readonly string[]): string[] => ids.filter((id, i) => ids.indexOf(id) !== i);

/** Returns the problems found; an empty array means the report is sound. */
export function checkReportIntegrity(report: Report): string[] {
  const problems: string[] = [];

  for (const id of new Set(duplicates(report.topics.map((t) => t.id)))) problems.push(`duplicate topic id "${id}"`);
  for (const id of new Set(duplicates(report.doubts.map((d) => d.id)))) problems.push(`duplicate doubt id "${id}"`);
  for (const t of report.unfinished ?? []) {
    if (report.topics.some((x) => x.id === t.id)) problems.push(`topic "${t.id}" is both checked and unfinished`);
  }

  for (const topic of report.topics) {
    const expected = computeMeter(topic.keyPoints);
    if (Math.abs(topic.meter - expected.meter) > 1e-9) {
      problems.push(`topic "${topic.id}": meter ${topic.meter} does not match computed ${expected.meter}`);
    }
    if (topic.band !== expected.band) {
      problems.push(`topic "${topic.id}": band ${topic.band} does not match computed ${expected.band}`);
    }
    for (const id of new Set(duplicates(topic.keyPoints.map((k) => k.id)))) {
      problems.push(`topic "${topic.id}": duplicate key point id "${id}"`);
    }
    for (const kp of topic.keyPoints) {
      const at = `topic "${topic.id}" key point "${kp.id}"`;
      if (kp.verdict === "missed" && kp.evidence !== null) problems.push(`${at}: missed must have evidence null`);
      if (kp.verdict !== "missed" && kp.evidence === null) problems.push(`${at}: ${kp.verdict} needs evidence`);
      if (kp.verdict === "wrong" && kp.correction === null) problems.push(`${at}: wrong needs a correction`);
      if (kp.verdict !== "wrong" && kp.correction !== null) problems.push(`${at}: correction only allowed on wrong`);
    }
  }
  return problems;
}
