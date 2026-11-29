import { expect, test } from "./helpers/test";
import { onboard, startSession } from "./helpers/steps";

interface Probe {
  valvesAt: number | null;
  counterAt: number | null;
  counterBeforeValves: boolean;
  doubtTextBeforeValves: boolean;
}

test("AC4: counter increments within 2 s of the doubt segment, not before", async ({ page }) => {
  await onboard(page, "/?fixture=g15-heart-doubt-negation&speech=fast");
  await startSession(page);
  await page.getByRole("button", { name: "Peek" }).click();
  // Poll in the page so the timing is measured where the DOM changes, not over CDP round trips.
  await page.evaluate(() => {
    const probe: Probe = { valvesAt: null, counterAt: null, counterBeforeValves: false, doubtTextBeforeValves: false };
    (window as unknown as { __probe: Probe }).__probe = probe;
    const tick = () => {
      const peek = document.querySelector("#peek-panel")?.textContent ?? "";
      const count = document.querySelector(".session__count")?.textContent ?? "";
      const hasValves = peek.includes("valves");
      const hasCounter = /1 doubt parked/.test(count);
      const now = performance.now();
      if (hasValves && probe.valvesAt === null) probe.valvesAt = now;
      if (hasCounter && probe.counterAt === null) probe.counterAt = now;
      if (hasCounter && !hasValves) probe.counterBeforeValves = true;
      if (peek.includes("doubt clear ho gaya") && count.trim() !== "" && !hasValves) probe.doubtTextBeforeValves = true;
      requestAnimationFrame(tick);
    };
    tick();
  });
  await expect(page.getByText("1 doubt parked")).toBeVisible({ timeout: 15_000 });
  const probe = await page.evaluate(() => (window as unknown as { __probe: Probe }).__probe);
  expect(probe.valvesAt, "valves segment appeared in Peek").not.toBeNull();
  expect(probe.counterBeforeValves, "counter appeared before the valves segment").toBe(false);
  expect(probe.doubtTextBeforeValves, "negated 'doubt clear ho gaya' segment moved the counter").toBe(false);
  expect(probe.counterAt! - probe.valvesAt!).toBeLessThanOrEqual(2000);
  await expect(page.getByText(/doubts? parked/)).toHaveCount(1);
  await expect(page.getByText("1 doubt parked")).toBeVisible();
});

test("AC4: the word 'doubt' without a question parks nothing", async ({ page }) => {
  await onboard(page, "/?fixture=g04-1857-doubt-word-no-question&speech=fast");
  await startSession(page);
  await page.getByRole("button", { name: "Peek" }).click();
  await expect(page.locator("#peek-panel")).toContainText("Rani Lakshmibai", { timeout: 15_000 });
  // let any late increment land
  await page.waitForTimeout(1000);
  await expect(page.getByText(/doubts? parked/)).toHaveCount(0);
});

test("AC4: a doubt parked in Tamil script ticks the counter", async ({ page }) => {
  await onboard(page, "/?fixture=g16-ohms-law-tamil&speech=fast");
  await startSession(page);
  await expect(page.getByText("1 doubt parked")).toBeVisible({ timeout: 15_000 });
});
