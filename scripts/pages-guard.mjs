#!/usr/bin/env node
// The guard that runs before the web app is built for GitHub Pages (.github/workflows/pages.yml),
// and before `npm run pages:vars` sets the two repository variables.
//
// It reads VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY from the environment and stops
// (exit 1) with a plain message when:
//   - either one is missing,
//   - the address is not https://…,
//   - the key is a secret key: sb_secret_…, or a legacy key (JWT) whose role is not "anon"
//     (the service role key says "service_role").
// Both values end up in the published page, so only the public key may ever be given (plan section 9).
// A value is never printed, only its name.
//
// Usage: node scripts/pages-guard.mjs

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const URL_NAME = "VITE_SUPABASE_URL";
export const KEY_NAME = "VITE_SUPABASE_PUBLISHABLE_KEY";

/** The role a legacy key (a JWT) carries, or null when the text is not a JWT. */
export function jwtRole(text) {
  const parts = text.split(".");
  if (parts.length !== 3 || !parts[0].startsWith("eyJ")) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return typeof payload.role === "string" ? payload.role : "";
  } catch {
    return null;
  }
}

/** Every reason these two values must not be published. An empty list means they are fine. */
export function problems({ url, key }) {
  const found = [];
  const u = (url ?? "").trim();
  const k = (key ?? "").trim();

  if (!u) found.push(`${URL_NAME} is missing.`);
  else {
    let parsed = null;
    try { parsed = new URL(u); } catch { /* reported below */ }
    if (!parsed || parsed.protocol !== "https:" || !parsed.hostname) {
      found.push(`${URL_NAME} must be the project's address and start with https://`);
    }
  }

  if (!k) found.push(`${KEY_NAME} is missing.`);
  else if (/sb_secret_/i.test(k)) {
    found.push(`${KEY_NAME} holds a SECRET key (sb_secret_…). Only the publishable key (sb_publishable_…) may be published.`);
  } else {
    const role = jwtRole(k);
    if (role !== null && role !== "anon") {
      found.push(`${KEY_NAME} holds a key whose role is "${role || "not given"}", not "anon". ` +
        "That is a secret (service role) key. Only the publishable or anon key may be published.");
    }
  }
  return found;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const found = problems({ url: process.env[URL_NAME], key: process.env[KEY_NAME] });
  if (found.length) {
    const inActions = process.env.GITHUB_ACTIONS === "true";
    console.error("The web app was NOT built: the two settings it needs are not right.");
    for (const f of found) console.error(inActions ? `::error title=Pages settings::${f}` : `  - ${f}`);
    console.error("Set them as repository VARIABLES (Settings, Secrets and variables, Actions, Variables), " +
      "or run `npm run pages:vars` (README.md, \"How the site is published\").");
    process.exit(1);
  }
  console.log(`${URL_NAME} and ${KEY_NAME} are set, the address is https, and the key is not a secret key.`);
}
