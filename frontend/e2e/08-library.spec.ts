import { expect, test, type Page } from "@playwright/test";

import {
  API_URL,
  acceptNextConfirm,
  analysedAsset,
  apiToken,
  loginViaUi,
  registerViaApi,
  type TestUser,
} from "./helpers";

/**
 * A library bigger than one screenful. Every case here shipped broken once and
 * passed the other specs, because they only ever own one or two designs.
 */
const DESIGNS = 9;
const PAGE_SIZE = 8;

/** Rows that are in the page but still invisible, e.g. stuck mid-reveal. */
async function invisibleRows(page: Page, selector: string): Promise<number> {
  return page.locator(selector).evaluateAll(
    (rows) =>
      rows.filter((row) => {
        let opacity = 1;
        for (let el: Element | null = row; el; el = el.parentElement) {
          opacity *= Number(getComputedStyle(el).opacity);
        }
        return opacity < 0.99;
      }).length,
  );
}

test.describe.serial("a library longer than one page", () => {
  const ROWS = 'main button[aria-label^="Delete "]';
  let user: TestUser;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(420_000);
    page = await browser.newPage();
    user = await registerViaApi(page.request, "library");
    for (let i = 0; i < DESIGNS; i++) {
      await analysedAsset(page.request, user, i === 0 ? "phone.png" : "dashboard.png");
    }
    const headers = { Authorization: `Bearer ${await apiToken(page.request, user)}` };
    for (let i = 1; i <= 6; i++) {
      const res = await page.request.post(`${API_URL}/projects`, {
        headers,
        data: { title: `Client ${i}` },
      });
      expect(res.ok()).toBeTruthy();
    }
    await loginViaUi(page, user);
    await page.goto("/projects");
  });

  test.afterAll(async () => {
    await page.close();
  });

  const expectRows = async (count: number) => {
    await expect(page.locator(ROWS)).toHaveCount(count);
    await page.locator(ROWS).last().scrollIntoViewIfNeeded();
    await expect.poll(() => invisibleRows(page, ROWS)).toBe(0);
  };

  test("paging back to a page already loaded shows its rows", async () => {
    await expectRows(PAGE_SIZE);
    await page.getByRole("button", { name: "Next" }).click();
    await expectRows(DESIGNS - PAGE_SIZE);
    await page.getByRole("button", { name: "Previous" }).click();
    await expectRows(PAGE_SIZE);
  });

  test("search reaches designs on other pages and clears cleanly", async () => {
    // The first upload is the oldest, so it is the one alone on page 2.
    const search = page.getByLabel("Search by file name");
    await search.fill("phone");
    await expectRows(1);
    await search.fill("");
    await expectRows(PAGE_SIZE);
  });

  test("every project is reachable, not just the newest five", async () => {
    const links = page.locator('main a[href^="/projects/"]');
    await expect(links).toHaveCount(5);
    await page.getByRole("button", { name: /^Show all \d+/ }).click();
    // Six created here, plus the default the uploads went to.
    await expect(links).toHaveCount(7);
  });

  test("Enter creates a project from the inline form", async () => {
    await page.getByRole("button", { name: "New project" }).click();
    await page.keyboard.type("Made with Enter");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("link", { name: /Made with Enter/ })).toBeVisible();
  });

  test("a mockup added from a project lands in that project", async () => {
    await page.getByRole("link", { name: /Made with Enter/ }).click();
    await page.getByRole("link", { name: "Upload a mockup" }).click();
    await expect(page).toHaveURL(/\/upload\?project=/);
    await page.locator('input[type="file"]').setInputFiles("e2e/fixtures/phone.png");
    await expect(page.getByLabel(/project/i).locator("option:checked")).toHaveText("Made with Enter");
  });

  test("deleting the last row of the last page steps back a page", async () => {
    await page.goto("/projects");
    await expectRows(PAGE_SIZE);
    await page.getByRole("button", { name: "Next" }).click();
    await expectRows(1);
    acceptNextConfirm(page);
    await page.locator(ROWS).first().click();
    await expectRows(PAGE_SIZE);
  });

  test("one press of Compare saves one comparison, and it is visible", async () => {
    await page.goto("/compare");
    const history = page.locator("main button").filter({ hasText: " vs " });
    const a = page.getByLabel("Design A");
    const b = page.getByLabel("Design B");
    await expect(a.locator("option")).toHaveCount(PAGE_SIZE + 1);

    for (const saved of [1, 2]) {
      // Each picker leaves out the other's choice, so its options shift.
      await a.selectOption({ index: saved });
      await b.selectOption({ index: saved + 2 });
      const compare = page.getByRole("button", { name: "Compare", exact: true });
      await compare.click();
      await expect(history).toHaveCount(saved);
      await compare.click();
      await expect(page.getByText("This comparison is already on screen.").first()).toBeVisible();
      await expect(history).toHaveCount(saved);
      await history.first().scrollIntoViewIfNeeded();
      await expect.poll(() => invisibleRows(page, 'main button:has-text(" vs ")')).toBe(0);
    }
  });
});

test("zooming with ctrl and the wheel zooms the design, not the page", async ({ page }) => {
  const user = await registerViaApi(page.request, "zoom");
  const assetId = await analysedAsset(page.request, user);
  await loginViaUi(page, user);
  await page.goto(`/results/${assetId}`);
  const canvas = page.locator("canvas").first();
  await canvas.scrollIntoViewIfNeeded();

  const prevented = await canvas.evaluate((el) => {
    const wheel = new WheelEvent("wheel", {
      deltaY: -100,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(wheel);
    return wheel.defaultPrevented;
  });
  expect(prevented).toBe(true);
});

test("labels over a light screenshot keep a solid backing in dark mode", async ({ page }) => {
  const user = await registerViaApi(page.request, "labels");
  await analysedAsset(page.request, user);
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await loginViaUi(page, user);
  await page.goto("/dashboard");

  // The badge tint is 10% opaque in dark mode, so without a backing its pale
  // text sits directly on the design. axe cannot judge text over an image.
  const backing = page.locator("main span.absolute").filter({ hasText: "complete" }).first();
  await expect(backing).toBeVisible();
  const colour = await backing.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(colour).toMatch(/^rgb\(/);
});

test("the menu and tab title still say where you are on nested pages", async ({ page }) => {
  const user = await registerViaApi(page.request, "nested");
  const assetId = await analysedAsset(page.request, user);
  await loginViaUi(page, user);

  await page.goto(`/results/${assetId}`);
  const current = page.locator('a[aria-current="page"]').filter({ hasText: "My Projects" });
  await expect(current.first()).toBeAttached();

  await page.goto("/projects");
  await page.getByRole("link", { name: /My Uploads/ }).first().click();
  await expect(page).toHaveTitle("Project · DesignEye");
});
