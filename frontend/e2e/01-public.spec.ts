import { expect, test } from "@playwright/test";

import { API_URL, siteNavLink, siteThemeToggle } from "./helpers";

test.describe("public site", () => {
  test("the API is up and the model is loaded", async ({ request }) => {
    const res = await request.get(`${API_URL}/health`);
    expect(res.ok()).toBeTruthy();
    const body = (await res.json()) as { status: string; model_loaded: boolean; db: boolean };
    expect(body.status).toBe("ok");
    expect(body.model_loaded).toBe(true);
    expect(body.db).toBe(true);
  });

  test("landing page renders its hero and calls to action", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("through users");
    await expect(page.getByRole("link", { name: "Get started free" })).toBeVisible();

    await page.getByRole("link", { name: "Get started free" }).click();
    await expect(page).toHaveURL(/\/register$/);
    await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();

    // On a phone the nav's Log in lives in the menu; it must still get there.
    await page.goto("/");
    const login = await siteNavLink(page, "Log in");
    await expect(login).toBeVisible();
    await login.click();
    await expect(page).toHaveURL(/\/login$/);
  });

  test("every in-page anchor on the landing page points at a section that exists", async ({ page }) => {
    await page.goto("/");
    const hrefs = await page
      .locator('a[href^="#"]')
      .evaluateAll((links) => links.map((a) => a.getAttribute("href") ?? ""));
    for (const href of new Set(hrefs.filter((h) => h.length > 1))) {
      await expect(page.locator(href), `missing section for ${href}`).toHaveCount(1);
    }
  });

  test("a signed-out visitor is sent to the login page from the app", async ({ page }) => {
    for (const path of ["/dashboard", "/upload", "/projects", "/compare", "/settings"]) {
      await page.goto(path);
      await expect(page, `guard on ${path}`).toHaveURL(/\/login/);
    }
  });

  test("dark theme toggle works and survives a reload", async ({ page }) => {
    await page.goto("/");
    const toggle = await siteThemeToggle(page, "dark");
    // The icon only renders once React has hydrated; a click before that lands
    // on server HTML with no handler attached.
    await expect(toggle.locator("svg")).toBeVisible();
    await toggle.click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await (await siteThemeToggle(page, "light")).click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
  });
});
