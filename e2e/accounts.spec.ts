import { expect, test } from "./helpers/test";
import { createAccount, onboard, peekUntil, startSession, stopSession, waitForReport } from "./helpers/steps";

test("accounts: without an account the report says it isn't saved; it survives a reload, and is gone at the next visit", async ({ page, context }) => {
  await onboard(page, "/?speech=fast");
  await expect(page.getByRole("heading", { name: "You're not signed in" })).toBeVisible();
  await startSession(page);
  await peekUntil(page, "stomata kya karte hain");
  await stopSession(page);
  await waitForReport(page);
  await expect(page.getByRole("heading", { name: "This report isn't saved" })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  // Pull to refresh, an update or a discarded tab is the same visit: the report stays (C7).
  await page.reload();
  await expect(page.locator("li[data-session-id]")).toHaveCount(1);
  // A new visit (a new tab, or the app opened again) starts clean.
  await page.close();
  const next = await context.newPage();
  await next.goto("/?speech=fast");
  await expect(next.getByRole("heading", { name: "Your first session starts here" })).toBeVisible();
  await expect(next.locator("li[data-session-id]")).toHaveCount(0);
});

test("accounts: Google waits for its keys; email sign-up, profile, sign out and back in", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /Continue with Google/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: /Microsoft/ })).toHaveCount(0);

  const email = await createAccount(page);
  await page.getByRole("button", { name: "Got it" }).click();
  await page.getByRole("radio", { name: "Class 10" }).check();
  await page.getByRole("button", { name: "Save" }).click();

  // Profile: board and language, and the syllabus Rewise will use.
  await page.getByRole("button", { name: "Your profile" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your profile" })).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
  await page.getByLabel("Board").selectOption("cbse");
  await page.getByRole("button", { name: "Add a language" }).click();
  await page.getByRole("menuitem", { name: "English" }).click();
  await page.getByRole("button", { name: "Add another language" }).click();
  await page.getByRole("menuitem", { name: "Tamil (தமிழ்)" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await expect(page.getByText("Using the official syllabus:")).toBeVisible({ timeout: 15_000 });

  // Settings shows the same, read-only, with a way to the profile.
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await expect(page.getByText("CBSE", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Your profile" }).last().click();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Welcome to Rewise" })).toBeVisible();

  // Back in with the same email and password: the profile came from the account.
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
  await page.locator("form").getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Your profile" }).click();
  await expect(page.getByLabel("Board")).toHaveValue("cbse");
  const languages = page.getByRole("group", { name: "Languages you speak in sessions" });
  await expect(languages.getByRole("button", { name: /^Remove/ })).toHaveCount(2);
  await expect(languages).toContainText("English");
  await expect(languages).toContainText("Tamil (தமிழ்)");
});

test("accounts: what Rewise knows is a page of the profile, and follows the account to another device", async ({ page, browser }, testInfo) => {
  await page.goto("/");
  const email = await createAccount(page);
  await page.getByRole("button", { name: "Got it" }).click();
  await page.getByRole("radio", { name: "Class 10" }).check();
  await page.getByRole("button", { name: "Save" }).click();

  await page.getByRole("button", { name: "Your profile" }).click();
  const card = page.getByRole("region", { name: "What Rewise knows about you" });
  await expect(card.getByText("Nothing yet")).toBeVisible();
  await card.getByRole("button", { name: "See what Rewise knows" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "What Rewise knows about you" })).toBeFocused();
  await expect(page.getByText(/saved to your account/)).toBeVisible();

  await page.getByLabel("Tell Rewise something about how you study").fill("I revise with diagrams");
  await page.getByRole("button", { name: "Remember this" }).click();
  await expect(page.getByRole("region", { name: "What you told Rewise" }).getByText("I revise with diagrams")).toBeVisible();

  // The back gesture returns to the profile, on the button that opened the page.
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Your profile" })).toBeVisible();
  await expect(card.getByText("1 memory")).toBeVisible();
  await expect(card.getByRole("button", { name: "See what Rewise knows" })).toBeFocused();

  // The note reaches the account shortly after the change...
  await expect
    .poll(async () => ((await (await page.request.get("/api/sync/memory")).json()) as { memory: { memories: unknown[] } | null }).memory?.memories.length ?? 0, { timeout: 10_000 })
    .toBe(1);

  // ...so another device that signs in finds it there.
  const other = await browser.newContext({ baseURL: testInfo.project.use.baseURL, viewport: testInfo.project.use.viewport });
  try {
    const second = await other.newPage();
    await second.goto("/");
    await second.getByLabel("Email").fill(email);
    await second.getByLabel("Password", { exact: true }).fill("correct horse battery");
    await second.locator("form").getByRole("button", { name: "Sign in" }).click();
    await second.getByRole("button", { name: "Your profile" }).click();
    const there = second.getByRole("region", { name: "What Rewise knows about you" });
    await expect(there.getByText("1 memory")).toBeVisible();
    await there.getByRole("button", { name: "See what Rewise knows" }).click();
    await expect(second.getByRole("region", { name: "What you told Rewise" }).getByText("I revise with diagrams")).toBeVisible();
  } finally {
    await other.close();
  }
});

test("accounts: a wrong password is refused with a plain message", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Email").fill("nobody-here@example.com");
  await page.getByLabel("Password", { exact: true }).fill("not the password");
  await page.locator("form").getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toHaveText("That email and password don't match an account.");
});
