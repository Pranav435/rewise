import { expect, ONE_BROWSER, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import { onboard, studyTool } from "./helpers/steps";

async function openSample(page: Page): Promise<void> {
  await onboard(page);
  await page.getByRole("button", { name: "See a sample report" }).click();
  await expect(page.locator("#report-heading")).toHaveText("Your report");
}

test("Share report copies the plain-text report when there is no share sheet", ONE_BROWSER, async ({ page, context }) => {
  // On WebKit this could only check a stand-in clipboard: what is copied is share.test's and report-text.test's.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openSample(page);
  const button = await studyTool(page, "Share report");
  await expect(button).toBeVisible();
  const box = await button.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(48);
  await button.click();
  await expect(page.locator("#rewise-announcer")).toHaveText("Report copied.");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain("Photosynthesis — Getting there");
  expect(text).toContain("Correction:");
});
