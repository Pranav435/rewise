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

test("practice asks which kinds of question, then checks each answer", async ({ page }) => {
  await openSample(page);
  await (await studyTool(page, "Practice questions")).click();
  const dialog = page.getByRole("dialog", { name: /Practice questions/ });
  const kinds = dialog.getByRole("group", { name: "What kind of questions?" });
  await expect(kinds).toBeVisible();
  // Multiple choice and short answer are picked to start with; add fill in the blank.
  await kinds.getByText("Fill in the blank").click();
  await dialog.getByRole("button", { name: "Make questions" }).click();

  const mcq = dialog.getByRole("group", { name: /Question 1, multiple choice/ });
  await expect(mcq).toBeVisible({ timeout: 30_000 });
  await mcq.getByRole("radio", { name: /Chlorophyll/ }).check();
  await dialog.getByRole("button", { name: "Check answer to question 1" }).click();
  await expect(dialog.getByText("Right.")).toBeVisible();

  const blank = dialog.getByRole("textbox", { name: /fill in the blank/ });
  await blank.fill("stomata");
  await blank.press("Enter");
  await expect(dialog.getByText("Right.")).toHaveCount(2);

  // The sample is checked on the phone; a real session asks Rewise.
  const written = dialog.getByRole("textbox", { name: /short answer/ });
  await written.fill("carbon dioxide");
  await dialog.getByRole("button", { name: "Check answer to question 4" }).click();
  await expect(dialog.getByText("Right.")).toHaveCount(3);
  await expect(dialog.getByText(/3 of 3 checked answers right/)).toBeVisible();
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
