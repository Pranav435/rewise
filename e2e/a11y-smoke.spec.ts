import { expect, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import { onboard, openNewSession, runSessionToReport, startButton, startSession, stopButton } from "./helpers/steps";

test.use({ viewport: { width: 360, height: 640 } });

async function noHorizontalScroll(page: Page, where: string): Promise<void> {
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const m = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }));
  expect(m.sw, `${where} at 200% text: scrollWidth ${m.sw} vs clientWidth ${m.cw}`).toBeLessThanOrEqual(m.cw + 1);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
}

async function undersizedButtons(page: Page, skip: RegExp): Promise<string[]> {
  return page.evaluate((skipSrc) => {
    const skipRe = new RegExp(skipSrc);
    const out: string[] = [];
    for (const b of Array.from(document.querySelectorAll("button"))) {
      const r = b.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const name = (b.getAttribute("aria-label") ?? b.textContent ?? "").trim();
      if (skipRe.test(name)) continue;
      if (r.width < 48 || r.height < 48) out.push(`${name || "(unnamed)"} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return out;
  }, skip.source);
}

/** Visible text set smaller than 13px: the floor for anything a student has to read. */
async function tinyText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = (n.textContent ?? "").trim();
      const el = n.parentElement;
      if (!text || !el || el.closest(".visually-hidden, [hidden], [aria-hidden='true']")) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size < 13) out.push(`${text.slice(0, 40)} (${size}px)`);
    }
    return out;
  });
}

async function unnamedButtons(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      Array.from(document.querySelectorAll("button")).filter((b) => {
        const label = b.getAttribute("aria-label") ?? b.getAttribute("aria-labelledby");
        return !label && !(b.textContent ?? "").trim();
      }).length,
  );
}

test("a11y: the sessions page", async ({ page }) => {
  await onboard(page);
  expect(await unnamedButtons(page), "buttons without a name").toBe(0);
  expect(await undersizedButtons(page, /^$/), "buttons under 48x48").toEqual([]);
  expect(await tinyText(page), "text under 13px").toEqual([]);
  await noHorizontalScroll(page, "sessions");
});

test("a11y: new session", async ({ page }) => {
  await onboard(page);
  await openNewSession(page);
  expect(await unnamedButtons(page), "buttons without a name").toBe(0);
  const box = (await startButton(page).boundingBox())!;
  // Big enough to hit with the phone on the desk, not a banner: 56px.
  expect(box.height, "Start height").toBeGreaterThanOrEqual(56);
  expect(box.height, "Start height").toBeLessThanOrEqual(64);
  expect(box.y, "Start in bottom 40%").toBeGreaterThanOrEqual(640 * 0.6);
  expect(await undersizedButtons(page, /^Start session$/), "buttons under 48x48").toEqual([]);
  expect(await tinyText(page), "text under 13px").toEqual([]);
  await noHorizontalScroll(page, "home");
});

test("a11y: no text under 13px on the report or its study tools", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "See a sample report" }).click();
  await expect(page.locator("#report-heading")).toHaveText("Your report");
  expect(await tinyText(page), "report text under 13px").toEqual([]);
  const tools = page.getByRole("tab", { name: "Tools" });
  if (await tools.isVisible()) await tools.click();
  expect(await tinyText(page), "study tools text under 13px").toEqual([]);
});

test("a11y: session screen", async ({ page }) => {
  await onboard(page, "/?speech=fast");
  await startSession(page);
  expect(await unnamedButtons(page), "buttons without a name").toBe(0);
  const box = (await stopButton(page).boundingBox())!;
  expect(box.height, "Stop height").toBeGreaterThanOrEqual(56);
  expect(box.y, "Stop in bottom 40%").toBeGreaterThanOrEqual(640 * 0.6);
  expect(await undersizedButtons(page, /^Stop session$/), "buttons under 48x48").toEqual([]);
  await noHorizontalScroll(page, "session");
});

test("a11y: report screen", async ({ page }) => {
  await runSessionToReport(page);
  expect(await unnamedButtons(page), "buttons without a name").toBe(0);
  const levels = await page.evaluate(() =>
    Array.from(document.querySelectorAll("h1,h2,h3,h4,h5,h6")).map((h) => Number(h.tagName[1])),
  );
  expect(levels[0], "first heading is h1").toBe(1);
  expect(levels.filter((l) => l === 1), "exactly one h1").toHaveLength(1);
  levels.forEach((l, i) => {
    if (i > 0) expect(l - levels[i - 1]!, `heading jump at #${i} (${levels.join(",")})`).toBeLessThanOrEqual(1);
  });
  expect(levels, "h3 only after an h2").not.toContain(0);
  expect(await undersizedButtons(page, /^$/), "buttons under 48x48").toEqual([]);
  await noHorizontalScroll(page, "report");
});
