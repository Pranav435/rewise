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

test("AC9: the latest report is readable on an offline relaunch", async ({ page, context, browserName }) => {
  // As in pwa.spec.ts: decided before the session, not after it (that cost a whole session and a 10 s wait).
  test.skip(browserName === "webkit", "Playwright WebKit does not run service workers reliably");
  await runSessionToReport(page, undefined, "account");
  await page.reload();
  // A service worker that never takes control is the regression this test exists for: fail, never skip.
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, undefined, { timeout: 10_000 });
  await context.setOffline(true);
  await page.reload();
  await page.getByRole("button", { name: /Photosynthesis/ }).first().click();
  await expect(reportHeading(page)).toHaveText("Your report");
  await expectFixture1CallOuts(page);
});
