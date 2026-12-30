import { defineConfig } from "@playwright/test";

// Browser tests of the simulator's window (npm run test:gui:browser). The window's page is served
// by its own server, started inside each test. The web app's Live page, which one test compares it
// with, is the BUILT web app served the way the web app's own browser tests serve it.
const PORT = Number(process.env.WEB_TEST_PORT ?? 4317);
const BASE = `http://127.0.0.1:${PORT}/sensor-walker/`;

export default defineConfig({
  testDir: "./tests/browser",
  outputDir: "../../qa/report/gui-test-output",
  workers: 1,
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  // The size of the window's inside: 860 by 680 (simulator/config.mjs, gui.window) less the title bar.
  use: { baseURL: BASE, viewport: { width: 860, height: 652 }, locale: "en-US", trace: "retain-on-failure" },
  webServer: { command: "node ../../web/tests/serve-dist.mjs", url: BASE, reuseExistingServer: false, timeout: 30_000 },
});
