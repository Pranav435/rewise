import { expect, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import fixtureRaw from "../fixtures/reports/g01-photosynthesis.report.json" with { type: "json" };
import {
  expectFixture1CallOuts,
  onboard,
  peekUntil,
  reportHeading,
  runSessionToReport,
  sessionRows,
  startSession,
  stopSession,
  waitForReport,
} from "./helpers/steps";

const sessionsHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "Your sessions" });
const rows = sessionRows;

/** Opens the ⋯ menu of the row at `index` and picks `item`. A menu opens at once or not at all: fail in 5 s, by name. */
async function pick(page: Page, index: number, item: string): Promise<void> {
  await rows(page).nth(index).getByRole("button", { name: /^Options for the session/ }).click();
  await expect(page.getByRole("menu"), "the ⋯ menu opened").toBeVisible({ timeout: 5000 });
  await page.getByRole("menuitem", { name: item }).click();
}

test("P1 history: Done lands on the sessions; two sessions, newest first, open the older, back, delete one", async ({ page }) => {
  await runSessionToReport(page, undefined, "account");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(sessionsHeading(page)).toBeVisible();
  await expect(rows(page)).toHaveCount(1);

  await startSession(page);
  await peekUntil(page, "stomata kya karte hain");
  await stopSession(page);
  await waitForReport(page);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(rows(page)).toHaveCount(2);

  // Open the older row's report, then go back to the list.
  await rows(page).nth(1).getByRole("button").first().click();
  await expect(reportHeading(page)).toHaveText("Your report");
  await expectFixture1CallOuts(page);
  await page.goBack();
  await expect(sessionsHeading(page)).toBeVisible();
  await expect(rows(page)).toHaveCount(2);

  // Delete the older (second) row from its menu: confirm sheet, then one row remains and focus is on the heading.
  await pick(page, 1, "Delete");
  const sheet = page.getByRole("dialog", { name: "Delete this session?" });
  await expect(sheet).toContainText("removed from this phone, and the report from your account.");
  await sheet.getByRole("button", { name: "Delete" }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(sessionsHeading(page)).toBeFocused();
  await expect(page.locator("#rewise-announcer")).toHaveText("Session deleted.");

  await page.reload();
  await expect(rows(page)).toHaveCount(1);
});

test("P1 library: a category, a move, a pin and a name survive a reload and reach the account", async ({ page }) => {
  await runSessionToReport(page, undefined, "account");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(rows(page)).toHaveCount(1);

  // The ⋯ menu from the keyboard, in a real browser: focus moves into it, arrows move, Escape returns to the button.
  const options = rows(page).first().getByRole("button", { name: /^Options for the session/ });
  await options.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Pin to top" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(options).toBeFocused();

  await page.getByRole("button", { name: "New category" }).click();
  await page.getByLabel("Category name").fill("Biology");
  await page.getByRole("button", { name: "Make category" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Biology" })).toBeVisible();

  await pick(page, 0, "Move to category");
  await page.getByRole("dialog", { name: "Move to a category" }).getByRole("button", { name: "Biology" }).click();
  const biology = page.locator("section", { has: page.getByRole("heading", { level: 2, name: "Biology" }) });
  await expect(biology.locator("li[data-session-id]")).toHaveCount(1);
  // Focus follows the session to its new place once the move is drawn; a tap on ⋯ then still opens its menu (WebKit
  // used to drop it when focus arrived before the row was drawn there).
  await expect(biology.getByRole("button", { name: /^Options for the session/ })).toBeFocused();

  await pick(page, 0, "Rename");
  await page.getByLabel("Session name").fill("Before the unit test");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(rows(page).first()).toContainText("Before the unit test");

  await pick(page, 0, "Pin to top");
  const pinned = page.locator("section", { has: page.getByRole("heading", { level: 2, name: "Pinned" }) });
  await expect(pinned).toContainText("Biology"); // a pinned session says which category it is in

  await page.reload();
  await expect(pinned.locator("li[data-session-id]")).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Before the unit test");
  await expect(page.getByRole("heading", { level: 2, name: "Biology" })).toBeVisible();

  await expect
    .poll(async () => ((await (await page.request.get("/api/sync/library")).json()) as { library: { categories: Array<{ name: string }> } | null }).library?.categories.map((c) => c.name), { timeout: 10_000 })
    .toEqual(["Biology"]);
});

test("P1 history: 200 worst-case sessions, every one listed, no overflow at 360 px and 200% text", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await onboard(page, "/", "account");
  // The seeded sessions belong to this account; keep the 200 uploads that would follow off the server.
  await page.route("**/api/sync/reports/*", (r) =>
    r.request().method() === "PUT" ? r.fulfill({ contentType: "application/json", body: '{"ok":true}' }) : r.fallback(),
  );
  const owner = await page.evaluate(() => `user:${JSON.parse(localStorage.getItem("rewise:account") ?? "{}").user.id}`);

  const report = fixtureRaw;
  await page.evaluate(async ({ base, owner }) => {
    const titles = [
      "Photosynthesis".repeat(30),
      "प्रकाश संश्लेषण और पौधों में श्वसन की प्रक्रिया का विस्तृत वर्णन और उदाहरण",
      "Respiration, Digestion, Excretion, Circulation, Reproduction, Heredity",
      "A",
    ];
    const open = indexedDB.open("rewise");
    const db: IDBDatabase = await new Promise((res, rej) => {
      open.onsuccess = () => res(open.result);
      open.onerror = () => rej(open.error);
    });
    const tx = db.transaction(["sessions", "reports"], "readwrite");
    const now = Date.now();
    for (let i = 0; i < 200; i++) {
      const id = `w${i}`;
      const pending = i % 9 === 4;
      tx.objectStore("sessions").put({
        id,
        startedAt: now - Math.floor(i / 2) * 3_600_000,
        endedAt: now,
        durationMs: i === 3 ? 10_000 : 7_200_000,
        level: "class-10",
        status: pending ? "pending-analysis" : "analysed",
        gaps: [],
        material: null,
        doubtCount: 0,
        title: pending ? null : titles[i % titles.length],
        owner,
      });
      if (!pending) {
        const topics = Array.from({ length: 6 }, (_, k) => ({ ...base.topics[0], id: `t${k}`, band: k % 4 }));
        tx.objectStore("reports").put({ sessionId: id, savedAt: now - i, report: { ...base, sessionId: id, topics } });
      }
    }
    await new Promise((res) => (tx.oncomplete = res));
    db.close();
  }, { base: report, owner });
  await page.reload();
  await expect(sessionsHeading(page)).toBeVisible();
  await expect(rows(page)).toHaveCount(200);

  const overflow = () =>
    page.evaluate(() => {
      const doc = document.documentElement;
      const bad: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>(".session-row, .session-row *")) {
        const parent = el.parentElement;
        if (parent && el.getBoundingClientRect().right > parent.getBoundingClientRect().right + 1)
          bad.push(el.className || el.tagName);
      }
      return { page: doc.scrollWidth - doc.clientWidth, bad };
    });
  expect(await overflow()).toEqual({ page: 0, bad: [] });

  // 200% text
  await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  expect(await overflow()).toEqual({ page: 0, bad: [] });
  const tap = await rows(page).first().getByRole("button").first().boundingBox();
  expect(tap!.height).toBeGreaterThanOrEqual(48);
});
