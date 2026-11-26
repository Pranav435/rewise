import { expect, test } from "@playwright/test";
import { onboard } from "./helpers/steps";

test("home page shows the Rewise heading", async ({ page }) => {
  await onboard(page);
  await expect(page.getByRole("heading", { name: /rewise/i })).toBeVisible();
});

test("GET /api/health", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.ok()).toBe(true);
  expect(await res.json()).toEqual({ ok: true });
});
