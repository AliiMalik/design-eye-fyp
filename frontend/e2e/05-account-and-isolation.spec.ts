import { expect, test } from "@playwright/test";

import {
  API_URL,
  apiToken,
  fixture,
  loginViaUi,
  registerViaApi,
  uploadAndWaitForResult,
} from "./helpers";

test.describe("account settings", () => {
  test("profile name and bio are saved", async ({ page, request }) => {
    const user = await registerViaApi(request, "profile");
    await loginViaUi(page, user);
    await page.goto("/settings");

    await page.getByLabel("Full name").fill("Renamed Visitor");
    await page.getByLabel("Short bio").fill("Testing DesignEye at the open house.");
    await page.getByRole("button", { name: /Save/ }).first().click();
    await expect(page.getByText("Profile updated.")).toBeVisible();

    await page.reload();
    await expect(page.getByLabel("Full name")).toHaveValue("Renamed Visitor");
  });

  test("changing the password asks you to log in again with the new one", async ({ page, request }) => {
    const user = await registerViaApi(request, "passwd");
    await loginViaUi(page, user);
    await page.goto("/settings");

    const fresh = "E2e-Changed-Pass-2026!";
    await page.getByLabel("Current password").fill(user.password);
    await page.getByLabel("New password", { exact: true }).fill(fresh);
    await page.getByLabel("Confirm new password").fill(fresh);
    await page.getByRole("button", { name: /Update password/ }).click();

    await expect(page).toHaveURL(/\/login/);
    await loginViaUi(page, { ...user, password: fresh });
  });

  test("a profile picture can be added", async ({ page, request }) => {
    const user = await registerViaApi(request, "avatar");
    await loginViaUi(page, user);
    await page.goto("/settings");
    await page.locator('input[type="file"]').first().setInputFiles(fixture("phone.png"));
    // "Remove" only appears once a picture is set.
    await expect(page.getByRole("button", { name: "Remove" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Remove" })).toBeVisible();
  });
});

test.describe("privacy between accounts", () => {
  test("one user cannot open or fetch another user's analysis", async ({ page, request }) => {
    const owner = await registerViaApi(request, "owner");
    await loginViaUi(page, owner);
    const assetId = await uploadAndWaitForResult(page, "analysis.png");

    const intruder = await registerViaApi(request, "intruder");
    const token = await apiToken(request, intruder);
    const res = await request.get(`${API_URL}/results/${assetId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status()).toBe(403);

    await page.getByRole("button", { name: "Log out" }).click();
    await loginViaUi(page, intruder);
    await page.goto(`/results/${assetId}`);
    await expect(page.getByRole("heading", { name: "This analysis belongs to another account" })).toBeVisible();
  });

  test("the API refuses a request with no token", async ({ request }) => {
    const res = await request.get(`${API_URL}/projects`);
    expect(res.status()).toBe(401);
  });
});
