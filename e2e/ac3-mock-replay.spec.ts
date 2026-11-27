import { readFileSync } from "node:fs";
import { expect, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import { onboard, startSession, stopSession, waitForReport } from "./helpers/steps";

type Seg = { seq: number; startMs: number; text: string };

async function replayAndCapture(page: Page, query: string, lastLine: string): Promise<Seg[]> {
  await onboard(page, `/?${query}`);
  await startSession(page);
  // Wait for the whole fixture to be in the transcript before stopping.
  const toggle = page.getByRole("button", { name: "Peek" });
  if (await toggle.isVisible()) await toggle.click();
  await expect(page.locator("#peek-panel")).toContainText(lastLine.slice(0, 25), { timeout: 20_000 });
  const reqPromise = page.waitForRequest((r) => r.url().includes("/api/analyse") && r.method() === "POST");
  await stopSession(page);
  const req = await reqPromise;
  await waitForReport(page);
  return (req.postDataJSON() as { segments: Seg[] }).segments;
}

function expectShape(segs: Seg[]): void {
  segs.forEach((s, i) => expect(s.seq).toBe(i));
  for (let i = 1; i < segs.length; i++) expect(segs[i]!.startMs).toBeGreaterThanOrEqual(segs[i - 1]!.startMs);
}

test("AC3 mock replay: default fixture transcript is sent exactly", async ({ page }) => {
  const fx = JSON.parse(readFileSync("fixtures/segments/g01-photosynthesis.json", "utf8")) as { segments: Seg[] };
  const expected = fx.segments.map((s) => s.text);
  const segs = await replayAndCapture(page, "speech=fast", expected[expected.length - 1]!);
  expect(segs.map((s) => s.text)).toEqual(expected);
  expectShape(segs);
});

test("AC3 mock replay: g15 fixture lines are sent exactly", async ({ page }) => {
  const g = JSON.parse(readFileSync("evals/golden/g15-heart-doubt-negation.json", "utf8")) as { lines: string[] };
  const segs = await replayAndCapture(page, "fixture=g15-heart-doubt-negation&speech=fast", g.lines[g.lines.length - 1]!);
  expect(segs.map((s) => s.text)).toEqual(g.lines);
  expectShape(segs);
});
