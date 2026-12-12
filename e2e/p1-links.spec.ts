import { expect, ONE_BROWSER, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import { G11_LAST_LINE, onboard, openNotes, peekUntil, startSession, stopSession } from "./helpers/steps";

const linkInput = (page: Page) => page.getByLabel("or paste a link (web page or YouTube)");

test("P1 links: a pasted link becomes ready notes and reaches /api/analyse as kind link", ONE_BROWSER, async ({ page }) => {
  await onboard(page, "/?fixture=g11-elodea-material&speech=fast");
  await openNotes(page);
  await linkInput(page).fill("https://example.com/elodea-notes");
  await page.getByRole("button", { name: "Add link" }).click();
  await expect(page.getByText("From a link")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Lab 4: Light intensity/)).toBeVisible();

  await startSession(page);
  await peekUntil(page, G11_LAST_LINE); // the whole fixture was heard
  const reqPromise = page.waitForRequest((r) => r.url().includes("/api/analyse") && r.method() === "POST");
  await stopSession(page);
  const body = (await reqPromise).postDataJSON() as { material: { kind: string; url: string; facts: unknown[] } | null };
  expect(body.material?.kind).toBe("link");
  expect(body.material?.url).toBe("https://example.com/elodea-notes");
  expect(body.material!.facts.length).toBeGreaterThan(0);
});

test("P1 links: Enter submits, and a scheme-less address works", ONE_BROWSER, async ({ page }) => {
  await onboard(page);
  await openNotes(page);
  await linkInput(page).fill("example.com/elodea-notes");
  await linkInput(page).press("Enter");
  await expect(page.getByText("From a link")).toBeVisible({ timeout: 15_000 });
});

test("P1 links: an invalid link shows a plain inline message and sends nothing", ONE_BROWSER, async ({ page }) => {
  let posted = 0;
  page.on("request", (r) => {
    if (r.url().includes("/api/material/link")) posted++;
  });
  await onboard(page);
  await openNotes(page);
  await linkInput(page).fill("not a link");
  await page.getByRole("button", { name: "Add link" }).click();
  await expect(page.getByText("That doesn't look like a web link.")).toBeVisible();
  await expect(linkInput(page)).toHaveAttribute("aria-invalid", "true");
  expect(posted).toBe(0);
});

test("P1 links: the server refusing a private address shows its message", ONE_BROWSER, async ({ page }) => {
  await onboard(page);
  await openNotes(page);
  await linkInput(page).fill("http://192.168.0.10/notes");
  await page.getByRole("button", { name: "Add link" }).click();
  await expect(page.locator(".notice").getByText("That link can't be opened.")).toBeVisible({ timeout: 20_000 });
});
