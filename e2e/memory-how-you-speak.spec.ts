import { expect, ONE_BROWSER, test } from "./helpers/test";
import { runSessionToReport } from "./helpers/steps";

test("memory: after a session, What Rewise knows says how the student speaks and where it comes from", ONE_BROWSER, async ({ page }) => {
  // Signed in: a guest has no memory. Fixture 1 is a Hindi-English mix; mock learning keeps its two notes.
  await runSessionToReport(page, "speech=fast", "account");
  // The report never says what this session taught Rewise: that is kept for the memory page.
  await expect(page.getByRole("heading", { name: "Your doubts" }).or(page.getByText(/^No doubts this time/))).toBeVisible();
  await expect(page.getByRole("heading", { name: "What Rewise learned" })).toHaveCount(0);
  await page.getByRole("button", { name: "Your profile" }).click();
  await page.getByRole("button", { name: "See what Rewise knows" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "What Rewise knows about you" })).toBeVisible();
  const learned = page.getByRole("region", { name: "What Rewise has learned" });
  await expect(learned.getByText("You explain a process by naming what goes in and what comes out.")).toBeVisible({ timeout: 15_000 });

  const card = page.getByRole("region", { name: "How you speak" });
  await expect(card.getByText(/^You study in a mix: about \d+% (English|Hindi) and \d+% (English|Hindi)\.$/)).toBeVisible();
  await expect(card).toContainText("Measured from your last session.");
  await expect(card).toContainText("What it knows about you comes from 1 session;");
  // The card comes before what was learned, after the switch.
  const learnedHeading = page.getByRole("heading", { level: 2, name: "What Rewise has learned" });
  const cardTop = (await card.boundingBox())!.y;
  expect(cardTop).toBeLessThan((await learnedHeading.boundingBox())!.y);
});
