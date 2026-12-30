// What the sign-in page says when Supabase refuses a sign-in.
//
// Supabase Auth answers 400 both for a wrong email or password (error code "invalid_credentials")
// and for an account whose email was never confirmed ("email_not_confirmed"). The codes are the
// ones listed in the installed @supabase/auth-js (lib/error-codes). They need different messages:
// the first is fixed by typing again, the second only by the walker's owner.

export const SIGN_IN_NO_MATCH = "That email and password do not match an account.";
export const SIGN_IN_NOT_CONFIRMED = "This account's email is not confirmed yet. The walker's owner can confirm it in Supabase.";
export const SIGN_IN_NO_CONNECTION = "Sign-in did not work. Check the connection and try again.";

/** `error` is what `signInWithPassword` returned: an AuthError with `status` and, from the server, `code`. */
export function signInMessage(error: { status?: number; code?: string } | null | undefined): string {
  if (error?.code === "email_not_confirmed") return SIGN_IN_NOT_CONFIRMED;
  if (error?.code === "invalid_credentials" || error?.status === 400) return SIGN_IN_NO_MATCH;
  return SIGN_IN_NO_CONNECTION;
}
