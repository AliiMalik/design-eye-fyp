import { expect, test, type Page } from "@playwright/test";

import {
  API_URL,
  analysedAsset,
  apiToken,
  logOutViaUi,
  loginViaUi,
  registerViaApi,
  type TestUser,
} from "./helpers";
import { settle, trackRequests } from "./screen-checks";

/**
 * The ways a live deployment breaks that the journey specs don't exercise:
 * console errors, small screens, dark mode, dead sessions, hostile profile
 * text, an unreachable API, and deep links.
 */

const PUBLIC_PAGES = ["/", "/login", "/register", "/forgot-password", "/reset-password"];
const APP_PAGES = ["/dashboard", "/upload", "/compare", "/projects", "/settings", "/extension"];
const FAKE_ID = "00000000-0000-4000-8000-000000000000";

/** Collect uncaught exceptions and console errors for the life of the page. */
function watchErrors(page: Page): string[] {
  trackRequests(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    // A 401/403/404 the app handles on purpose is logged by the browser, not by us.
    if (/status of (401|403|404)/.test(text)) return;
    errors.push(`console: ${text.slice(0, 200)}`);
  });
  return errors;
}

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

test.describe("public pages", () => {
  for (const path of PUBLIC_PAGES) {
    test(`${path} loads with no errors`, async ({ page }) => {
      const errors = watchErrors(page);
      const res = await page.goto(path);
      expect(res?.status()).toBeLessThan(400);
      await settle(page);
      await expect(page.getByText("This page didn’t load")).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }

  // A phone on a slow network shows the form well before the code behind it.
  // Submitting then once put the email and password in the address bar.
  for (const path of ["/login", "/register", "/forgot-password", "/reset-password"]) {
    test(`${path} cannot be submitted before its code has loaded`, async ({ page }) => {
      await page.route(/\/_next\/static\/.*\.js/, (route) => route.abort());
      await page.goto(path, { waitUntil: "domcontentloaded" });
      const field = page.locator("form input:not([type=checkbox])").last();
      await field.fill("typed-too-early");
      await expect(page.locator("form button[type=submit]")).toBeDisabled();
      await field.press("Enter");
      await page.waitForTimeout(500);
      expect(new URL(page.url()).search).toBe("");
    });
  }

  test("an unknown address shows the 404 page", async ({ page }) => {
    const res = await page.goto("/no-such-page-here");
    expect(res?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: /couldn.t find that page/i })).toBeVisible();
  });

  test("the extension download is served", async ({ request }) => {
    const res = await request.get("/designeye-extension.zip");
    expect(res.status()).toBe(200);
    const body = await res.body();
    expect(body.subarray(0, 2).toString()).toBe("PK");
  });

  for (const path of [...APP_PAGES, `/results/${FAKE_ID}`, `/batches/${FAKE_ID}`, `/projects/${FAKE_ID}`]) {
    test(`signed out, ${path} sends you to log in`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
    });
  }
});

test.describe("signed in", () => {
  let user: TestUser;
  let assetId: string;

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    user = await registerViaApi(page.request, "hardening");
    assetId = await analysedAsset(page.request, user);
    await page.close();
  });

  const allPages = () => [...APP_PAGES, `/results/${assetId}`];

  test("every workspace page loads with no errors", async ({ page }) => {
    const errors = watchErrors(page);
    await loginViaUi(page, user);
    // Leaving mid-preload cancels it, and Safari logs that as an error.
    await settle(page);
    for (const path of allPages()) {
      await page.goto(path);
      await settle(page);
      await expect(page.getByText("This page didn’t load"), path).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });

  for (const [label, size] of [
    ["phone", { width: 375, height: 812 }],
    ["small phone", { width: 320, height: 640 }],
    ["tablet", { width: 768, height: 1024 }],
  ] as const) {
    test(`nothing scrolls sideways on a ${label} (${size.width}px)`, async ({ page }) => {
      await page.setViewportSize(size);
      const offenders: string[] = [];
      for (const path of PUBLIC_PAGES) {
        await page.goto(path);
        await settle(page);
        const over = await horizontalOverflow(page);
        if (over > 1) offenders.push(`${path} +${over}px`);
      }
      await loginViaUi(page, user);
      for (const path of allPages()) {
        await page.goto(path);
        await settle(page);
        const over = await horizontalOverflow(page);
        if (over > 1) offenders.push(`${path} +${over}px`);
      }
      expect(offenders).toEqual([]);
    });
  }

  test("dark mode renders every page without errors", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    const errors = watchErrors(page);
    await loginViaUi(page, user);
    // Leaving mid-preload cancels it, and Safari logs that as an error.
    await settle(page);
    for (const path of [...PUBLIC_PAGES.slice(0, 1), ...allPages()]) {
      await page.goto(path);
      await settle(page);
      await expect(page.locator("html")).toHaveClass(/dark/);
    }
    expect(errors).toEqual([]);
  });

  test("an expired access token is refreshed silently", async ({ page }) => {
    await loginViaUi(page, user);
    await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("designeye-auth") ?? "{}");
      raw.state.accessToken = "expired.or.forged.token";
      localStorage.setItem("designeye-auth", JSON.stringify(raw));
    });
    await page.goto("/dashboard");
    await settle(page);
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText(/couldn.t load your workspace/i)).toHaveCount(0);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("designeye-auth") ?? "{}"));
    expect(stored.state.accessToken).not.toBe("expired.or.forged.token");
  });

  test("a dead session goes to log in and says why", async ({ page }) => {
    await loginViaUi(page, user);
    await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("designeye-auth") ?? "{}");
      raw.state.accessToken = "dead.access.token";
      raw.state.refreshToken = "dead.refresh.token";
      localStorage.setItem("designeye-auth", JSON.stringify(raw));
    });
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
    await expect(page.getByText("Your session expired. Please log in again.")).toBeVisible();
  });

  test("a display name containing markup is shown as text, never run", async ({ page }) => {
    const token = await apiToken(page.request, user);
    const name = `<img src=x onerror="window.__pwned=1">Ali`;
    const res = await page.request.patch(`${API_URL}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { display_name: name },
    });
    expect(res.status()).toBe(200);
    await loginViaUi(page, user);
    for (const path of ["/dashboard", "/settings"]) {
      await page.goto(path);
      await settle(page);
      expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    }
    await expect(page.getByText(name).first()).toBeAttached();
  });

  test("a result's images all load from storage", async ({ page }) => {
    await loginViaUi(page, user);
    await page.goto(`/results/${assetId}`);
    await expect(page.getByText(/Clarity Score: [\d.]+ out of 100/)).toBeVisible();
    await settle(page);
    const broken = await page.evaluate(() =>
      Array.from(document.images)
        .filter((img) => img.complete && img.naturalWidth === 0 && !img.src.startsWith("data:"))
        .map((img) => img.src),
    );
    expect(broken).toEqual([]);
  });

  test("a login typed before the page's code arrives still signs in", async ({ page }) => {
    await page.route(/\/_next\/static\/.*\.js/, async (route) => {
      await new Promise((done) => setTimeout(done, 2_000));
      await route.continue().catch(() => undefined);
    });
    await page.goto("/login", { waitUntil: "commit" });
    await page.getByLabel("Email address").fill(user.email);
    await page.getByLabel("Password", { exact: true }).fill(user.password);
    await expect(page.getByRole("button", { name: "Log in to workspace" })).toBeDisabled();
    await page.getByRole("button", { name: "Log in to workspace" }).click();
    await expect(page).toHaveURL(/\/(dashboard|welcome)/, { timeout: 45_000 });
    expect(page.url()).not.toContain("password");
  });

  test("a link to a deleted or unknown result is handled", async ({ page }) => {
    const errors = watchErrors(page);
    await loginViaUi(page, user);
    // Leaving mid-preload cancels it, and Safari logs that as an error.
    await settle(page);
    await page.goto(`/results/${FAKE_ID}`);
    await settle(page);
    await expect(page.getByText("This page didn’t load")).toHaveCount(0);
    await expect(page.getByText(/isn.t ready|not found|couldn.t find|removed/i).first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("when the API is unreachable the app says so instead of crashing", async ({ page }) => {
    await loginViaUi(page, user);
    await page.route(`${API_URL}/**`, (route) => route.abort("connectionrefused"));
    await page.goto("/dashboard");
    await page.waitForTimeout(8_000);
    await expect(page.getByText("This page didn’t load")).toHaveCount(0);
    await expect(page.getByText(/couldn.t load|try again|unavailable|offline/i).first()).toBeVisible();
  });

  test("after logging out, Back does not reveal the workspace", async ({ page }) => {
    await loginViaUi(page, user);
    await page.goto("/dashboard");
    await settle(page);
    await logOutViaUi(page);
    await expect(page).toHaveURL(/\/(login)?$/, { timeout: 15_000 });
    await page.goBack();
    await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
  });
});
