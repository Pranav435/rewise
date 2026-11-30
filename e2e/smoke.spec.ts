import { expect, test } from "./helpers/test";
import { onboard } from "./helpers/steps";

test("home opens on the student's sessions", async ({ page }) => {
  await onboard(page);
  await expect(page.getByRole("heading", { level: 1, name: "Your sessions" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New session" })).toBeVisible();
});

test("GET /api/health", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.ok()).toBe(true);
  expect(await res.json()).toEqual({ ok: true });
});
