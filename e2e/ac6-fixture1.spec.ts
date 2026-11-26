import { expect, test } from "@playwright/test";
import { expectFixture1CallOuts, onboard, reportHeading } from "./helpers/steps";

test("AC6: sample report shows the four call-outs and a digit-free meter", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "See a sample report" }).click();
  await expect(reportHeading(page)).toHaveText("Your report");
  await expectFixture1CallOuts(page);
  const meter = page.getByRole("meter");
  await expect(meter).toHaveAttribute("aria-valuetext", /^Getting there/);
  // No visible digits or "%" in the topic's meter area (the band + bar block).
  const area = page.locator(".band").first();
  const text = (await area.innerText()).trim();
  expect(text).not.toMatch(/[0-9%]/);
  await expect(area).toHaveText("Getting there");
});
