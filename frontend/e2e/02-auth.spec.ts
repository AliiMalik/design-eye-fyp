import { expect, test } from "@playwright/test";

import { API_URL, PASSWORD, loginViaUi, registerViaApi, uniqueEmail } from "./helpers";

test.describe("accounts", () => {
  test("sign up, finish the welcome step, log out and log back in", async ({ page }) => {
    const email = uniqueEmail("signup");

    await page.goto("/register");
    await page.getByLabel("Full name").fill("Open House Visitor");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Confirm password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();

    await expect(page).toHaveURL(/\/welcome/);
    await expect(page.getByRole("heading", { name: /Welcome, Open/ })).toBeVisible();
    await page.getByRole("button", { name: /Go to my workspace/ }).click();

    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByRole("heading", { name: /Welcome, Open/ })).toBeVisible();

    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page).toHaveURL(/\/(login|$)/);

    // The protected pages are closed again once the session is gone.
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login/);

    await loginViaUi(page, { email, password: PASSWORD, name: "Open House Visitor" });
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test("a duplicate e-mail is refused with a readable message", async ({ page, request }) => {
    const user = await registerViaApi(request, "dupe");
    await page.goto("/register");
    await page.getByLabel("Full name").fill("Someone Else");
    await page.getByLabel("Email address").fill(user.email.toUpperCase());
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Confirm password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText(/already in use/i)).toBeVisible();
    await expect(page).toHaveURL(/\/register/);
  });

  test("a wrong password is refused without saying whether the account exists", async ({ page, request }) => {
    const user = await registerViaApi(request, "wrongpw");
    await page.goto("/login");
    await page.getByLabel("Email address").fill(user.email);
    await page.getByLabel("Password", { exact: true }).fill("not-the-password-1A!");
    await page.getByRole("button", { name: "Log in to workspace" }).click();
    await expect(page.getByText("Invalid email or password.")).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test("forgot password answers the same way for any address", async ({ page, request }) => {
    const user = await registerViaApi(request, "forgot");

    for (const email of [user.email, uniqueEmail("nobody")]) {
      await page.goto("/forgot-password");
      await page.getByLabel("Email address").fill(email);
      await page.getByRole("button", { name: "Send reset link" }).click();
      await expect(page.getByText(/If that email is registered/)).toBeVisible();
    }

    // Walk the whole reset only where the server hands the token back
    // (EXPOSE_RESET_TOKEN=true); a deployment with it off has no way to finish.
    const res = await request.post(`${API_URL}/auth/reset-password`, { data: { email: user.email } });
    const { reset_token: token } = (await res.json()) as { reset_token: string | null };
    test.skip(!token, "EXPOSE_RESET_TOKEN is off on this server");

    const fresh = "E2e-Reset-Pass-2026!";
    await page.goto(`/reset-password?token=${encodeURIComponent(token ?? "")}`);
    await page.getByLabel("New password", { exact: true }).fill(fresh);
    await page.getByLabel(/Confirm/).fill(fresh);
    await page.getByRole("button", { name: /reset|update|save/i }).click();
    await expect(page).toHaveURL(/\/login/);
    await loginViaUi(page, { ...user, password: fresh });
  });
});
