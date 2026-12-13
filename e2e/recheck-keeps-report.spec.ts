import { expect, test } from "./helpers/test";
import { runSessionToReport } from "./helpers/steps";

const PDF = "fixtures/material/elodea-lab-notes.pdf";

// Playwright's WebKit does not route a request from a page the service worker controls (it has by the time the first
// report is done): the held check went to the server and succeeded. The service worker is not what this tests.
test.use({ serviceWorkers: "block" });

/**
 * Owner, 2026-12-13: notes added to a report must not make the report vanish. It stays on screen while it is checked
 * again with them, and if that check fails it says so and the earlier report is still there.
 */
test("notes added on a report: the report stays while it is checked again, and stays when that fails", async ({ page }) => {
  await runSessionToReport(page);
  const topic = page.locator(".ws-panel--main .topic h2").first();
  const title = (await topic.textContent()) ?? "";
  expect(title.length).toBeGreaterThan(0);

  // The second report request (the check again with the notes) is held, then fails.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/analyse", async (route) => {
    await held;
    await route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error: "bad_request", message: "Could not check this.", retryable: false }),
    });
  });

  const notesTab = page.getByRole("tab", { name: "Notes" });
  if (await notesTab.isVisible()) await notesTab.click();
  await page.locator('input[type="file"]').setInputFiles(PDF);

  // Checking again: the report is still the one on screen.
  await expect(page.getByText("Checking your report again. This one stays here until the new one is ready.")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#report-heading")).toHaveText("Your report");
  await expect(page.locator(".ws-panel--main .topic h2").first()).toHaveText(title);

  release();
  const note = page.getByRole("region", { name: "Couldn't update your report" });
  await expect(note).toBeVisible({ timeout: 20_000 });
  await expect(note).toContainText("This is your report from before.");
  await expect(page.locator("#report-heading")).toHaveText("Your report");
  await expect(page.locator(".ws-panel--main .topic h2").first()).toHaveText(title);
  await expect(page.getByRole("button", { name: "Done" })).toBeVisible();
});
