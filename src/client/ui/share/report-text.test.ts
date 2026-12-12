import sampleJson from "../../../../fixtures/reports/g01-photosynthesis.report.json";
import { expect, test } from "vitest";
import { ReportSchema, type Report } from "@shared/report";
import { reportToText } from "./report-text";

const sample: Report = ReportSchema.parse(
  sampleJson,
);
const opts = { dateLabel: "27 Nov 2026" };

test("sample report text", () => {
  const text = reportToText(sample, opts)!;
  expect(text.split("\n")[0]).toBe("Rewise report — 27 Nov 2026");
  expect(text).toContain("Photosynthesis — Getting there");
  for (const h of ["Solid:", "Missed:", "Wrong:", "Your doubts:"]) expect(text).toContain(h);
  expect(text).not.toContain("Partial:");
  expect(text).toContain("Correction: Oxygen roots se nahi nikalti");
  expect(text).toContain("You said: “the oxygen goes out through the roots”");
  expect(text).toContain("- Q: What do stomata do?");
  expect(text).not.toMatch(/Chlorophyll[^\n]*\n\s+You said/);
  expect(text).not.toMatch(/[#*_`>]|\d+\s*%|0\.4/);
});

test("gaps use Not heard", () => {
  const text = reportToText({ ...sample, gaps: [{ fromMs: 190_000, toMs: 242_000 }] }, opts)!;
  expect(text).toContain("Not heard: 3:10–4:02");
});

test("insufficient gives an honest short note", () => {
  const text = reportToText({ ...sample, status: "insufficient", topics: [], doubts: [] }, opts)!;
  expect(text).toContain("Not enough to assess yet");
  expect(text).not.toContain("Solid:");
});

test("failed is not shareable", () => {
  expect(reportToText({ ...sample, status: "failed", topics: [] }, opts)).toBeNull();
});

test("line breaks in quotes cannot fake sections", () => {
  const r = structuredClone(sample);
  r.topics[0]!.keyPoints[0]!.evidence = "a\nMissed:\nb";
  expect(reportToText(r, opts)).toContain("“a Missed: b”");
});

test("a report the deadline cut short says which topics were not checked, so nobody reads it as the whole session", () => {
  const text = reportToText({ ...sample, unfinished: [{ id: "t9", title: "Respiration" }] }, opts)!;
  expect(text).toContain("Not checked yet: Respiration.");
  expect(reportToText(sample, opts)).not.toContain("Not checked yet");
});
