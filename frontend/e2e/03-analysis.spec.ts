import { expect, test, type Page } from "@playwright/test";

import {
  API_URL,
  acceptNextConfirm,
  apiToken,
  fixture,
  loginViaUi,
  registerViaApi,
  uploadAndWaitForResult,
  type TestUser,
} from "./helpers";

/**
 * The core journey a visitor takes at the stand: upload a design, read the
 * heatmap and scores, get suggestions, take the results away, then tidy up.
 * Serial, one account, so later steps build on the first analysis.
 */
test.describe.serial("single-design analysis", () => {
  let user: TestUser;
  let page: Page;
  let assetId = "";

  test.beforeAll(async ({ browser, request }) => {
    user = await registerViaApi(request, "analysis");
    page = await browser.newPage();
    await loginViaUi(page, user);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("upload a PNG and land on its result", async () => {
    assetId = await uploadAndWaitForResult(page, "dashboard.png");
    await expect(page.getByRole("heading", { name: "dashboard.png" })).toBeVisible();
    // Freshly analysed, so the timestamp must not read as hours old.
    await expect(page.getByText(/analysed (just now|\dm ago)/)).toBeVisible();
  });

  test("the result shows a heatmap, five focus points and every view mode", async () => {
    await expect(page.getByText("Predictive focus order")).toBeVisible();
    const viewer = page.locator("main");
    for (const mode of ["Heatmap", "Focus order", "Original", "Both"]) {
      await viewer.getByRole("button", { name: mode, exact: true }).click();
    }
    await expect(page.getByText(/x \d+ · y \d+/)).toHaveCount(5);
    const heatmap = page.locator('img[src*="heatmap"], canvas').first();
    await expect(heatmap).toBeVisible();
  });

  test("the replay plays and downloads as a GIF", async () => {
    await page.getByRole("button", { name: "Watch the replay" }).click();
    await expect(page.getByText(/simulation|predicted/i).first()).toBeVisible();
    const download = page.waitForEvent("download", { timeout: 90_000 });
    await page.getByRole("button", { name: "GIF", exact: true }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.gif$/);
  });

  test("AI suggestions are generated from the numbers", async () => {
    await page.getByRole("button", { name: "Both", exact: true }).click();
    const generate = page.getByRole("button", { name: /^(Generate suggestions|Regenerate)$/ });
    await generate.scrollIntoViewIfNeeded();
    await generate.click();
    await expect(page.getByText(/^(high|medium|low)$/).first()).toBeVisible({ timeout: 120_000 });
  });

  test("the PDF report downloads", async () => {
    const download = page.waitForEvent("download", { timeout: 90_000 });
    await page.getByRole("button", { name: /Export PDF/ }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.pdf$/);
  });

  test("rerun re-analyses without a new upload", async () => {
    await page.getByRole("button", { name: "Rerun" }).click();
    await expect(page.getByText("Re-analysis queued.")).toBeVisible();
    // Wait to leave first: the old result stays on screen until the route
    // changes, and its score would satisfy the next check straight away.
    await expect(page).toHaveURL(/\/upload\?task=/);
    await expect(page).toHaveURL(new RegExp(`/results/${assetId}`), { timeout: 120_000 });
    await expect(page.getByText(/Clarity Score: [\d.]+ out of 100/)).toBeVisible({ timeout: 120_000 });
  });

  test("a dark design is detected and compensated", async () => {
    const darkId = await uploadAndWaitForResult(page, "dashboard-dark.png");
    // The page no longer explains this, so read the recorded theme from the API.
    const token = await apiToken(page.request, user);
    const res = await page.request.get(`${API_URL}/results/${darkId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(((await res.json()) as { ui_theme: string }).ui_theme).toBe("dark");
  });

  test("a long page is scored one screen at a time", async () => {
    await uploadAndWaitForResult(page, "long-page.jpg");
    await expect(page.getByText("Screen by screen")).toBeVisible();
  });

  test("a tall phone screen is analysed", async () => {
    await uploadAndWaitForResult(page, "phone.png");
  });

  test("an SVG is rasterised and analysed", async () => {
    await page.goto("/upload");
    await page.locator('input[type="file"]').setInputFiles(fixture("simple.svg"));
    await page.getByRole("button", { name: "Analyse mockup" }).click();
    // SVG needs the native Cairo library. The Docker image installs it; a bare
    // Windows dev machine usually has not, and the app then says so plainly.
    const unavailable = page.getByText(/SVG rasterisation is unavailable/);
    const scored = page.getByText(/Clarity Score: [\d.]+ out of 100/);
    await expect(scored.or(unavailable)).toBeVisible({ timeout: 150_000 });
    test.skip(await unavailable.isVisible(), "no Cairo library on this server (the Docker image has it)");
    await expect(page).toHaveURL(/\/results\/[0-9a-f-]{36}/);
  });

  test("a text file renamed .png is refused before anything is stored", async () => {
    await page.goto("/upload");
    await page.locator('input[type="file"]').setInputFiles(fixture("not-an-image.png"));
    const analyse = page.getByRole("button", { name: "Analyse mockup" });
    if (await analyse.isEnabled()) await analyse.click();
    await expect(page.getByText(/Invalid file format/)).toBeVisible();
    await expect(page).toHaveURL(/\/upload/);
  });

  test("the dashboard and project list show the work", async () => {
    await page.goto("/dashboard");
    await expect(page.getByText("dashboard.png").first()).toBeVisible();
    await page.goto("/projects");
    await expect(page.getByText("dashboard.png").first()).toBeVisible();
  });

  test("deleting an analysis removes it everywhere", async () => {
    await page.goto(`/results/${assetId}`);
    acceptNextConfirm(page);
    await page.getByRole("button", { name: "Delete" }).click();
    await expect(page.getByText("Analysis deleted.")).toBeVisible();
    // The app is on its way there; leaving sooner collides with it.
    await expect(page).toHaveURL(/\/projects$/);
    await page.goto(`/results/${assetId}`);
    await expect(page.getByText(/may have been removed/)).toBeVisible();
  });
});
