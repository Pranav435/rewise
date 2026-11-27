import { AUDIO_CLOCK_DEAD, expect, test } from "./helpers/test";
import { onboard, startButton } from "./helpers/steps";

test("AC1: capture starts within 1 s of the Start tap", async ({ page, audioClockAlive }) => {
  test.skip(!audioClockAlive, AUDIO_CLOCK_DEAD);
  await onboard(page, "/?speech=fast");
  // Warm-up load: second visit has the app code and settings cached.
  await page.goto("/?speech=fast");
  await expect(startButton(page)).toBeVisible();
  await startButton(page).click();
  const delta = await page
    .waitForFunction(
      () => {
        const s = performance.getEntriesByName("rewise:start-tapped")[0];
        const c = performance.getEntriesByName("rewise:capture-started")[0];
        return s && c ? c.startTime - s.startTime : null;
      },
      undefined,
      { timeout: 10_000 },
    )
    .then((h) => h.jsonValue())
    .catch(() => null);
  test.skip(delta === null && test.info().project.name === "iphone-webkit", "WebKit never reported rewise:capture-started (no mock mic device)");
  expect(delta, "capture-started mark present").not.toBeNull();
  expect(delta as number).toBeLessThanOrEqual(1000);
});
