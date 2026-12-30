import { defineConfig } from "@playwright/test";

// Browser tests run against the BUILT app, served under a subpath like GitHub Pages
// (tests/serve-dist.mjs), and against the local Supabase stack with the simulator's year loaded.
const PORT = Number(process.env.WEB_TEST_PORT ?? 4317);
export const BASE = `http://127.0.0.1:${PORT}/sensor-walker/`;

const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: false };
const wide = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };

export default defineConfig({
  testDir: "./tests",
  outputDir: "../qa/report/m3-test-output",
  // One at a time: the tests share one database and some of them change it.
  workers: 1,
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: { baseURL: BASE, timezoneId: "Asia/Tokyo", locale: "en-US", trace: "retain-on-failure" },
  webServer: { command: "node tests/serve-dist.mjs", url: BASE, reuseExistingServer: false, timeout: 30_000 },
  projects: [
    { name: "phone", testMatch: /e2e\/.*\.spec\.ts/, use: phone },
    { name: "wide", testMatch: /e2e\/\d+-(layout|fresh|live|activity)\.spec\.ts/, use: wide },
    // Milestone 8: the build under the GitHub Pages subpath, and the sign-in messages (npm run check:pages).
    { name: "pages-phone", testMatch: /tests\/pages\/.*\.spec\.ts/, use: phone },
    { name: "pages-wide", testMatch: /tests\/pages\/.*\.spec\.ts/, use: wide },
    { name: "shots-phone", testMatch: /shots\/.*\.spec\.ts/, use: phone },
    { name: "shots-wide", testMatch: /shots\/.*\.spec\.ts/, use: wide },
  ],
});
