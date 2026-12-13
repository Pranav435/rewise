import { AUDIO_CLOCK_DEAD, expect, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import { onboard, openNewSession, startButton } from "./helpers/steps";

/** Playwright's WebKit build for Windows has neither getUserMedia nor AudioContext; on a Mac it has both. */
const NO_MIC_API = "This browser build has no microphone or Web Audio API.";
const hasMicrophoneApi = (page: Page) =>
  page.evaluate(() => typeof navigator.mediaDevices?.getUserMedia === "function" && typeof AudioContext === "function");

/**
 * The sound check on the real capture path: the microphone (Chromium's is fed the fixture WAV, WebKit's mock gives
 * silence), the pcm-capture worklet, the test hiss and the analysis. What it concludes depends on the fake microphone,
 * so this checks that it gets through every step to a verdict, not which verdict.
 */
test("the new session's Check mic runs the check through to a verdict, before Start", async ({ page, audioClockAlive }) => {
  test.skip(!audioClockAlive, AUDIO_CLOCK_DEAD);
  test.setTimeout(90_000);
  await onboard(page);
  test.skip(!(await hasMicrophoneApi(page)), NO_MIC_API);
  await openNewSession(page);
  await page.getByRole("button", { name: "Check mic" }).click();
  const sheet = page.getByRole("dialog", { name: "Microphone check" });
  await sheet.getByRole("button", { name: "Start the check" }).click();
  await expect(sheet.getByText("Step 1 of 3")).toBeVisible({ timeout: 15_000 });
  await expect(sheet.getByText("Plants make their own food")).toBeVisible({ timeout: 10_000 });
  await sheet.getByRole("button", { name: "I've finished reading" }).click({ timeout: 10_000 });
  await expect(sheet.getByText("Step 3 of 3")).toBeVisible();
  const results = sheet.getByRole("list", { name: "Results" });
  await expect(results).toBeVisible({ timeout: 15_000 });
  for (const row of ["Microphone", "Background noise", "Echo"]) await expect(results.getByText(row, { exact: true })).toBeVisible();
  await expect(results.getByText("Speaker", { exact: true })).toHaveCount(0);
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(startButton(page)).toBeVisible();
});

test("Settings' sound check adds the speaker, and asks whether the student heard it", async ({ page, audioClockAlive }) => {
  test.skip(!audioClockAlive, AUDIO_CLOCK_DEAD);
  test.setTimeout(90_000);
  await onboard(page);
  test.skip(!(await hasMicrophoneApi(page)), NO_MIC_API);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Test microphone and speaker" }).click();
  const sheet = page.getByRole("dialog", { name: "Sound check" });
  await sheet.getByRole("button", { name: "Start the check" }).click();
  const results = sheet.getByRole("list", { name: "Results" });
  await expect(results).toBeVisible({ timeout: 30_000 });
  await expect(results.getByText("Speaker", { exact: true })).toBeVisible();
  const question = sheet.getByRole("group", { name: "Did you hear three short hisses?" });
  await question.getByRole("button", { name: "Yes" }).click();
  await expect(question.getByRole("button", { name: "Yes" })).toHaveAttribute("aria-pressed", "true");
});
