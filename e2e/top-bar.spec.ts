import type { Page } from "@playwright/test";
import { expect, test } from "./helpers/test";
import { newSessionButton, onboard, openNewSession, reportHeading, runSessionToReport, sessionRows, startButton } from "./helpers/steps";

/** The top bar, on every screen but the listening one: the way back, the profile and Settings. */
const settings = (page: Page) => page.getByRole("button", { name: "Settings", exact: true });
const profile = (page: Page) => page.getByRole("button", { name: "Your profile", exact: true }).first();
const back = (page: Page) => page.getByRole("button", { name: "Back", exact: true });
const toSessions = (page: Page) => page.getByRole("button", { name: "Back to your sessions" });
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });

/** Phones show one panel at a time, behind tabs; wide screens show all three and no tabs. */
async function openTab(page: Page, name: "Notes" | "Session" | "Report" | "Tools"): Promise<void> {
  const tab = page.getByRole("tab", { name });
  if (await tab.isVisible()) await tab.click();
}

/** How far down the report is: phones scroll the page, wide screens the middle column. */
const reportScroll = (page: Page) =>
  page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>(".ws-panel--main")!;
    return Math.round(Math.max(document.scrollingElement!.scrollTop, panel.scrollTop));
  });

test("top bar: back to the sessions from every panel of a new session and of a report", async ({ page }) => {
  await runSessionToReport(page, "speech=fast", "account");
  for (const name of ["Notes", "Report", "Tools"] as const) {
    await openTab(page, name);
    await expect(profile(page)).toBeInViewport();
    await expect(settings(page)).toBeInViewport();
    await toSessions(page).click();
    await expect(newSessionButton(page)).toBeVisible();
    await sessionRows(page).first().getByRole("button").first().click();
    await expect(reportHeading(page)).toHaveText("Your report");
  }
  await toSessions(page).click();
  for (const name of ["Notes", "Session", "Tools"] as const) {
    await openNewSession(page);
    await openTab(page, name);
    await expect(settings(page)).toBeInViewport();
    await toSessions(page).click();
    await expect(newSessionButton(page)).toBeVisible();
  }
});

test("top bar: Settings, the profile and memory open over a report, and Back returns to it as it was", async ({ page }) => {
  await runSessionToReport(page, "speech=fast", "account");

  // The same tab, with focus on the button that opened the page.
  await openTab(page, "Tools");
  await settings(page).click();
  await expect(heading(page, "Settings")).toBeFocused();
  await back(page).click();
  await expect(settings(page)).toBeFocused();
  await expect(page.getByRole("list", { name: "Study tools" })).toBeVisible();

  // The same place on the page, through two pages and the back gesture.
  await openTab(page, "Report");
  await page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>(".ws-panel--main")!;
    if (getComputedStyle(panel).overflowY === "auto") panel.scrollTop = 250;
    else window.scrollTo(0, 250);
  });
  await expect.poll(() => reportScroll(page)).toBe(250);
  // Scrolled down, the top bar is still there. Tapped where it is: Playwright's click() first scrolls its target
  // into view, and WebKit scrolls the page for a control in the sticky bar, which a finger on a phone never does.
  await expect(profile(page)).toBeInViewport();
  const box = (await profile(page).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(heading(page, "Your profile")).toBeFocused();
  await page.getByRole("button", { name: "See what Rewise knows" }).click();
  await expect(heading(page, "What Rewise knows about you")).toBeFocused();
  await page.goBack();
  await expect(heading(page, "Your profile")).toBeVisible();
  await page.goBack();
  await expect(reportHeading(page)).toBeVisible();
  await expect.poll(() => reportScroll(page)).toBe(250);
  // And stays there: WebKit moved it a few hundred ms later when focus went back to the profile button.
  await page.waitForTimeout(600);
  expect(await reportScroll(page)).toBe(250);

  // Nothing left over in history: one back closes the report, the next leaves the app.
  await page.goBack();
  await expect(newSessionButton(page)).toBeVisible();
  await page.goBack();
  await expect.poll(() => page.url()).toBe("about:blank");
});

test("top bar: changing class is a page the back gesture closes, and the chip follows Settings", async ({ page }) => {
  await onboard(page);
  await openNewSession(page);
  const chip = page.getByRole("button", { name: /Change class/ });
  await chip.click();
  await expect(heading(page, "Which class are you in?")).toBeFocused();
  await page.goBack();
  await expect(startButton(page)).toBeVisible();
  await expect(chip).toBeFocused();

  await chip.click();
  await page.getByRole("radio", { name: "Class 8" }).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(chip).toHaveAccessibleName(/^Class 8\b/);

  await settings(page).click();
  await page.getByLabel("Class", { exact: true }).selectOption({ label: "Class 9" });
  await back(page).click();
  await expect(chip).toHaveAccessibleName(/^Class 9\b/);

  await toSessions(page).click();
  await expect(newSessionButton(page)).toBeVisible();
  await page.goBack();
  await expect.poll(() => page.url()).toBe("about:blank");
});

test.describe("microphone not yet allowed", () => {
  test.use({ permissions: [] });

  test("top bar: the microphone screen has Back and Settings, and starts at its top", async ({ page }) => {
    await onboard(page);
    await openNewSession(page);
    await page.evaluate(() => window.scrollTo(0, 400));
    await startButton(page).click();
    // Which of the two the screen says depends on whether this browser asks or has already refused.
    const asking = page.getByRole("heading", { level: 1, name: /^(Rewise needs your microphone|Microphone is blocked)$/ });
    await expect(asking).toBeInViewport();
    await settings(page).click();
    await expect(heading(page, "Settings")).toBeFocused();
    await back(page).click();
    await expect(asking).toBeVisible();
    await back(page).click();
    await expect(startButton(page)).toBeVisible();
  });
});
