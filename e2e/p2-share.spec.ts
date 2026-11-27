import { expect, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import { onboard } from "./helpers/steps";

async function openSample(page: Page): Promise<void> {
  await onboard(page);
  await page.getByRole("button", { name: "See a sample report" }).click();
  await expect(page.locator("#report-heading")).toHaveText("Your report");
}

test("Share report copies the plain-text report when there is no share sheet", async ({ page, context, browserName }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
    (window as unknown as { __copied: string }).__copied = "";
  });
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  } else {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (t: string) => void ((window as unknown as { __copied: string }).__copied = t) },
      });
    });
  }
  await openSample(page);
  const button = page.getByRole("button", { name: "Share report" });
  await expect(button).toBeVisible();
  const box = await button.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(48);
  await button.click();
  await expect(page.locator("#rewise-announcer")).toHaveText("Report copied.");
  const text =
    browserName === "chromium"
      ? await page.evaluate(() => navigator.clipboard.readText())
      : await page.evaluate(() => (window as unknown as { __copied: string }).__copied);
  expect(text).toContain("Photosynthesis — Getting there");
  expect(text).toContain("Correction:");
});
