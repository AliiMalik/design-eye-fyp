import { expect, type Locator, type Page, type Request } from "@playwright/test";

import { isUncovered } from "./helpers";

/**
 * Layout checks for small screens. They report every problem they find rather
 * than stopping at the first, so one run shows the whole picture.
 */

/** The phone sizes the open-house crowd actually carries, plus one held sideways. */
export const PHONE_SIZES = [
  { width: 320, height: 640 },
  { width: 375, height: 667 },
  { width: 390, height: 844 },
  { width: 414, height: 896 },
  { width: 844, height: 390 },
] as const;

/** Apple's guideline is 44pt; 40px is the floor this app holds its main controls to. */
export const MIN_TAP_PX = 40;

const QUIET_MS = 400;
const openRequests = new WeakMap<Page, Set<Request>>();

/** Lets `settle` see requests that start after the document's own load. */
export function trackRequests(page: Page): void {
  const open = new Set<Request>();
  openRequests.set(page, open);
  page.on("request", (r) => open.add(r));
  page.on("requestfinished", (r) => open.delete(r));
  page.on("requestfailed", (r) => open.delete(r));
}

/**
 * "networkidle" is reached once per document, so after an in-app navigation it
 * returns at once while link preloads are still running. On a tracked page this
 * also waits for those.
 */
export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.waitForTimeout(QUIET_MS);
  const open = openRequests.get(page);
  for (let i = 0; open && open.size > 0 && i < 25; i++) await page.waitForTimeout(QUIET_MS);
}

/**
 * Everything wrong with the current page at the current size: the page scrolls
 * sideways, or text or a control runs past the screen edge. `overflow-x: clip`
 * on a wrapper hides the first symptom while leaving the second, which is how a
 * hero heading can be cut in half without the page ever scrolling. Content
 * inside a horizontal scroller is fine: a swipe reveals it.
 */
export async function layoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const vw = root.clientWidth;
    const found: string[] = [];
    const over = root.scrollWidth - vw;
    if (over > 1) found.push(`page scrolls sideways by ${over}px`);

    const reachable = (el: HTMLElement): boolean => {
      for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) {
        const style = getComputedStyle(n);
        if (style.position === "fixed" || style.visibility === "hidden") return false;
        if (n !== el && /(auto|scroll)/.test(style.overflowX)) return false;
      }
      return true;
    };

    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
      const control = el.matches("a, button, input, select, textarea, [role=button]");
      const text = Array.from(el.childNodes).some(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "",
      );
      if (!control && !text) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      if (r.left >= -1 && r.right <= vw + 1) continue;
      if (!reachable(el)) continue;
      const label = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40);
      found.push(`<${el.tagName.toLowerCase()}> "${label}" spans ${Math.round(r.left)}..${Math.round(r.right)}px of ${vw}`);
    }
    return found;
  });
}

/** Visit each path and check it at every phone size, returning the size back after. */
export async function sweepLayouts(page: Page, paths: string[]): Promise<string[]> {
  const original = page.viewportSize();
  const problems: string[] = [];
  for (const path of paths) {
    await page.goto(path);
    await settle(page);
    for (const size of PHONE_SIZES) {
      await page.setViewportSize(size);
      // Long enough for a ResizeObserver-driven canvas to redraw.
      await page.waitForTimeout(350);
      for (const p of await layoutProblems(page)) problems.push(`${path} @${size.width}x${size.height}: ${p}`);
    }
    if (original) await page.setViewportSize(original);
  }
  return problems;
}

/** Whether the element lies wholly inside the viewport's width: nothing of it is cut off. */
export async function fitsAcross(el: Locator): Promise<boolean> {
  return el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    return r.width > 0 && r.left >= -1 && r.right <= document.documentElement.clientWidth + 1;
  });
}

/** Controls smaller than a fingertip, on a touch screen only: a mouse needs no such room. */
export async function tooSmallToTap(page: Page, controls: Locator): Promise<string[]> {
  const coarse = await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches);
  if (!coarse) return [];
  const small: string[] = [];
  for (const control of await controls.all()) {
    if (!(await control.isVisible())) continue;
    const box = await control.boundingBox();
    if (!box || (box.width >= MIN_TAP_PX - 0.5 && box.height >= MIN_TAP_PX - 0.5)) continue;
    const name = (await control.getAttribute("aria-label")) ?? (await control.innerText()).trim();
    small.push(`"${name.slice(0, 30)}" ${Math.round(box.width)}x${Math.round(box.height)}px`);
  }
  return small;
}

/**
 * A page's main heading must not hide under the sticky header after a
 * navigation, or the user lands on a page with no visible title.
 */
export async function expectHeadingClearOfHeader(page: Page): Promise<void> {
  const heading = page.getByRole("heading", { level: 1 }).first();
  await expect(heading).toBeVisible();
  const header = page.locator("header").first();
  await expect
    .poll(async () => {
      const [h, bar] = [await heading.boundingBox(), await header.boundingBox()];
      if (!h || !bar) return "not laid out";
      if (h.y < bar.y + bar.height - 1) return `heading top ${Math.round(h.y)} under header bottom ${Math.round(bar.y + bar.height)}`;
      return (await isUncovered(heading)) ? "clear" : "covered";
    })
    .toBe("clear");
}

/**
 * Form fields that something fixed or sticky sits on top of once focused. Each
 * field is focused from the bottom of the page, the worst case: the browser
 * scrolls it in from above and parks it against the top edge, which is exactly
 * where a sticky header lives. That is what "previous field" on a phone
 * keyboard does.
 */
export async function coveredFields(page: Page): Promise<string[]> {
  const fields = page
    .locator("input:not([type=hidden]):not([type=file]):not([disabled]), select:not([disabled]), textarea:not([disabled])")
    .filter({ visible: true });
  const covered: string[] = [];
  for (const field of await fields.all()) {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await field.focus();
    await scrollStopped(page);
    // A cover that matters (a sticky bar) is still there after this; a card
    // still sliding in on its reveal animation is not.
    const clear = await expect
      .poll(() => isUncovered(field), { timeout: 2_000 })
      .toBe(true)
      .then(
        () => true,
        () => false,
      );
    if (clear) continue;
    covered.push(await fieldName(field));
  }
  return covered;
}

/** Wait until the page has stopped scrolling a focused field into view. */
async function scrollStopped(page: Page): Promise<void> {
  let last = Number.NaN;
  await expect
    .poll(
      async () => {
        const y = await page.evaluate(() => window.scrollY);
        const still = y === last;
        last = y;
        return still;
      },
      { timeout: 3_000, intervals: [100] },
    )
    .toBe(true)
    // Still moving after 3s is for the coverage check that follows to judge.
    .catch(() => undefined);
}

/** The name a person would use for a field: its label, else whatever identifies it. */
async function fieldName(field: Locator): Promise<string> {
  const label = await field.evaluate((el) => {
    const input = el as HTMLInputElement;
    return (input.labels?.[0]?.textContent ?? el.getAttribute("aria-label") ?? "").trim();
  });
  return label || (await field.getAttribute("name")) || (await field.getAttribute("id")) || "unnamed field";
}
