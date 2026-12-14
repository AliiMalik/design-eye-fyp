import fs from "node:fs";
import path from "node:path";

import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

export const API_URL = process.env.E2E_API_URL ?? "http://localhost:8000/api/v1";
export const FIXTURES = path.join(__dirname, "fixtures");
export const PASSWORD = "E2e-Strong-Pass-2026!";

export function fixture(name: string): string {
  return path.join(FIXTURES, name);
}

/** A unique address per run, on a TLD email-validator accepts (see CLAUDE.md). */
export function uniqueEmail(tag: string): string {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  return `e2e.${tag}.${stamp}@designeye.dev`;
}

export interface TestUser {
  email: string;
  password: string;
  name: string;
}

/** Create an account through the API: fast setup for specs that are not about sign-up. */
export async function registerViaApi(request: APIRequestContext, tag: string): Promise<TestUser> {
  const user: TestUser = { email: uniqueEmail(tag), password: PASSWORD, name: `E2E ${tag}` };
  const res = await request.post(`${API_URL}/auth/register`, {
    data: { email: user.email, password: user.password, display_name: user.name },
  });
  expect(res.status(), await res.text()).toBe(201);
  return user;
}

export async function apiToken(request: APIRequestContext, user: TestUser): Promise<string> {
  const res = await request.post(`${API_URL}/auth/login`, {
    data: { email: user.email, password: user.password },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const body = (await res.json()) as { access_token: string };
  return body.access_token;
}

/** Log in through the real form and wait for the workspace. */
export async function loginViaUi(page: Page, user: TestUser): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Log in to workspace" }).click();
  await expect(page).toHaveURL(/\/(dashboard|welcome)/, { timeout: 30_000 });
}

/**
 * Upload one file from the Upload page and wait until the app lands on its result.
 * Returns the asset id taken from the result URL.
 */
export async function uploadAndWaitForResult(page: Page, file: string): Promise<string> {
  await page.goto("/upload");
  await page.locator('input[type="file"]').setInputFiles(fixture(file));
  await page.getByRole("button", { name: /^Analyse (mockup|first screen)/ }).click();
  await expect(page).toHaveURL(/\/results\/[0-9a-f-]{36}/, { timeout: 150_000 });
  await expect(page.getByText(/Clarity Score: [\d.]+ out of 100/)).toBeVisible();
  return page.url().split("/results/")[1].split(/[?#]/)[0];
}

/** Upload one design through the API and return its id once analysed. */
export async function analysedAsset(
  request: APIRequestContext,
  user: TestUser,
  file = "dashboard.png",
): Promise<string> {
  const token = await apiToken(request, user);
  const res = await request.post(`${API_URL}/upload`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      file: { name: file, mimeType: "image/png", buffer: fs.readFileSync(fixture(file)) },
    },
  });
  expect(res.status(), await res.text()).toBe(202);
  const { asset_id: assetId, task_id: taskId } = (await res.json()) as { asset_id: string; task_id: string };
  await expect
    .poll(async () => {
      const s = await request.get(`${API_URL}/status/${taskId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return ((await s.json()) as { status: string }).status;
    }, { timeout: 180_000, intervals: [2_000] })
    .toBe("complete");
  return assetId;
}

/** Accept the browser confirm() that guards every delete in the app. */
export function acceptNextConfirm(page: Page): void {
  page.once("dialog", (dialog) => void dialog.accept());
}

// ---------------------------------------------------------------------------
// Viewport-aware navigation. Specs never branch on the device themselves: the
// same journey runs on a desktop and a phone, and only these helpers know that
// a phone reaches the same controls through a menu.
// ---------------------------------------------------------------------------

/** Tailwind's lg: below it the workspace sidebar is a drawer behind "Open navigation". */
const DRAWER_BELOW = 1024;
/** Tailwind's sm: below it the landing nav folds Log in and the theme switch into its menu. */
const SITE_MENU_BELOW = 640;

function viewportWidth(page: Page): number {
  return page.viewportSize()?.width ?? DRAWER_BELOW;
}

/** Whether the workspace navigation sits behind the hamburger at this viewport. */
export function hasDrawerNav(page: Page): boolean {
  return viewportWidth(page) < DRAWER_BELOW;
}

/** The drawer's toggle button, labelled the same on every build that has shipped. */
export function navToggle(page: Page): Locator {
  return page.getByRole("button", { name: /^(Open|Close) navigation$/ });
}

/** The workspace navigation the user can currently see, sidebar or drawer. */
export function visibleNav(page: Page): Locator {
  return page.locator("aside").filter({ visible: true });
}

/**
 * Bring the workspace navigation on screen and return it: the fixed sidebar on
 * a desktop, the drawer the hamburger opens on anything narrower.
 */
export async function openAppNav(page: Page): Promise<Locator> {
  const nav = visibleNav(page);
  if (hasDrawerNav(page)) {
    // A tap that lands before hydration has no handler yet, so retry it.
    await expect(async () => {
      if ((await nav.count()) === 0) await navToggle(page).click();
      await expect(nav.getByRole("button", { name: "Log out" })).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
  }
  await expect(nav.getByRole("button", { name: "Log out" })).toBeVisible();
  return nav;
}

/** Log out the way a user would on this viewport. */
export async function logOutViaUi(page: Page): Promise<void> {
  const nav = await openAppNav(page);
  await nav.getByRole("button", { name: "Log out" }).click();
  // The app takes itself to /login once the session is revoked. A test that
  // navigates before then races it, and WebKit fails that page.goto with
  // "interrupted by another navigation".
  await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Log in to workspace" })).toBeVisible();
}

/** On a phone, open the landing page's full-screen menu; a no-op where the nav is unfolded. */
export async function openSiteMenuIfFolded(page: Page): Promise<void> {
  if (viewportWidth(page) >= SITE_MENU_BELOW) return;
  const toggle = page.getByRole("button", { name: /^(Open|Close) menu$/ });
  await expect(async () => {
    if ((await toggle.getAttribute("aria-label")) === "Open menu") await toggle.click();
    await expect(page.getByRole("button", { name: "Close menu" })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

/**
 * The landing page's nav link with this name, as the visitor reaches it: in the
 * nav bar on a wide screen, in the full-screen menu on a phone. Several links on
 * the page share these names, so on a phone the menu's is the one on top.
 */
export async function siteNavLink(page: Page, name: string): Promise<Locator> {
  if (viewportWidth(page) >= SITE_MENU_BELOW) {
    return page.getByRole("navigation").getByRole("link", { name, exact: true });
  }
  await openSiteMenuIfFolded(page);
  return onTopOf(page.getByRole("link", { name, exact: true }));
}

/** The landing page's theme switch, opening the phone menu it lives in if need be. */
export async function siteThemeToggle(page: Page, to: "dark" | "light"): Promise<Locator> {
  await openSiteMenuIfFolded(page);
  return page.getByRole("button", { name: `Switch to ${to} theme` }).filter({ visible: true });
}

/**
 * Whether a finger aimed at the centre of this element would land on it: the
 * point is inside the viewport and nothing (a sticky header, an overlay) is
 * drawn over it. The Next dev-tools badge only exists on a dev server.
 */
export async function isUncovered(el: Locator): Promise<boolean> {
  return el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return false;
    const hit = document.elementFromPoint(x, y);
    if (!hit) return false;
    return hit === node || node.contains(hit) || hit.tagName.toLowerCase() === "nextjs-portal";
  });
}

/** The first match a finger could actually reach, retried while menus animate in. */
export async function onTopOf(matches: Locator): Promise<Locator> {
  let found: Locator | undefined;
  await expect(async () => {
    const count = await matches.count();
    for (let i = 0; i < count && !found; i++) {
      if (await isUncovered(matches.nth(i))) found = matches.nth(i);
    }
    expect(found, "no reachable match").toBeDefined();
  }).toPass({ timeout: 15_000 });
  return found ?? matches.first();
}
