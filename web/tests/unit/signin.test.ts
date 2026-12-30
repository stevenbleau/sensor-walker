// The sign-in page's three messages (web/src/lib/signin.ts). The errors are made with the installed
// supabase-js classes, so a change in how the library carries the server's code would show here.

import { AuthApiError, AuthRetryableFetchError, AuthUnknownError } from "@supabase/supabase-js";
import { expect, test } from "vitest";
import { SIGN_IN_NO_CONNECTION, SIGN_IN_NO_MATCH, SIGN_IN_NOT_CONFIRMED, signInMessage } from "../../src/lib/signin";

test("a wrong email or password: the two do not match an account", () => {
  expect(signInMessage(new AuthApiError("Invalid login credentials", 400, "invalid_credentials"))).toBe("That email and password do not match an account.");
  // An older server that sends no code still answers 400.
  expect(signInMessage(new AuthApiError("Invalid login credentials", 400, undefined))).toBe(SIGN_IN_NO_MATCH);
});

test("an unconfirmed email gets its own message, not the wrong-password one", () => {
  const message = signInMessage(new AuthApiError("Email not confirmed", 400, "email_not_confirmed"));
  expect(message).toBe("This account's email is not confirmed yet. The walker's owner can confirm it in Supabase.");
  expect(message).toBe(SIGN_IN_NOT_CONFIRMED);
});

test("everything else is the connection message", () => {
  expect(signInMessage(new AuthRetryableFetchError("Failed to fetch", 0))).toBe("Sign-in did not work. Check the connection and try again.");
  expect(signInMessage(new AuthApiError("Too many requests", 429, "over_request_rate_limit"))).toBe(SIGN_IN_NO_CONNECTION);
  expect(signInMessage(new AuthApiError("Internal error", 500, "unexpected_failure"))).toBe(SIGN_IN_NO_CONNECTION);
  expect(signInMessage(new AuthUnknownError("?", null))).toBe(SIGN_IN_NO_CONNECTION);
  expect(signInMessage(null)).toBe(SIGN_IN_NO_CONNECTION);
});
