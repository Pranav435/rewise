import { expect, type Page } from "@playwright/test";

/** Fresh-start onboarding: dismiss the privacy note and pick Class 10. Leaves the home screen. */
export async function onboard(page: Page, url = "/"): Promise<void> {
  await page.goto(url);
  await page.getByRole("button", { name: "Got it" }).click();
  await page.getByRole("radio", { name: "Class 10" }).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(startButton(page)).toBeVisible();
}

/** Phones show one workspace panel at a time: open the Sources tab (a no-op where all panels show). */
export async function openSources(page: Page): Promise<void> {
  const tab = page.getByRole("tab", { name: "Sources" });
  if (await tab.isVisible()) await tab.click();
}

export const startButton = (page: Page) => page.getByRole("button", { name: "Start session" });
export const stopButton = (page: Page) => page.getByRole("button", { name: "Stop session" });
export const reportHeading = (page: Page) => page.locator("#report-heading");

/** Tap Start and wait for the session screen (listening). */
export async function startSession(page: Page): Promise<void> {
  await startButton(page).click();
  await expect(page.getByText("Listening", { exact: true })).toBeVisible({ timeout: 10_000 });
}

export async function stopSession(page: Page): Promise<void> {
  await stopButton(page).click();
}

/** Opens Peek and waits until the transcript panel contains `text`. */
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
export async function runSessionToReport(page: Page, query = "speech=fast"): Promise<void> {
  await onboard(page, `/?${query}`);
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
