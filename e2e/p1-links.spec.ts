import { expect, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import { onboard, openSources, startSession, stopSession } from "./helpers/steps";

const linkInput = (page: Page) => page.getByLabel("or paste a link (web page or YouTube)");

test("P1 links: a pasted link becomes ready notes and reaches /api/analyse as kind link", async ({ page }) => {
  await onboard(page, "/?fixture=g11-elodea-material&speech=fast");
  await openSources(page);
  await linkInput(page).fill("https://example.com/elodea-notes");
  await page.getByRole("button", { name: "Add link" }).click();
  await expect(page.getByText("From a link")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Lab 4: Light intensity/)).toBeVisible();

  await startSession(page);
  const toggle = page.getByRole("button", { name: "Peek" });
  if (await toggle.isVisible()) await toggle.click();
  await expect(page.locator("#peek-panel")).not.toBeEmpty({ timeout: 20_000 });
  await page.waitForTimeout(3000);
  const reqPromise = page.waitForRequest((r) => r.url().includes("/api/analyse") && r.method() === "POST");
  await stopSession(page);
  const body = (await reqPromise).postDataJSON() as { material: { kind: string; url: string; facts: unknown[] } | null };
  expect(body.material?.kind).toBe("link");
  expect(body.material?.url).toBe("https://example.com/elodea-notes");
  expect(body.material!.facts.length).toBeGreaterThan(0);
});

test("P1 links: Enter submits, and a scheme-less address works", async ({ page }) => {
  await onboard(page);
  await openSources(page);
  await linkInput(page).fill("example.com/elodea-notes");
  await linkInput(page).press("Enter");
  await expect(page.getByText("From a link")).toBeVisible({ timeout: 15_000 });
});

test("P1 links: an invalid link shows a plain inline message and sends nothing", async ({ page }) => {
  let posted = 0;
  page.on("request", (r) => {
    if (r.url().includes("/api/material/link")) posted++;
  });
  await onboard(page);
  await openSources(page);
  await linkInput(page).fill("not a link");
  await page.getByRole("button", { name: "Add link" }).click();
  await expect(page.getByText("That doesn't look like a web link.")).toBeVisible();
  await expect(linkInput(page)).toHaveAttribute("aria-invalid", "true");
  expect(posted).toBe(0);
});

test("P1 links: the server refusing a private address shows its message", async ({ page }) => {
  await onboard(page);
  await openSources(page);
  await linkInput(page).fill("http://192.168.0.10/notes");
  await page.getByRole("button", { name: "Add link" }).click();
  await expect(page.locator(".notice").getByText("That link can't be opened.")).toBeVisible({ timeout: 20_000 });
});
