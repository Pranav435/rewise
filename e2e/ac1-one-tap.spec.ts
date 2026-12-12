import { AUDIO_CLOCK_DEAD, expect, test, TIMING } from "./helpers/test";
import { onboard, openNewSession, startButton } from "./helpers/steps";

test("AC1: capture starts within 1 s of the Start tap", TIMING, async ({ page, audioClockAlive }) => {
  test.skip(!audioClockAlive, AUDIO_CLOCK_DEAD);
  await onboard(page, "/?speech=fast");
  // Warm-up load: second visit has the app code and settings cached.
  await page.goto("/?speech=fast");
  await openNewSession(page);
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
  expect(delta, "capture-started mark present").not.toBeNull();
  console.log(`[AC1] ${test.info().project.name} tap-to-capture ${Math.round(delta as number)} ms`);
  expect(delta as number).toBeLessThanOrEqual(1000);
});
