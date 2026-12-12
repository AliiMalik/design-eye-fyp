import path from "node:path";

import { expect, type APIRequestContext, type Page } from "@playwright/test";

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

/** Accept the browser confirm() that guards every delete in the app. */
export function acceptNextConfirm(page: Page): void {
  page.once("dialog", (dialog) => void dialog.accept());
}
