// @vitest-environment jsdom
import sampleJson from "../../../../fixtures/reports/g01-photosynthesis.report.json";
import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ReportSchema, type Report } from "@shared/report";
import { isoDate, shareReportAsText } from "./share-report";

const sample: Report = ReportSchema.parse(
  sampleJson,
);
const nav = navigator as unknown as Record<string, unknown>;

beforeEach(() => {
  document.body.innerHTML = '<div id="rewise-announcer" aria-live="polite"></div>';
});
afterEach(() => {
  cleanup();
  delete nav.share;
  delete nav.clipboard;
  vi.restoreAllMocks();
});

const share = (report: Report = sample) => shareReportAsText(report);
const live = () => document.getElementById("rewise-announcer")!;

test("uses navigator.share when present, and no announcement", async () => {
  const shareSheet = vi.fn().mockResolvedValue(undefined);
  const writeText = vi.fn();
  nav.share = shareSheet;
  nav.clipboard = { writeText };
  share();
  await waitFor(() => expect(shareSheet).toHaveBeenCalledOnce());
  expect(shareSheet.mock.calls[0]![0].text).toContain("Photosynthesis — Getting there");
  expect(writeText).not.toHaveBeenCalled();
  await new Promise((r) => setTimeout(r, 80));
  expect(live().textContent).toBe("");
});

test("ignores AbortError from the share sheet", async () => {
  nav.share = vi.fn().mockRejectedValue(new DOMException("cancel", "AbortError"));
  const writeText = vi.fn();
  nav.clipboard = { writeText };
  share();
  await new Promise((r) => setTimeout(r, 20));
  expect(writeText).not.toHaveBeenCalled();
});

test("falls back to the clipboard and announces through the announcer", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  nav.clipboard = { writeText };
  share();
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(live().textContent).toBe("Report copied."));
});

test("downloads a dated .txt when no clipboard", async () => {
  const create = vi.fn(() => "blob:x");
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
  let name = "";
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    name = this.download;
  });
  share();
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(name).toBe(`rewise-report-${isoDate(new Date())}.txt`);
});

test("shares nothing for a failed report", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  nav.clipboard = { writeText };
  share({ ...sample, status: "failed", topics: [] });
  await new Promise((r) => setTimeout(r, 20));
  expect(writeText).not.toHaveBeenCalled();
});
