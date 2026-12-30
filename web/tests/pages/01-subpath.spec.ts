// Milestone 8: the built app under the GitHub Pages subpath, https://<user>.github.io/sensor-walker/.
//
// Each test starts its own copy of the subpath server (tests/serve-dist.mjs) and reads the SERVER's
// list of requests, not only the page's: that list also holds what a browser asks for on its own,
// such as a favicon at the root of the site. Sign-in runs against the local stack.

import { expect, test, type Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
// @ts-expect-error plain JavaScript, no type declarations
import { SUBPATH, dist, subpathServer } from "../serve-dist.mjs";
import { simLogin } from "../support";

interface Hit { path: string; status: number }
let hits: Hit[] = [];
let origin = "";
let server: ReturnType<typeof subpathServer>;

test.beforeEach(async () => {
  hits = [];
  server = subpathServer((hit: Hit) => hits.push(hit));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterEach(async () => {
  await new Promise((done) => server.close(done));
});

const site = () => origin + SUBPATH;
/** Everything the server was asked for: all of it under the subpath, all of it found. */
function expectOnlyTheSubpath(what: string) {
  expect(hits.length, `${what}: the server saw no request`).toBeGreaterThan(0);
  expect(hits.filter((h) => !h.path.startsWith(SUBPATH)), `${what}: asked for something outside ${SUBPATH}`).toEqual([]);
  expect(hits.filter((h) => h.status !== 200), `${what}: something was not found`).toEqual([]);
}
/** Fails the test on any request to this origin that the page sees failing, and on console errors about loading. */
function watch(page: Page) {
  const bad: string[] = [];
  page.on("response", (r) => { if (r.url().startsWith(origin) && r.status() >= 400) bad.push(`${r.status()} ${r.url()}`); });
  page.on("requestfailed", (r) => { if (r.url().startsWith(origin)) bad.push(`failed ${r.url()}`); });
  return bad;
}
async function signInHere(page: Page, route = "") {
  await page.goto(site() + (route ? `#/${route}` : ""));
  await page.getByTestId("login-email").fill(simLogin().email);
  await page.getByTestId("login-password").fill(simLogin().password);
  await page.getByTestId("login-submit").click();
  await expect(page.locator(".shell")).toBeVisible();
}

test("the stand-in server behaves like GitHub Pages: the root is a 404, the subpath without a slash redirects", async ({ request }) => {
  expect((await request.get(origin + "/")).status()).toBe(404);
  expect((await request.get(origin + "/assets/x.js")).status()).toBe(404);
  const r = await request.get(origin + SUBPATH.slice(0, -1), { maxRedirects: 0 });
  expect(r.status()).toBe(301);
  expect(r.headers().location).toBe(SUBPATH);
});

test("the built files name nothing at the root of the site", () => {
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  expect(refs.length).toBeGreaterThan(1);
  for (const ref of refs) expect(ref, "index.html").toMatch(/^(\.\/|data:)/);
  // The page names its own icon, so the browser does not go looking for /favicon.ico at the root.
  expect(html).toMatch(/<link rel="icon"[^>]*href="(\.\/|data:)/);
  for (const name of readdirSync(join(dist, "assets")).filter((n) => n.endsWith(".css"))) {
    const urls = [...readFileSync(join(dist, "assets", name), "utf8").matchAll(/url\(([^)]+)\)/g)].map((m) => m[1].replace(/["']/g, ""));
    expect(urls.some((u) => u.endsWith(".woff2")), "the font is bundled").toBe(true);
    for (const u of urls) expect(u, name).toMatch(/^(\.\/|data:|#)/); // "#…" is a pattern inside the page itself
  }
});

test("the sign-in page loads under the subpath: every file and font is found, nothing is asked of the site root", async ({ page }) => {
  const bad = watch(page);
  await page.goto(site());
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByTestId("login-card")).toBeVisible();
  await expect(page.getByText("A tracking prototype. Not a medical device.")).toBeVisible();

  // The font is the bundled one and it arrived: the page's text is set in it.
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check('500 16px "Plus Jakarta Sans"'))).toBe(true);
  expect(await page.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded").length)).toBeGreaterThan(0);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain("Plus Jakarta Sans");
  expect(hits.some((h) => h.path.endsWith(".woff2") && h.status === 200), "a font file was served").toBe(true);
  expect(hits.some((h) => h.path.endsWith(".js")) && hits.some((h) => h.path.endsWith(".css"))).toBe(true);
  // The stylesheet applied: the page has the app's background, not the browser's white.
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");

  await page.waitForTimeout(500); // time for a browser's own favicon request, if it makes one
  expect(bad).toEqual([]);
  expectOnlyTheSubpath("sign-in page");
});

test("the address without its last slash ends on the sign-in page with everything found", async ({ page }) => {
  const bad = watch(page);
  await page.goto(origin + SUBPATH.slice(0, -1));
  await expect(page.getByTestId("login-card")).toBeVisible();
  expect(page.url()).toBe(site());
  expect(bad).toEqual([]);
  expect(hits.filter((h) => h.status !== 200)).toEqual([{ path: SUBPATH.slice(0, -1), status: 301 }]);
});

test("hash routes keep working after a reload under the subpath, signed in", async ({ page }) => {
  const bad = watch(page);
  await signInHere(page);
  // Sign-in lands on Live, and the address is still under the subpath.
  await expect(page).toHaveURL(site() + "#/live");
  await expect(page.getByTestId("live-status-card")).toBeVisible();

  const routes: Array<[string, () => Promise<void>]> = [
    ["live", async () => { await expect(page.getByTestId("live-status-card")).toBeVisible(); }],
    ["week?m=weight", async () => { await expect(page.getByTestId("view-switch").locator("[aria-current=page], [aria-pressed=true]")).toHaveText("Week"); }],
    ["month", async () => { await expect(page.getByTestId("view-switch").locator("[aria-current=page], [aria-pressed=true]")).toHaveText("Month"); }],
    ["goals", async () => { await expect(page.getByRole("heading", { level: 1, name: "Goals" })).toBeVisible(); }],
    ["walker", async () => { await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible(); }],
  ];
  for (const [route, shown] of routes) {
    await page.goto(site() + "#/" + route);
    await shown();
    hits = [];
    await page.reload();
    await expect(page.locator(".shell")).toBeVisible();
    await shown();
    expect(page.url(), `after a reload on ${route}`).toBe(site() + "#/" + route);
    // The reload asked the server for the page and its files again, all under the subpath.
    expect(hits.some((h) => h.path === SUBPATH), `${route}: the reload asked for the page`).toBe(true);
    expectOnlyTheSubpath(`reload on #/${route}`);
  }

  // Moving between pages with the app's own links stays under the subpath too.
  await page.goto(site() + "#/live");
  await page.getByRole("link", { name: "Goals" }).first().click();
  await expect(page).toHaveURL(site() + "#/goals");
  // An address the app does not know goes to Live, not to a 404.
  await page.goto(site() + "#/nothing-here");
  await expect(page.getByTestId("live-status-card")).toBeVisible();

  // Signing out returns to the sign-in page at the same address.
  await page.goto(site() + "#/walker");
  await page.getByRole("button", { name: /sign out/i }).first().click();
  await expect(page.getByTestId("login-card")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(SUBPATH);
  expect(bad).toEqual([]);
});
