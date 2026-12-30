// The sign-in page's messages (Steven's hosted project showed the wrong one, 2026-12-29).
// A wrong password is tried against the local stack for real. The local stack does not ask for
// email confirmation, so the unconfirmed answer is played back: status 400 with the body and the
// version header Supabase Auth sends for it. The page's own supabase-js reads that answer.

import { expect, test, type Page } from "@playwright/test";
import { simLogin } from "../support";

async function trySignIn(page: Page, email: string, password: string) {
  await page.getByTestId("login-email").fill(email);
  await page.getByTestId("login-password").fill(password);
  await page.getByTestId("login-submit").click();
}
const answer = (status: number, body: object) => ({
  status, contentType: "application/json", body: JSON.stringify(body),
  headers: { "x-supabase-api-version": "2024-01-01", "access-control-allow-origin": "*", "access-control-expose-headers": "x-supabase-api-version" },
});

test("a wrong password, for real: the email and password do not match", async ({ page }) => {
  await page.goto("./");
  await trySignIn(page, simLogin().email, "not the password");
  await expect(page.getByTestId("login-error")).toHaveText("That email and password do not match an account.");
  await trySignIn(page, "nobody-here@example.test", "not the password");
  await expect(page.getByTestId("login-error")).toHaveText("That email and password do not match an account.");
  await expect(page.locator(".shell")).toHaveCount(0);
});

test("an unconfirmed email gets its own message", async ({ page }) => {
  await page.route("**/auth/v1/token?grant_type=password", (route) =>
    route.fulfill(answer(400, { code: "email_not_confirmed", message: "Email not confirmed" })));
  await page.goto("./");
  await trySignIn(page, simLogin().email, simLogin().password);
  await expect(page.getByTestId("login-error")).toHaveText("This account's email is not confirmed yet. The walker's owner can confirm it in Supabase.");
  await expect(page.getByTestId("login-error")).toHaveAttribute("role", "alert");
  await expect(page.locator(".shell")).toHaveCount(0);

  // The older shape of the same answer (error_code in the body, no version header) reads the same.
  await page.unroute("**/auth/v1/token?grant_type=password");
  await page.route("**/auth/v1/token?grant_type=password", (route) =>
    route.fulfill({ status: 400, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ code: 400, error_code: "email_not_confirmed", msg: "Email not confirmed" }) }));
  await trySignIn(page, simLogin().email, simLogin().password);
  await expect(page.getByTestId("login-error")).toHaveText("This account's email is not confirmed yet. The walker's owner can confirm it in Supabase.");
});

test("anything else keeps the connection message: a server error, and no answer at all", async ({ page }) => {
  await page.route("**/auth/v1/token?grant_type=password", (route) => route.fulfill(answer(500, { code: "unexpected_failure", message: "Internal error" })));
  await page.goto("./");
  await trySignIn(page, simLogin().email, simLogin().password);
  await expect(page.getByTestId("login-error")).toHaveText("Sign-in did not work. Check the connection and try again.");

  await page.unroute("**/auth/v1/token?grant_type=password");
  await page.route("**/auth/v1/token?grant_type=password", (route) => route.abort("connectionrefused"));
  await trySignIn(page, simLogin().email, simLogin().password);
  await expect(page.getByTestId("login-error")).toHaveText("Sign-in did not work. Check the connection and try again.");
  await expect(page.locator(".shell")).toHaveCount(0);
});

test("the unconfirmed message fits the sign-in card at this width", async ({ page }) => {
  await page.route("**/auth/v1/token?grant_type=password", (route) =>
    route.fulfill(answer(400, { code: "email_not_confirmed", message: "Email not confirmed" })));
  await page.goto("./");
  await trySignIn(page, simLogin().email, simLogin().password);
  const error = page.getByTestId("login-error");
  await expect(error).toBeVisible();
  const [box, card] = [await error.boundingBox(), await page.getByTestId("login-card").boundingBox()];
  expect(box!.x).toBeGreaterThanOrEqual(card!.x);
  expect(box!.x + box!.width).toBeLessThanOrEqual(card!.x + card!.width + 0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
