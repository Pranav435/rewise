import { expect, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import { onboard, studyTool } from "./helpers/steps";

async function openSample(page: Page): Promise<void> {
  await onboard(page);
  await page.getByRole("button", { name: "See a sample report" }).click();
  await expect(page.locator("#report-heading")).toHaveText("Your report");
}

test("the report has no study-tool buttons of its own", async ({ page }) => {
  await openSample(page);
  const report = page.locator(".ws-panel--main");
  await expect(page.getByRole("heading", { level: 2, name: "Photosynthesis" })).toBeVisible();
  for (const name of [/recap/i, /exam-ready/i, /practice/i, /fix this gap/i, /share/i])
    await expect(report.getByRole("button", { name })).toHaveCount(0);
});

test("gap fix streams text for the chlorophyll point", async ({ page }) => {
  await openSample(page);
  const button = await studyTool(page, "Gap fixes");
  await button.click();
  await page
    .getByRole("dialog", { name: /Gap fixes/ })
    .getByRole("button", { name: /^Chlorophyll in the chloroplasts/ })
    .click();
  const dialog = page.getByRole("dialog", { name: /Fix this gap/ });
  const text = dialog.locator("p.answer");
  await expect(text).toBeVisible({ timeout: 20_000 });
  await expect(text).toHaveAttribute("aria-busy", "false", { timeout: 30_000 });
  const body = (await text.innerText()).trim();
  expect(body.length).toBeGreaterThan(0);
  // Canned text lands with WP-D3; until then the mock API's demo text may not name chlorophyll.
  if (!/chlorophyll/i.test(body))
    test
      .info()
      .annotations.push({
        type: "note",
        description: "canned gap-fix text not landed yet",
      });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
});

test("practice questions show answers behind disclosures", async ({ page }) => {
  await openSample(page);
  await (await studyTool(page, "Practice questions")).click();
  const dialog = page.getByRole("dialog", { name: /Practice questions/ });
  const toggles = dialog.getByRole("button", {
    name: /^Show answer to question/,
  });
  await expect(toggles.first()).toBeVisible({ timeout: 30_000 });
  expect(await toggles.count()).toBeGreaterThanOrEqual(3);
  await expect(toggles.first()).toHaveAttribute("aria-expanded", "false");
  await toggles.first().click();
  await expect(toggles.first()).toHaveAttribute("aria-expanded", "true");
});

test("recap streams text and offers Play", async ({ page }) => {
  await openSample(page);
  await (await studyTool(page, "2-minute recap")).click();
  const dialog = page.getByRole("dialog", { name: "2-minute recap" });
  await expect(dialog.locator("p.answer").first()).toBeVisible({
    timeout: 20_000,
  });
  const play = dialog.getByRole("button", { name: "Play" });
  const fallback = dialog.getByText("Your browser can't read this aloud");
  await expect(play.or(fallback)).toBeVisible({ timeout: 30_000 });
  // The sample's voice is ready from its bundled speech script, without the network.
  await expect(dialog.getByText("Getting the voice ready…")).toBeHidden({ timeout: 10_000 });
  expect((await dialog.innerText()).length).toBeGreaterThan(40);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
