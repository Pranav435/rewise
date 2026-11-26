import { expect, test } from "@playwright/test";
import { expectFixture1CallOuts, onboard, peekUntil, reportHeading, startSession, stopSession, waitForReport } from "./helpers/steps";

test("G1 tracer bullet: fresh start to fixture-1 report", async ({ page }) => {
  await onboard(page, "/?speech=fast");
  await startSession(page);
  await peekUntil(page, "Photosynthesis mein");
  await peekUntil(page, "stomata kya karte hain"); // second (final) segment, so the doubt is in the transcript
  await stopSession(page);
  await waitForReport(page);
  await expect(reportHeading(page)).toBeFocused();
  await expectFixture1CallOuts(page);
});
