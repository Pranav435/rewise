// @vitest-environment jsdom
import sampleJson from "../../../../fixtures/reports/g01-photosynthesis.report.json";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ReportSchema, type Report } from "@shared/report";
import { ShareReportButton } from "./ShareReportButton";
import { isoDate } from "./share-report";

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

const click = async (report: Report = sample) => {
  const view = render(<ShareReportButton report={report} />);
  const btn = view.queryByRole("button", { name: "Share report" });
  if (btn) fireEvent.click(btn);
  return btn;
};
const live = () => document.getElementById("rewise-announcer")!;

test("uses navigator.share when present, and no announcement", async () => {
  const share = vi.fn().mockResolvedValue(undefined);
  const writeText = vi.fn();
  nav.share = share;
  nav.clipboard = { writeText };
  await click();
  await waitFor(() => expect(share).toHaveBeenCalledOnce());
  expect(share.mock.calls[0]![0].text).toContain("Photosynthesis — Getting there");
  expect(writeText).not.toHaveBeenCalled();
  await new Promise((r) => setTimeout(r, 80));
  expect(live().textContent).toBe("");
});

test("ignores AbortError from the share sheet", async () => {
  nav.share = vi.fn().mockRejectedValue(new DOMException("cancel", "AbortError"));
  const writeText = vi.fn();
  nav.clipboard = { writeText };
  await click();
  expect(writeText).not.toHaveBeenCalled();
});

test("falls back to the clipboard and announces through the announcer", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  nav.clipboard = { writeText };
  await click();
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
  await click();
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(name).toBe(`rewise-report-${isoDate(new Date())}.txt`);
});

test("not shown on a failed report", async () => {
  expect(await click({ ...sample, status: "failed", topics: [] })).toBeNull();
});
