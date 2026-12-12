import { expect, test } from "./helpers/test";
import { runSessionToReport, studyTool } from "./helpers/steps";

/**
 * Talk it through in mock mode: speech is simulated and hears nothing in a conversation, so the student types; the
 * fake model opens in Hinglish for fixture 1's report and names what it was asked. The browser's own voice is taken
 * away (headless browsers start utterances that never end), so every sentence counts as said at once: the no-voice
 * path, where the answers are there to read.
 */
test("Talk it through: Rewise opens, answers a typed question, and the conversation is kept with the report", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: undefined, configurable: true });
  });
  await runSessionToReport(page);

  await (await studyTool(page, "Talk it through")).click();
  const dialog = page.getByRole("dialog", { name: "Talk it through" });
  const log = dialog.getByRole("list", { name: "Your conversation" });
  await expect(log).toContainText("Chlorophyll wala point reh gaya tha", { timeout: 20_000 });
  await expect(dialog.getByText("Listening. Ask anything about this session.")).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByText("Your browser can't speak, so Rewise's answers appear here to read.")).toBeVisible();

  // Another tab in front: nothing pauses (owner, 2026-12-12). The page is hidden, then shown again.
  const setHidden = (hidden: boolean) =>
    page.evaluate((h) => {
      Object.defineProperty(document, "visibilityState", { value: h ? "hidden" : "visible", configurable: true });
      Object.defineProperty(document, "hidden", { value: h, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await setHidden(true);
  await page.waitForTimeout(500);
  await expect(dialog.getByText("Paused.")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Resume listening" })).toHaveCount(0);
  await setHidden(false);

  await dialog.getByLabel("Type instead").fill("Why is a leaf green?");
  await dialog.getByRole("button", { name: "Send" }).click();
  await expect(log).toContainText("You asked: Why is a leaf green?", { timeout: 20_000 });
  await expect(dialog.getByText("Listening. Ask anything about this session.")).toBeVisible({ timeout: 20_000 });
  await expect(log.getByRole("listitem")).toHaveCount(3);

  await dialog.getByRole("button", { name: "End conversation" }).click();
  await expect(dialog).toBeHidden();

  // Opened again: the conversation is as it was, and Rewise does not open it a second time.
  await (await studyTool(page, "Talk it through")).click();
  await expect(log.getByRole("listitem")).toHaveCount(3, { timeout: 10_000 });
  await expect(log).toContainText("You asked: Why is a leaf green?");
  await page.waitForTimeout(1500);
  await expect(log.getByRole("listitem")).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("Talk it through is not offered on the bundled sample", async ({ page }) => {
  const { onboard } = await import("./helpers/steps");
  await onboard(page);
  await page.getByRole("button", { name: "See a sample report" }).click();
  await expect(page.locator("#report-heading")).toHaveText("Your report");
  await expect(await studyTool(page, "Talk it through")).toBeDisabled();
});
