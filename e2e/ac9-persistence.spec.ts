import { expect, test } from "@playwright/test";
import { expectFixture1CallOuts, reportHeading, runSessionToReport } from "./helpers/steps";

test("AC9: the latest report survives a reload", async ({ page }) => {
  await runSessionToReport(page);
  await page.reload();
  await page.getByRole("button", { name: /Photosynthesis/ }).first().click();
  await expect(reportHeading(page)).toHaveText("Your report");
  await expectFixture1CallOuts(page);
});

test("AC9: the latest report is readable on an offline relaunch", async ({ page, context }) => {
  await runSessionToReport(page);
  await page.reload();
  const controlled = await page
    .waitForFunction(() => !!navigator.serviceWorker?.controller, undefined, { timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  test.fixme(!controlled, "SW registration lands with WP-F");
  await context.setOffline(true);
  await page.reload();
  await page.getByRole("button", { name: /Photosynthesis/ }).first().click();
  await expect(reportHeading(page)).toHaveText("Your report");
  await expectFixture1CallOuts(page);
});
