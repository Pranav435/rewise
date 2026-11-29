import { expect, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import { onboard } from "./helpers/steps";

/**
 * The sample recap read by the real Piper Hindi voice: downloaded from Hugging Face (63 MB), run in the voice worker,
 * played one clip a sentence. Needs the network, so it runs only when asked:
 *   E2E_REAL_VOICE=1 npx playwright test e2e/real-voice.spec.ts --project=pixel-chromium
 */
test.skip(process.env.E2E_REAL_VOICE !== "1", "downloads the 63 MB Hindi voice; set E2E_REAL_VOICE=1");
test.skip(({ browserName }) => browserName !== "chromium", "one browser is enough for the download");

async function openRecap(page: Page) {
  await page.getByRole("button", { name: "See a sample report" }).click();
  await expect(page.locator("#report-heading")).toHaveText("Your report");
  await page.getByRole("button", { name: "Listen to a 2-minute recap" }).click();
  return page.getByRole("dialog", { name: "2-minute recap" });
}

test("the sample recap plays with the downloaded Hindi voice, sentence by sentence; the voice is cached", async ({ page }) => {
  test.setTimeout(300_000);
  // Count phone-voice use: the neural voice should read everything.
  await page.addInitScript(() => {
    const w = window as unknown as { __deviceSpeaks: number };
    w.__deviceSpeaks = 0;
    const speak = speechSynthesis.speak.bind(speechSynthesis);
    speechSynthesis.speak = (u) => (w.__deviceSpeaks++, speak(u));
  });
  await onboard(page);
  let dialog = await openRecap(page);
  const play = dialog.getByRole("button", { name: "Play" });
  await expect(dialog.getByText(/^Downloading the Hindi voice: \d+% of 64 MB/)).toBeVisible({ timeout: 60_000 });
  const started = Date.now();
  await expect(play).not.toHaveAttribute("aria-disabled", { timeout: 240_000 });
  test.info().annotations.push({ type: "first load", description: `${Math.round((Date.now() - started) / 1000)} s after the download began` });

  await play.click();
  const speaking = dialog.locator('.recap__s[data-speaking="true"]');
  await expect(speaking).toHaveCount(1);
  const index = () =>
    dialog.locator(".recap__s").evaluateAll((spans) => spans.findIndex((s) => s.getAttribute("data-speaking") === "true"));
  await expect.poll(index, { timeout: 60_000 }).toBeGreaterThanOrEqual(2); // clips play and hand over
  expect(await page.evaluate(() => (window as unknown as { __deviceSpeaks: number }).__deviceSpeaks)).toBe(0);
  await dialog.getByRole("button", { name: "Pause" }).click();
  await expect(dialog.getByRole("button", { name: "Resume" })).toBeVisible();

  const cached = await page.evaluate(async () => (await (await caches.open("rewise-voice-v1")).keys()).map((r) => r.url));
  expect(cached.some((u) => u.endsWith("/hi_IN-priyamvada-medium.onnx"))).toBe(true);
  expect(cached.some((u) => u.includes("ort-wasm-simd-threaded"))).toBe(true);

  // Second time: no download, ready quickly from Cache Storage.
  await page.keyboard.press("Escape");
  await page.reload();
  dialog = await openRecap(page);
  const again = Date.now();
  await expect(dialog.getByRole("button", { name: "Play" })).not.toHaveAttribute("aria-disabled", { timeout: 60_000 });
  test.info().annotations.push({ type: "cached load", description: `${((Date.now() - again) / 1000).toFixed(1)} s` });
  await expect(dialog.getByText(/^Downloading the Hindi voice/)).toBeHidden();
});
