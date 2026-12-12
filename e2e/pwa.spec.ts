import { expect, ONE_BROWSER, test } from "./helpers/test";
import type { Page } from "@playwright/test";

interface Icon { src: string; sizes: string; type: string; purpose?: string }
interface Manifest {
  id: string; name: string; short_name: string; description: string; start_url: string; scope: string;
  display: string; orientation: string; lang: string; categories: string[];
  theme_color: string; background_color: string; icons: Icon[];
  shortcuts: Array<{ name: string; short_name: string; url: string; icons: Icon[] }>;
}

/** PNG width/height live in the IHDR chunk. */
function pngSize(buf: Buffer): { w: number; h: number } {
  expect(buf.subarray(1, 4).toString()).toBe("PNG");
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

/** A fresh profile starts on the class picker; choose one so Home shows. Idempotent. */
async function reachHome(page: Page) {
  // First visit: the sign-in screen. Without an account is enough here.
  const chooser = page.getByRole("button", { name: "Continue without an account" });
  if (await chooser.waitFor({ state: "visible", timeout: 3000 }).then(() => true, () => false)) {
    await chooser.click();
    await page.getByRole("button", { name: "Got it" }).click();
  }
  // Home renders for a beat before settings load, so wait for the picker rather than test it once.
  const picked = await page
    .getByRole("radio", { name: "Class 8" })
    .check({ timeout: 3000, force: true })
    .then(() => true, () => false);
  if (picked) await page.getByRole("button", { name: "Save" }).click();
  // Home: the student's sessions, or (the Start shortcut, /?start=1) a new session.
  await expect(page.getByRole("button", { name: "New session" }).or(page.getByRole("button", { name: "Start session" }))).toBeVisible();
}

test.describe("manifest and icons", ONE_BROWSER, () => {
  test("manifest has every required field", async ({ request }) => {
    const res = await request.get("/manifest.webmanifest");
    expect(res.status()).toBe(200);
    const m = (await res.json()) as Manifest;
    expect(m).toMatchObject({
      id: "/", name: "Rewise", short_name: "Rewise", start_url: "/?source=pwa", scope: "/",
      display: "standalone", orientation: "portrait", lang: "en", categories: ["education"],
    });
    expect(m.description.length).toBeGreaterThan(10);
    expect(m.theme_color).toBe("#ffffff");
    expect(m.background_color).toBe("#f5f7fa");
    expect(m.icons.find((i) => i.sizes === "192x192" && i.purpose === "any")).toBeTruthy();
    expect(m.icons.find((i) => i.sizes === "512x512" && i.purpose === "any")).toBeTruthy();
    expect(m.icons.find((i) => i.sizes === "512x512" && i.purpose === "maskable")).toBeTruthy();
    expect(m.shortcuts).toHaveLength(1);
    expect(m.shortcuts[0]).toMatchObject({ name: "Start session", short_name: "Start", url: "/?start=1" });
    expect(m.shortcuts[0]!.icons[0]!.sizes).toBe("96x96");
  });

  test("every icon URL returns a PNG of the declared size", async ({ request }) => {
    const m = (await (await request.get("/manifest.webmanifest")).json()) as Manifest;
    const icons = [...m.icons, ...m.shortcuts.flatMap((s) => s.icons), { src: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }];
    for (const icon of icons) {
      const res = await request.get(icon.src);
      expect(res.status(), icon.src).toBe(200);
      expect(res.headers()["content-type"]).toContain("image/png");
      const { w, h } = pngSize(await res.body());
      expect(`${w}x${h}`, icon.src).toBe(icon.sizes);
    }
  });

  test("page links the manifest, icons and both theme-color metas", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "/icons/apple-touch-icon.png");
    await expect(page.locator('meta[name="theme-color"][media="(prefers-color-scheme: light)"]')).toHaveCount(1);
    await expect(page.locator('meta[name="theme-color"][media="(prefers-color-scheme: dark)"]')).toHaveCount(1);
  });
});

test.describe("service worker and offline", () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName === "webkit", "Playwright WebKit does not run service workers reliably");
  });

  test("a service worker controls the page after one reload", async ({ page }) => {
    // Needs registerRewiseServiceWorker() to be called from src/client/main.tsx.
    await page.goto("/");
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.active?.state ?? "none")), { timeout: 15_000 })
      .toBe("activated");
    await page.reload();
    expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  });

  async function installWorker(page: Page) {
    await page.goto("/");
    await reachHome(page);
    // Fallback so the offline checks still run before main.tsx wires registerRewiseServiceWorker().
    await page.evaluate(async () => {
      if (!(await navigator.serviceWorker.getRegistration())) await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  }

  test("the home screen renders with the network off", async ({ page, context }) => {
    await installWorker(page);
    await context.setOffline(true);
    await page.reload();
    await reachHome(page);
  });

  test("the sample report opens offline", async ({ page, context }) => {
    await installWorker(page);
    await context.setOffline(true);
    await page.reload();
    await page.getByRole("button", { name: "See a sample report" }).click();
    await expect(page.getByRole("heading", { name: "Your report" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Photosynthesis" })).toBeVisible();
    // The install sheet never appears on the sample.
    await page.waitForTimeout(1800);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("API calls are never served from the cache", async ({ page, context }) => {
    await installWorker(page);
    await context.setOffline(true);
    const failed = await page.evaluate(() => fetch("/api/health").then(() => false, () => true));
    expect(failed).toBe(true);
  });
});

test("the Start shortcut URL focuses Start and still needs a tap", async ({ page }) => {
  await page.goto("/?start=1");
  await reachHome(page);
  await page.goto("/?start=1");
  await expect(page.getByText("Tap Start when you're ready")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start session" })).toBeFocused();
});

test("a first visit that cannot download the app says so and offers a reload", async ({ page }) => {
  // The shell paints; the app bundle never arrives (a dropped connection before the service worker holds it).
  await page.route(/\/assets\/main-[^/]+\.js$/, (r) => r.abort("internetdisconnected"));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("Rewise couldn't finish loading.");
  await page.unroute(/\/assets\/main-[^/]+\.js$/);
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(page.getByRole("button", { name: "Continue without an account" })).toBeVisible();
});
