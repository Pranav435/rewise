import { expect, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import {
  onboard,
  peekUntil,
  reportHeading,
  runSessionToReport,
  startSession,
  stopSession,
  waitForReport,
  waitForStoredSegments,
} from "./helpers/steps";

async function startedSession(page: Page, query: string): Promise<void> {
  await onboard(page, `/?${query}`);
  await startSession(page);
}

test("AC5a: normal session ends on the report", async ({ page }) => {
  await runSessionToReport(page);
  await expect(reportHeading(page)).toHaveText("Your report");
});

test("AC5b: a session under 15 s ends on 'Not enough to assess yet'", async ({ page }) => {
  await startedSession(page, "fixture=g06-near-silent");
  await page.waitForTimeout(2000);
  await stopSession(page);
  await waitForReport(page, "Not enough to assess yet");
});

test("AC5c: a silent session ends on 'Not enough to assess yet'", async ({ page }) => {
  await startedSession(page, "fixture=g06-near-silent&speech=fast");
  await peekUntil(page, "Chalo.");
  await stopSession(page);
  await waitForReport(page, "Not enough to assess yet");
});

test("AC5d: network off at Stop saves the session, and the report arrives when back online", async ({ page, context }) => {
  await onboard(page, "/?speech=fast");
  // Offline Stop needs the lazily loaded report code from the service-worker cache: wait for control.
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await startSession(page);
  await peekUntil(page, "stomata kya karte hain");
  await waitForStoredSegments(page, 2);
  await context.setOffline(true);
  await stopSession(page);
  await waitForReport(page, "Your session is saved");
  await expect(page.getByText("Rewise will make your report when you're back online.")).toBeVisible();
  await context.setOffline(false);
  // The copy promises it happens by itself, with no tap.
  await waitForReport(page, "Your report");
});

test.describe("analysis error", () => {
  // The service worker would issue /api requests itself, out of reach of page.route.
  test.use({ serviceWorkers: "block" });

  test("AC5e: an analysis error saves the session; Try again gives the report", async ({ page }) => {
    await startedSession(page, "speech=fast");
    await peekUntil(page, "stomata kya karte hain");
    await page.route("**/api/analyse", (r) =>
      r.fulfill({ status: 500, body: JSON.stringify({ error: "internal", message: "x", retryable: true }) }),
    );
    await stopSession(page);
    await waitForReport(page, "Your session is saved");
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await page.unroute("**/api/analyse");
    await page.getByRole("button", { name: "Try again" }).click();
    await waitForReport(page, "Your report");
  });
});

test("AC5f: app kill mid-session leaves a card that makes the report (reload)", async ({ page }) => {
  await startedSession(page, "speech=fast");
  await peekUntil(page, "Photosynthesis mein");
  await waitForStoredSegments(page, 1);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Your last session didn't finish" })).toBeVisible();
  await page.getByRole("button", { name: "Make its report" }).click();
  await waitForReport(page, /Your report|Not enough to assess yet|Your session is saved/);
});

test("AC5f: app kill mid-session leaves a card that makes the report (new page)", async ({ page, context }) => {
  await startedSession(page, "speech=fast");
  await peekUntil(page, "Photosynthesis mein");
  await waitForStoredSegments(page, 1);
  await page.close({ runBeforeUnload: false });
  const fresh = await context.newPage();
  await fresh.goto("/?speech=fast");
  await expect(fresh.getByRole("heading", { name: "Your last session didn't finish" })).toBeVisible();
  await fresh.getByRole("button", { name: "Make its report" }).click();
  await waitForReport(fresh, /Your report|Not enough to assess yet|Your session is saved/);
});
