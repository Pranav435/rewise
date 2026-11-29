import { expect, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import { onboard, runSessionToReport, studyTool, waitForReport } from "./helpers/steps";

async function checkExamAnswer(page: Page): Promise<void> {
  const button = await studyTool(page, "Exam-ready answer");
  await button.click();
  const dialog = page.getByRole("dialog", { name: /Exam-ready answer/ });
  await expect(dialog).toBeVisible();
  // wait for streaming to finish (aria-busy flips to false)
  const answer = dialog.locator("p.answer");
  await expect(answer).toBeVisible({ timeout: 20_000 });
  await expect(answer).toHaveAttribute("aria-busy", "false", { timeout: 30_000 });
  const text = (await answer.innerText()).trim();
  expect(text.toLowerCase()).toContain("chlorophyll");
  expect(text.toLowerCase()).toContain("stomata");
  expect(text.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(200);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
}

test("AC7: exam-ready answer on the sample report", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "See a sample report" }).click();
  await waitForReport(page);
  await checkExamAnswer(page);
});

test("AC7: exam-ready answer on a mock-session report", async ({ page }) => {
  await runSessionToReport(page);
  await checkExamAnswer(page);
});
