import { expect, test } from "./helpers/test";
import { runSessionToReport, studyTool } from "./helpers/steps";

/**
 * Talk it through, live (src/client/talk/live.ts): the whole path in a real browser against Gemini Live, with the
 * microphone asking a spoken question. Speech and reports stay simulated; only the conversation is real. Needs
 * GEMINI_API_KEY in .env and macOS (`say`, ffmpeg) to make the question:
 *
 *   say -v Rishi -o /tmp/q.aiff "Why is chlorophyll green? I didn't get that part." &&
 *   ffmpeg -y -i /tmp/q.aiff -af "adelay=8000,apad=pad_dur=40" -ar 16000 -ac 1 /tmp/live-question.wav &&
 *   E2E_LIVE_TALK=1 E2E_FAKE_AUDIO=/tmp/live-question.wav npx playwright test e2e/live-talk.spec.ts --project=pixel-chromium
 *
 * The microphone file loops: the question comes 8 s in, then 40 s of quiet.
 */
test.skip(process.env.E2E_LIVE_TALK !== "1", "talks to Gemini Live; set E2E_LIVE_TALK=1 (see the comment)");

test("Talk it through, live: Rewise opens aloud, hears a spoken question, answers it, and keeps the conversation", async ({ page }) => {
  test.setTimeout(180_000);
  let voiceFrames = 0;
  let setupSent = false;
  page.on("websocket", (ws) => {
    if (!ws.url().includes("generativelanguage.googleapis.com")) return;
    ws.on("framesent", (f) => {
      if (typeof f.payload === "string" && f.payload.includes('"setup"')) setupSent = true;
    });
    ws.on("framereceived", (f) => {
      if (String(f.payload).includes("inlineData")) voiceFrames++;
    });
  });
  await runSessionToReport(page);

  await (await studyTool(page, "Talk it through")).click();
  const dialog = page.getByRole("dialog", { name: "Talk it through" });
  const log = dialog.getByRole("list", { name: "Your conversation" });
  // Rewise opens, aloud: its first turn is on screen and its voice came over the socket.
  await expect(log.getByRole("listitem").first()).toContainText("Rewise", { timeout: 30_000 });
  expect(setupSent).toBe(true);
  expect(voiceFrames).toBeGreaterThan(0);
  // No downloading voice, no "can't speak": the live voice needs neither.
  await expect(dialog.getByText(/Getting the .* voice ready|can't speak/)).toHaveCount(0);

  // The spoken question is heard, and answered.
  const asked = log.getByRole("listitem").filter({ hasText: /chlorophyll/i }).filter({ hasText: "You" });
  await expect(asked.first()).toBeVisible({ timeout: 60_000 });
  const turns = log.getByRole("listitem");
  await expect.poll(async () => (await turns.last().textContent()) ?? "", { timeout: 30_000 }).toMatch(/^Rewise.*(green|light)/is);
  await expect(dialog.getByText("Listening. Ask anything about this session.")).toBeVisible({ timeout: 30_000 });

  // A reply plays again from its own audio.
  await expect(log.getByRole("button", { name: "Play this message again" }).first()).toBeVisible();

  const count = await turns.count();
  await dialog.getByRole("button", { name: "End conversation" }).click();
  await expect(dialog).toBeHidden();
  await (await studyTool(page, "Talk it through")).click();
  await expect(log.getByRole("listitem")).toHaveCount(count, { timeout: 10_000 });
  await page.keyboard.press("Escape");
});

