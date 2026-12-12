import { expect, type Page } from "@playwright/test";

/** How a test uses Rewise: without an account (nothing kept between visits) or with a fresh account (kept). */
export type Who = "guest" | "account";

/** The sign-in screen: continue without an account. The app restarts on the same address. */
export async function continueAsGuest(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Continue without an account" }).click();
  await expect(page.getByRole("button", { name: "Got it" })).toBeVisible();
}

let accounts = 0;
/** The sign-in screen: create a new account with email and password. The app restarts signed in. */
export async function createAccount(page: Page): Promise<string> {
  const email = `e2e-${Date.now().toString(36)}-${process.pid}-${++accounts}@example.com`;
  await page.getByRole("group", { name: "Sign in or create an account" }).getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Your name").fill("Test Student");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
  await page.locator("form").getByRole("button", { name: "Create account" }).last().click();
  await expect(page.getByRole("button", { name: "Got it" })).toBeVisible({ timeout: 15_000 });
  return email;
}

/**
 * Fresh-start onboarding: choose how to use Rewise, dismiss the privacy note and pick Class 10. Leaves the student's
 * sessions, where the app opens. Tests that need reports to outlive a reload pass "account".
 */
export async function onboard(page: Page, url = "/", who: Who = "guest"): Promise<void> {
  await page.goto(url);
  if (who === "account") await createAccount(page);
  else await continueAsGuest(page);
  await page.getByRole("button", { name: "Got it" }).click();
  await page.getByRole("radio", { name: "Class 10" }).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(newSessionButton(page)).toBeVisible();
}

/** From the student's sessions to a new session: the workspace with Start, notes and study tools. */
export async function openNewSession(page: Page): Promise<void> {
  await newSessionButton(page).click();
  await expect(startButton(page)).toBeVisible();
}

/** On a new session already, or open one from the sessions page. */
export async function ensureNewSession(page: Page): Promise<void> {
  await expect(newSessionButton(page).or(startButton(page))).toBeVisible();
  if (await newSessionButton(page).isVisible()) await openNewSession(page);
}

/** Phones show one workspace panel at a time: open the Notes tab (a no-op where all panels show). */
export async function openNotes(page: Page): Promise<void> {
  await ensureNewSession(page);
  const tab = page.getByRole("tab", { name: "Notes" });
  if (await tab.isVisible()) await tab.click();
}

/**
 * Opens the Tools tab on phones (a no-op where all panels show) and returns the named study tool.
 * Call it once the report is on screen: home has a Tools tab too.
 */
export async function studyTool(page: Page, name: string) {
  const tab = page.getByRole("tab", { name: "Tools" });
  if (await tab.isVisible()) {
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
  }
  return page.getByRole("list", { name: "Study tools" }).getByRole("button", { name });
}

export const startButton = (page: Page) => page.getByRole("button", { name: "Start session" });
export const newSessionButton = (page: Page) => page.getByRole("button", { name: "New session" });
/** The session rows on the sessions page. */
export const sessionRows = (page: Page) => page.locator("li[data-session-id]");
export const stopButton = (page: Page) => page.getByRole("button", { name: "Stop session" });
export const reportHeading = (page: Page) => page.locator("#report-heading");

/** Tap Start (opening a new session first if on the sessions page) and wait for the session screen (listening). */
export async function startSession(page: Page): Promise<void> {
  await ensureNewSession(page);
  await startButton(page).click();
  await expect(page.getByText("Listening", { exact: true })).toBeVisible({ timeout: 10_000 });
}

export async function stopSession(page: Page): Promise<void> {
  await stopButton(page).click();
}

/** Opens Peek and waits until the transcript panel contains `text`. */
/** The last line of the g11-elodea-material fixture (evals/golden): once Peek shows it, the whole fixture was heard. */
export const G11_LAST_LINE = "40 centimetre pe bubbles 19 per minute reh gaye the.";

export async function peekUntil(page: Page, text: string | RegExp): Promise<void> {
  const toggle = page.getByRole("button", { name: "Peek" });
  // The label is stable; aria-expanded carries the state. Only open, never toggle closed.
  if ((await toggle.isVisible()) && (await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(page.locator("#peek-panel")).toContainText(text, { timeout: 15_000 });
}

export async function waitForReport(page: Page, name: string | RegExp = "Your report"): Promise<void> {
  await expect(reportHeading(page)).toHaveText(name, { timeout: 30_000 });
  // The "analysing" skeleton shares the heading; the full report is done when the Done button exists.
  if (name === "Your report") await expect(page.getByRole("button", { name: "Done" })).toBeVisible({ timeout: 30_000 });
}

/** Onboard, run a whole mock session (fast speech) and wait for the report. */
export async function runSessionToReport(page: Page, query = "speech=fast", who: Who = "guest"): Promise<void> {
  await onboard(page, `/?${query}`, who);
  await startSession(page);
  await peekUntil(page, "stomata kya karte hain");
  await stopSession(page);
  await waitForReport(page);
}

/** Asserts the four fixture-1 call-outs on the report screen. */
export async function expectFixture1CallOuts(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 2, name: "Photosynthesis" })).toBeVisible();
  await expect(page.getByText("Getting there", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "Solid" })).toBeVisible();
  await expect(page.getByText(/Plants make glucose from carbon dioxide and water/)).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "Missed" })).toBeVisible();
  await expect(page.getByText(/Chlorophyll in the chloroplasts/)).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "Wrong" })).toBeVisible();
  await expect(page.getByText(/Oxygen is released as a by-product/)).toBeVisible();
  await expect(page.getByText(/leaves ke stomata se bahar jaati hai/)).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "What do stomata do?" })).toBeVisible();
  await expect(page.getByText(/Stomata leaf pe tiny pores/)).toBeVisible();
}

/** Instruments getUserMedia so tests can tell whether it was ever called. */
export const GUM_INSTRUMENT = () => {
  const w = window as unknown as { __gum: number };
  w.__gum = 0;
  const md = navigator.mediaDevices;
  if (md?.getUserMedia) {
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = (...args: Parameters<typeof orig>) => {
      w.__gum++;
      return orig(...args);
    };
  }
};

/** Waits until at least `n` segments of any session are persisted in IndexedDB. */
export async function waitForStoredSegments(page: Page, n: number): Promise<void> {
  await page.waitForFunction(
    (min) =>
      new Promise<boolean>((resolve) => {
        const req = indexedDB.open("rewise");
        req.onerror = () => resolve(false);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("segments")) {
            db.close();
            resolve(false);
            return;
          }
          const c = db.transaction("segments").objectStore("segments").count();
          c.onsuccess = () => {
            db.close();
            resolve(c.result >= min);
          };
          c.onerror = () => {
            db.close();
            resolve(false);
          };
        };
      }),
    n,
    { timeout: 15_000 },
  );
}
