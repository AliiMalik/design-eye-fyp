import { expect, test, type Page } from "@playwright/test";

import {
  acceptNextConfirm,
  fixture,
  loginViaUi,
  registerViaApi,
  uploadAndWaitForResult,
  type TestUser,
} from "./helpers";

test.describe.serial("A/B comparison and multi-screen flows", () => {
  let user: TestUser;
  let page: Page;

  test.beforeAll(async ({ browser, request }) => {
    user = await registerViaApi(request, "compare");
    page = await browser.newPage();
    await loginViaUi(page, user);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("compare two analysed designs and download the comparison report", async () => {
    await uploadAndWaitForResult(page, "dashboard.png");
    await uploadAndWaitForResult(page, "analysis.png");

    await page.goto("/compare");
    const a = page.getByLabel("Design A");
    const b = page.getByLabel("Design B");
    await a.selectOption({ index: 1 });
    await b.selectOption({ index: 1 });
    await page.getByRole("button", { name: "Compare", exact: true }).click();

    await expect(page.getByText("What the numbers say")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/[+-]?\d+\.\d pts/).first()).toBeVisible();

    const download = page.waitForEvent("download", { timeout: 90_000 });
    await page.getByRole("button", { name: /report|PDF/i }).first().click();
    expect((await download).suggestedFilename()).toMatch(/\.pdf$/);
  });

  test("a 3-screen PDF is analysed as one flow and reviewed in one go", async () => {
    await page.goto("/upload");
    await page.locator('input[type="file"]').setInputFiles(fixture("flow-3-screens.pdf"));
    await page.getByRole("button", { name: "Analyse every screen" }).click();

    await expect(page).toHaveURL(/\/batches\/[0-9a-f-]{36}/, { timeout: 60_000 });
    await expect(page.getByText("Clarity across the flow")).toBeVisible({ timeout: 150_000 });
    await expect(page.getByRole("link", { name: "Open full analysis" })).toHaveCount(3, {
      timeout: 150_000,
    });

    await page.getByRole("button", { name: /review/i }).first().click();
    await expect(page.getByText("Flow reviewed.")).toBeVisible({ timeout: 120_000 });

    const download = page.waitForEvent("download", { timeout: 90_000 });
    await page.getByRole("button", { name: /report|PDF/i }).first().click();
    expect((await download).suggestedFilename()).toMatch(/\.pdf$/);
  });

  test("deleting the flow removes its screens", async () => {
    acceptNextConfirm(page);
    await page.getByRole("button", { name: /Delete/ }).first().click();
    await expect(page.getByText("Flow deleted.")).toBeVisible();
  });
});
