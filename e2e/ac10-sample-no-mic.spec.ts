import { expect, test } from "@playwright/test";
import { GUM_INSTRUMENT, expectFixture1CallOuts, onboard, reportHeading } from "./helpers/steps";

// No microphone permission is granted for this context; the server runs with FORCE_MOCK.
test.use({ permissions: [] });

test("AC10: the sample report opens with no microphone and no getUserMedia call", async ({ page }) => {
  await page.addInitScript(GUM_INSTRUMENT);
  await onboard(page);
  await page.getByRole("button", { name: "See a sample report" }).click();
  await expect(reportHeading(page)).toHaveText("Your report");
  await expectFixture1CallOuts(page);
  expect(await page.evaluate(() => (window as unknown as { __gum: number }).__gum)).toBe(0);
});
