import { defineConfig } from "@playwright/test";

/**
 * End-to-end suite: drives the real app in Chrome against a running API.
 *
 * Start the stack first (docker compose up, or the API and `npm run dev`), then:
 *   npm run test:e2e
 * Point it elsewhere with E2E_BASE_URL (website) and E2E_API_URL (API, /api/v1).
 *
 * One worker on purpose: the inline (DEV_MODE) API runs one analysis at a time,
 * and parallel uploads would only make every test's timings less meaningful.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "e2e-report" }]],
  outputDir: "e2e-results",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    channel: process.env.E2E_BROWSER_CHANNEL ?? "chrome",
    headless: process.env.E2E_HEADED ? false : true,
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },
});
