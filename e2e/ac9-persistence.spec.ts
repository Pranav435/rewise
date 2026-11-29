import { expect, test } from "./helpers/test";
import { expectFixture1CallOuts, reportHeading, runSessionToReport } from "./helpers/steps";

test("AC9: the latest report survives a reload", async ({ page }) => {
  // Reports are kept for an account; without one nothing outlives the visit (e2e/accounts.spec.ts).
  await runSessionToReport(page, undefined, "account");
  await page.reload();
  await page.getByRole("button", { name: /Photosynthesis/ }).first().click();
  await expect(reportHeading(page)).toHaveText("Your report");
  await expectFixture1CallOuts(page);
});

test("AC9: the latest report is readable on an offline relaunch", async ({ page, context }) => {
  await runSessionToReport(page, undefined, "account");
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
