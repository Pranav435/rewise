import { expect, test } from "./helpers/test";
import { createAccount, onboard, peekUntil, startSession, stopSession, waitForReport } from "./helpers/steps";

test("accounts: without an account the report says it isn't saved, and it is gone after a reload", async ({ page }) => {
  await onboard(page, "/?speech=fast");
  await expect(page.getByRole("heading", { name: "You're not signed in" })).toBeVisible();
  await startSession(page);
  await peekUntil(page, "stomata kya karte hain");
  await stopSession(page);
  await waitForReport(page);
  await expect(page.getByRole("heading", { name: "This report isn't saved" })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Start session" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your sessions" })).toHaveCount(0);
});

test("accounts: Google and Microsoft wait for their keys; email sign-up, profile, sign out and back in", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /Continue with Google/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: /Continue with Microsoft/ })).toBeDisabled();

  const email = await createAccount(page);
  await page.getByRole("button", { name: "Got it" }).click();
  await page.getByRole("radio", { name: "Class 10" }).check();
  await page.getByRole("button", { name: "Save" }).click();

  // Profile: board and language, and the syllabus Rewise will use.
  await page.getByRole("button", { name: "Your profile" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your profile" })).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
  await page.getByLabel("Board").selectOption("cbse");
  await page.getByLabel("Language you speak in sessions").selectOption("en");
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
  await expect(page.getByLabel("Language you speak in sessions")).toHaveValue("en");
});

test("accounts: a wrong password is refused with a plain message", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Email").fill("nobody-here@example.com");
  await page.getByLabel("Password", { exact: true }).fill("not the password");
  await page.locator("form").getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toHaveText("That email and password don't match an account.");
});
