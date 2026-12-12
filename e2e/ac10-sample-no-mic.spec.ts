import { expect, test } from "./helpers/test";
import { GUM_INSTRUMENT, expectFixture1CallOuts, onboard, reportHeading } from "./helpers/steps";

// No microphone permission is granted for this context; the server runs with FORCE_MOCK.
test.use({ permissions: [] });

test("AC10 and AC6: the sample report opens with no microphone, shows the four call-outs and a digit-free meter", async ({ page }) => {
  await page.addInitScript(GUM_INSTRUMENT);
  await onboard(page);
  await page.getByRole("button", { name: "See a sample report" }).click();
  await expect(reportHeading(page)).toHaveText("Your report");
  await expectFixture1CallOuts(page);
  expect(await page.evaluate(() => (window as unknown as { __gum: number }).__gum)).toBe(0);
  // AC6: the meter is a named band, never a number, as laid out on the page.
  await expect(page.getByRole("meter")).toHaveAttribute("aria-valuetext", /^Getting there/);
  const band = page.locator(".band").first();
  await expect(band).toHaveText("Getting there");
  expect((await band.innerText()).trim()).not.toMatch(/[0-9%]/);
});
