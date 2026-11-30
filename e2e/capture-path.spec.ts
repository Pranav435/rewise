import { AUDIO_CLOCK_DEAD, expect, test } from "./helpers/test";
import { onboard, openNewSession, startButton } from "./helpers/steps";

test("capture path: WAV-fed mic frames flow through the app (level moves, no pause banner)", async ({ page, audioClockAlive }, testInfo) => {
  test.skip(testInfo.project.name !== "pixel-chromium", "Chromium-only: WebKit's mock mic outputs exact zeros, so no level can move; AC1 covers WebKit capture start");
  test.skip(!audioClockAlive, AUDIO_CLOCK_DEAD);
  await onboard(page, "/?speech=fast");
  await openNewSession(page);
  await startButton(page).click();
  const started = await page
    .waitForFunction(() => performance.getEntriesByName("rewise:capture-started").length > 0, undefined, { timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  expect(started, "rewise:capture-started mark present").toBe(true);

  // Observe the level ring + pulse scale from now on; record the max step and any scale change.
  await page.evaluate(() => {
    const w = window as unknown as { __levelSeen: { max: number; scales: Set<string> } };
    w.__levelSeen = { max: 0, scales: new Set() };
    const ring = document.querySelector(".level") as HTMLElement | null;
    const pulse = document.querySelector(".level__pulse") as HTMLElement | null;
    const sample = () => {
      if (ring) w.__levelSeen.max = Math.max(w.__levelSeen.max, Number(ring.dataset.level ?? 0));
      if (pulse?.style.transform) w.__levelSeen.scales.add(pulse.style.transform);
    };
    sample();
    setInterval(sample, 25);
  });

  const paused = page.getByText("Listening paused. Tap Resume.");
  const deadline = Date.now() + 8_000;
  let seen = { max: 0, distinctScales: 0 };
  while (Date.now() < deadline) {
    await expect(paused).toHaveCount(0);
    seen = await page.evaluate(() => {
      const s = (window as unknown as { __levelSeen: { max: number; scales: Set<string> } }).__levelSeen;
      return { max: s.max, distinctScales: s.scales.size };
    });
    await page.waitForTimeout(250);
  }
  await expect(paused).toHaveCount(0);

  const mode = await page.evaluate(() => (window as unknown as { __fakeMicMode?: string }).__fakeMicMode ?? "native");
  testInfo.annotations.push({ type: "fakeMicMode", description: mode });
  console.log(`[capture-path] ${testInfo.project.name} __fakeMicMode=${mode} maxLevelStep=${seen.max} distinctScales=${seen.distinctScales}`);

  const active = seen.max > 0 || seen.distinctScales > 1;
  expect(active, "mic-level indicator showed non-zero activity while the WAV played").toBe(true);
});
