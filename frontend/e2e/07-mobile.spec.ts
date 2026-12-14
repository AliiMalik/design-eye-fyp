import fs from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import {
  API_URL,
  acceptNextConfirm,
  analysedAsset,
  apiToken,
  fixture,
  hasDrawerNav,
  isUncovered,
  loginViaUi,
  navToggle,
  openAppNav,
  openSiteMenuIfFolded,
  registerViaApi,
  visibleNav,
  type TestUser,
} from "./helpers";
import {
  coveredFields,
  expectHeadingClearOfHeader,
  fitsAcross,
  layoutProblems,
  settle,
  sweepLayouts,
  tooSmallToTap,
} from "./screen-checks";

/**
 * What a phone needs beyond the journeys in 01-06, which already run on every
 * project: the drawer, layout at every common phone width, tap targets, and the
 * result tools under a thumb. Runs on desktop too; the few checks that only
 * mean something on a touch screen skip themselves there.
 */

const PUBLIC_PAGES = ["/", "/login", "/register", "/forgot-password", "/reset-password"];
// /welcome is the one-off profile step after sign-up; it is still a page a phone lands on.
const APP_PAGES = ["/dashboard", "/upload", "/compare", "/projects", "/settings", "/extension", "/welcome"];

// Starts away from Dashboard so every tap is a real navigation.
const NAV = [
  { name: "Dashboard", url: /\/dashboard$/ },
  { name: "My Projects", url: /\/projects$/ },
  { name: "Upload New", url: /\/upload$/ },
  { name: "A/B Compare", url: /\/compare$/ },
  { name: "Chrome Extension", url: /\/extension$/ },
  { name: "Settings", url: /\/settings$/ },
];

const VIEW_TABS = ["Both", "Heatmap", "Focus order", "Watch the replay", "Original"];
const BRAND = /^DesignEye$/;

/** Pairs of visible links/buttons inside the landing nav bar whose boxes overlap. */
async function overlapsInSiteNav(page: Page): Promise<string[]> {
  return page.locator("header nav").first().evaluate((nav) => {
    const items = Array.from(nav.querySelectorAll<HTMLElement>("a, button")).filter(
      (el) => el.getBoundingClientRect().width > 0,
    );
    const hits: string[] = [];
    items.forEach((a, i) =>
      items.slice(i + 1).forEach((b) => {
        if (a.contains(b) || b.contains(a)) return;
        const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
        const overlap = Math.min(p.right, q.right) - Math.max(p.left, q.left);
        if (overlap > 1 && Math.min(p.bottom, q.bottom) > Math.max(p.top, q.top)) {
          const name = (el: HTMLElement) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
          hits.push(`"${name(a)}" overlaps "${name(b)}" by ${Math.round(overlap)}px`);
        }
      }),
    );
    return hits;
  });
}

test.describe("public pages on a phone", () => {
  test("no public page is cut off or scrolls sideways at any phone size", async ({ page }) => {
    expect(await sweepLayouts(page, PUBLIC_PAGES)).toEqual([]);
  });

  test("the landing nav bar fits without its items overlapping", async ({ page }) => {
    const problems: string[] = [];
    for (const width of [320, 375, 390, 414]) {
      await page.setViewportSize({ width, height: 700 });
      await page.goto("/");
      await settle(page);
      for (const hit of await overlapsInSiteNav(page)) problems.push(`@${width}: ${hit}`);
    }
    expect(problems).toEqual([]);
  });

  test("the phone menu opens, jumps to a section, and closes again", async ({ page, isMobile }) => {
    test.skip(!isMobile, "the landing nav only folds into a menu on a phone");
    await page.goto("/");
    await openSiteMenuIfFolded(page);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();

    await openSiteMenuIfFolded(page);
    await page.getByRole("link", { name: "How it works", exact: true }).filter({ visible: true }).click();
    await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
    await expect(page).toHaveURL(/#flow$/);
    // The section's heading must be on screen, not behind the floating nav.
    const heading = page.locator("#flow").getByRole("heading").first();
    await expect.poll(() => isUncovered(heading), { timeout: 10_000 }).toBe(true);
  });

  test("sign-in fields stay clear of anything fixed on an iPhone SE", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    const covered: string[] = [];
    for (const path of ["/login", "/register"]) {
      await page.goto(path);
      await settle(page);
      for (const field of await coveredFields(page)) covered.push(`${path}: ${field}`);
    }
    expect(covered).toEqual([]);
  });

  test("the sign-in controls are big enough for a thumb", async ({ page }) => {
    await page.goto("/");
    await settle(page);
    // The brand mark is a home link, not a control anyone has to hit first time.
    const header = page.locator("header");
    const small = await tooSmallToTap(
      page,
      header.getByRole("button").or(header.getByRole("link").filter({ hasNotText: BRAND })),
    );
    await page.goto("/login");
    await settle(page);
    small.push(...(await tooSmallToTap(page, page.getByRole("button", { name: "Log in to workspace" }))));
    small.push(...(await tooSmallToTap(page, page.locator("main input"))));
    expect(small).toEqual([]);
  });
});

test.describe.serial("signed in on a phone", () => {
  let user: TestUser;
  let page: Page;
  let assetId = "";
  const assets: string[] = [];

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    user = await registerViaApi(page.request, "mobile");
    await loginViaUi(page, user);
  });

  test.afterAll(async () => {
    // Remove what this run made; the account itself is kept like every other spec's.
    const token = await apiToken(page.request, user);
    const auth = { headers: { Authorization: `Bearer ${token}` } };
    const list = await page.request.get(`${API_URL}/compare`, auth);
    if (list.ok()) {
      const { comparisons } = (await list.json()) as { comparisons: { comparison_id: string }[] };
      for (const c of comparisons) await page.request.delete(`${API_URL}/compare/${c.comparison_id}`, auth);
    }
    // The flow test deletes its own flow through the UI; this catches it if that test failed first.
    const flows = await page.request.get(`${API_URL}/batches`, auth);
    if (flows.ok()) {
      const { batches } = (await flows.json()) as { batches: { batch_id: string }[] };
      for (const b of batches) await page.request.delete(`${API_URL}/batches/${b.batch_id}`, auth);
    }
    for (const id of assets) await page.request.delete(`${API_URL}/results/${id}`, auth);
    await page.close();
  });

  test("the navigation reaches every page and the header never hides its heading", async () => {
    await page.goto("/settings");
    for (const item of NAV) {
      const nav = await openAppNav(page);
      await nav.getByRole("link", { name: item.name, exact: true }).click();
      await expect(page, item.name).toHaveURL(item.url);
      if (hasDrawerNav(page)) await expect(visibleNav(page), `drawer left open on ${item.name}`).toHaveCount(0);
      await expectHeadingClearOfHeader(page);
    }
  });

  test("the drawer closes on Escape, on the backdrop, and on the current page's link", async ({ isMobile }) => {
    test.skip(!isMobile, "the sidebar is always open on a desktop");
    await page.goto("/dashboard");

    await openAppNav(page);
    await expect(navToggle(page)).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(visibleNav(page)).toHaveCount(0);
    await expect(navToggle(page)).toHaveAttribute("aria-expanded", "false");

    await openAppNav(page);
    const size = page.viewportSize() ?? { width: 390, height: 844 };
    await page.touchscreen.tap(size.width - 12, size.height / 2);
    await expect(visibleNav(page)).toHaveCount(0);

    const nav = await openAppNav(page);
    await nav.getByRole("link", { name: "Dashboard", exact: true }).click();
    await expect(visibleNav(page)).toHaveCount(0);
  });

  test("a design uploads through the phone's file picker", async () => {
    await page.goto("/upload");
    const chooser = page.waitForEvent("filechooser");
    await page.getByText("or browse files").click();
    await (await chooser).setFiles(fixture("analysis.png"));

    const analyse = page.getByRole("button", { name: /^Analyse mockup/ });
    await expect(analyse).toBeEnabled();
    const small = await tooSmallToTap(
      page,
      page.getByRole("button", { name: /^(Analyse mockup|Remove file|Paste screenshot)/ }),
    );
    expect(small).toEqual([]);
    await analyse.click();
    await expect(page).toHaveURL(/\/results\/[0-9a-f-]{36}/, { timeout: 150_000 });
    await expect(page.getByText(/Clarity Score: [\d.]+ out of 100/)).toBeVisible();
    assetId = page.url().split("/results/")[1].split(/[?#]/)[0];
    assets.push(assetId);
  });

  test("every view tab, the zoom and the toolbar fit the screen and respond", async () => {
    await page.goto(`/results/${assetId}`);
    await expect(page.getByText(/Clarity Score: [\d.]+ out of 100/)).toBeVisible();
    const cut: string[] = [];
    for (const name of VIEW_TABS) {
      if (!(await fitsAcross(page.getByRole("button", { name, exact: true })))) cut.push(name);
    }
    expect(cut, "view tabs cut off at the screen edge").toEqual([]);

    await page.getByRole("button", { name: "Heatmap", exact: true }).click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect(page.getByText("150%", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Reset view" }).click();
    await expect(page.getByText("100%", { exact: true })).toBeVisible();

    const controls = page
      .getByRole("button", { name: /^(Both|Heatmap|Focus order|Watch the replay|Original|Rerun|Delete|Export PDF)$/ })
      .or(page.getByRole("button", { name: /^Zoom (in|out)$|^Reset view$/ }));
    expect(await tooSmallToTap(page, controls)).toEqual([]);
    expect(await layoutProblems(page)).toEqual([]);
  });

  test("the replay player's controls are all reachable", async () => {
    await page.getByRole("button", { name: "Watch the replay", exact: true }).click();
    const controls = page.getByRole("button", { name: /^(Play|Pause|Start again|0\.5×|1×|2×|GIF|Video)$/ });
    await expect(controls.first()).toBeVisible();
    const unreachable: string[] = [];
    for (const control of await controls.all()) {
      await control.scrollIntoViewIfNeeded();
      if (!(await fitsAcross(control)) || !(await isUncovered(control))) unreachable.push(await control.innerText());
    }
    expect(unreachable).toEqual([]);
    expect(await tooSmallToTap(page, controls)).toEqual([]);

    const toggle = page.getByRole("button", { name: /^(Play|Pause)$/ });
    const before = await toggle.innerText();
    await toggle.click();
    await expect(toggle).not.toHaveText(before);
    await page.getByRole("button", { name: "2×", exact: true }).click();
    await page.getByRole("button", { name: "Start again", exact: true }).click();
  });

  test("the PDF report downloads on a phone", async () => {
    const download = page.waitForEvent("download", { timeout: 90_000 });
    await page.getByRole("button", { name: /Export PDF/ }).click();
    expect((await download).suggestedFilename()).toMatch(/\.pdf$/);
  });

  test("two designs compare side by side and the report downloads", async () => {
    assets.push(await analysedAsset(page.request, user, "dashboard.png"));
    await page.goto("/compare");
    await page.getByLabel("Design A").selectOption({ index: 1 });
    await page.getByLabel("Design B").selectOption({ index: 1 });
    await page.getByRole("button", { name: "Compare", exact: true }).click();
    await expect(page.getByText("What the numbers say")).toBeVisible({ timeout: 60_000 });

    for (const mode of ["heatmap", "focus", "original", "both"]) {
      await page.getByRole("button", { name: mode, exact: true }).click();
    }
    expect(await layoutProblems(page)).toEqual([]);
    const controls = page
      .getByRole("button", { name: /^(both|heatmap|focus|original|Compare|Export PDF)$|Zoom synced|Independent zoom/ })
      .or(page.getByLabel(/^Design [AB]$/));
    expect(await tooSmallToTap(page, controls)).toEqual([]);

    const download = page.waitForEvent("download", { timeout: 90_000 });
    await page.getByRole("button", { name: /Export PDF/ }).click();
    expect((await download).suggestedFilename()).toMatch(/\.pdf$/);
  });

  test("a multi-screen flow reads on a phone and can be deleted there", async () => {
    const token = await apiToken(page.request, user);
    const auth = { Authorization: `Bearer ${token}` };
    const res = await page.request.post(`${API_URL}/upload/batch`, {
      headers: auth,
      multipart: {
        file: {
          name: "flow-3-screens.pdf",
          mimeType: "application/pdf",
          buffer: fs.readFileSync(fixture("flow-3-screens.pdf")),
        },
      },
    });
    expect(res.status(), await res.text()).toBe(202);
    const { batch_id: batchId } = (await res.json()) as { batch_id: string };
    await expect
      .poll(async () => {
        const b = await page.request.get(`${API_URL}/batches/${batchId}`, { headers: auth });
        return ((await b.json()) as { status: string }).status;
      }, { timeout: 180_000, intervals: [2_000] })
      .toBe("complete");

    await page.goto(`/batches/${batchId}`);
    await expect(page.getByText("Clarity across the flow")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("link", { name: "Open full analysis" })).toHaveCount(3);
    await settle(page);
    // The flow is deleted below, so it is swept here rather than with the other pages.
    expect(await sweepLayouts(page, [`/batches/${batchId}`])).toEqual([]);
    const controls = page.getByRole("button", { name: /^(Delete|Export flow PDF|Review all \d+ screens)$/ });
    expect(await tooSmallToTap(page, controls)).toEqual([]);

    acceptNextConfirm(page);
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("Flow deleted.")).toBeVisible();
    await expect(page).toHaveURL(/\/projects$/);
  });

  test("dark mode works from the phone header and survives navigation", async () => {
    await page.goto("/dashboard");
    const html = page.locator("html");
    const toDark = page.getByRole("button", { name: "Switch to dark theme" });
    await expect(toDark.locator("svg")).toBeVisible();
    await toDark.click();
    await expect(html).toHaveClass(/dark/);

    const nav = await openAppNav(page);
    await nav.getByRole("link", { name: "Upload New", exact: true }).click();
    await expect(page).toHaveURL(/\/upload$/);
    await expect(html).toHaveClass(/dark/);
    await page.goto(`/results/${assetId}`);
    await expect(page.getByText(/Clarity Score: [\d.]+ out of 100/)).toBeVisible();
    await expect(html).toHaveClass(/dark/);
    expect(await layoutProblems(page)).toEqual([]);

    // Leave the shared page in light mode for whatever runs next.
    await page.getByRole("button", { name: "Switch to light theme" }).click();
    await expect(html).not.toHaveClass(/dark/);
  });

  test("the header, theme switch and drawer items are big enough for a thumb", async () => {
    await page.goto("/dashboard");
    await settle(page);
    const header = page.locator("header").getByRole("button");
    const small = await tooSmallToTap(page, header);
    const nav = await openAppNav(page);
    small.push(
      ...(await tooSmallToTap(page, nav.getByRole("link").filter({ hasNotText: BRAND }).or(nav.getByRole("button")))),
    );
    if (hasDrawerNav(page)) await page.keyboard.press("Escape");
    expect(small).toEqual([]);
  });

  test("no workspace page is cut off or scrolls sideways at any phone size", async () => {
    const token = await apiToken(page.request, user);
    const res = await page.request.get(`${API_URL}/results/${assetId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const { project_id: projectId } = (await res.json()) as { project_id: string };
    const paths = [...APP_PAGES, `/results/${assetId}`, `/projects/${projectId}`];
    expect(await sweepLayouts(page, paths)).toEqual([]);
  });

  test("form fields stay clear of the sticky header on an iPhone SE", async () => {
    const original = page.viewportSize();
    await page.setViewportSize({ width: 375, height: 667 });
    const covered: string[] = [];
    for (const path of ["/settings", "/compare", "/projects", "/welcome", `/results/${assetId}`]) {
      await page.goto(path);
      await settle(page);
      for (const field of await coveredFields(page)) covered.push(`${path}: ${field}`);
    }
    if (original) await page.setViewportSize(original);
    expect(covered).toEqual([]);
  });
});
