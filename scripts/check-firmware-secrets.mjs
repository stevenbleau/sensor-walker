#!/usr/bin/env node
// Plan section 9, for the firmware: no secrets file is tracked by git, and no walker token, Wi-Fi
// value or secret key sits in any tracked file.
//
// It fails (exit 1) when:
//   - firmware/include/secrets.h or a dot-env file (other than an example) is tracked by git,
//   - firmware/include/secrets.h is not ignored by git,
//   - the committed secrets.example.h holds anything but its placeholders,
//   - a tracked file defines WALKER_TOKEN, WIFI_PASSWORD or WIFI_SSID with a real-looking value,
//   - a tracked file holds a 64-character hex string (the shape of a walker token or its hash),
//   - a tracked file holds a Supabase secret key (sb_secret_… or a JWT with role service_role),
//   - a value from your own local firmware/include/secrets.h appears in a tracked file.
// Values are never printed, only the file they were found in.
//
// Usage: node scripts/check-firmware-secrets.mjs

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SECRETS_FILE = "firmware/include/secrets.h";
const EXAMPLE_FILE = "firmware/include/secrets.example.h";

// What the committed example may hold. Anything else there is treated as a real value.
export const PLACEHOLDERS = {
  WIFI_SSID: "your-wifi-name",
  WIFI_PASSWORD: "your-wifi-password",
  SUPABASE_URL: "https://your-project-ref.supabase.co",
  WALKER_TOKEN: "paste-the-token-printed-by-walker-add",
};

/** `#define NAME "value"` lines of a header, as {NAME: value}. */
export function defines(text) {
  const out = {};
  for (const m of text.matchAll(/^[ \t]*#[ \t]*define[ \t]+([A-Z_][A-Z0-9_]*)[ \t]+"((?:[^"\\]|\\.)*)"/gm)) out[m[1]] = m[2];
  return out;
}

function jwtRole(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return typeof payload.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

const isDotEnv = (path) => /(^|\/)\.env(\.[^/]+)?$/.test(path) && !/(^|\/)\.env\.example$/.test(path);

/**
 * @param tracked  [{path, text}] every file git tracks (text may be null for binary files)
 * @param local    {NAME: value} from the developer's own, untracked secrets.h (may be empty)
 * @param ignored  whether git ignores firmware/include/secrets.h
 * @returns        [{file, what}] problems; empty when clean
 */
export function scan(tracked, local = {}, ignored = true) {
  const found = [];
  const add = (file, what) => found.push({ file, what });
  if (!ignored) add(SECRETS_FILE, "is not ignored by git (.gitignore must list it)");

  for (const { path, text } of tracked) {
    if (path === SECRETS_FILE || /(^|\/)secrets\.h$/.test(path)) add(path, "a secrets file is tracked by git");
    if (isDotEnv(path)) add(path, "an environment file is tracked by git");
    if (text === null) continue;

    if (path === EXAMPLE_FILE) {
      const d = defines(text);
      for (const [name, value] of Object.entries(PLACEHOLDERS)) {
        if (d[name] !== value) add(path, `${name} in the example file is not its placeholder`);
      }
      continue;
    }
    // A define of one of the secret names, with a value, anywhere else in the repository.
    for (const [name, value] of Object.entries(defines(text))) {
      if (!(name in PLACEHOLDERS) || name === "SUPABASE_URL") continue;
      if (/^\$\{[A-Za-z_.]+\}$/.test(value)) continue;   // a script's template, e.g. "${token}": no value in the file
      if (value !== PLACEHOLDERS[name]) add(path, `defines ${name} with a value`);
    }
    if (/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/.test(text)) add(path, "a 64-character hex string (the shape of a walker token)");
    if (/sb_secret_[A-Za-z0-9_-]{8,}/.test(text)) add(path, "a Supabase secret key (sb_secret_…)");
    for (const m of text.matchAll(/eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{10,}/g)) {
      const role = jwtRole(m[0]);
      if (role && role !== "anon") add(path, `a key (JWT) with role "${role}"`);
    }
    for (const [name, value] of Object.entries(local)) {
      if (!(name in PLACEHOLDERS) || value === PLACEHOLDERS[name] || value.length < 4) continue;
      if (name === "SUPABASE_URL") continue;   // the project address is public (it is in the web app)
      if (text.includes(value)) add(path, `the ${name} from your local secrets.h`);
    }
  }
  return found;
}

function git(args) {
  return spawnSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = git(["ls-files", "-z"]).stdout.split("\0").filter(Boolean);
  const tracked = paths.map((path) => {
    const file = join(repoRoot, path);
    if (!existsSync(file)) return { path, text: null };
    const buf = readFileSync(file);
    // Binary files (the PDF, images) cannot hold a pasted token in a form the firmware could use.
    return { path, text: buf.includes(0) ? null : buf.toString("utf8") };
  });
  const localFile = join(repoRoot, SECRETS_FILE);
  const local = existsSync(localFile) ? defines(readFileSync(localFile, "utf8")) : {};
  const ignored = git(["check-ignore", "-q", SECRETS_FILE]).status === 0;

  const found = scan(tracked, local, ignored);
  if (found.length) {
    console.error("Secrets check FAILED (plan section 9):");
    for (const f of found) console.error(`  ${f.file}: ${f.what}`);
    process.exit(1);
  }
  console.log(`Secrets check passed: ${tracked.length} tracked files, no secrets file tracked, no token, Wi-Fi value or secret key in the repository` +
    (existsSync(localFile) ? " (your local secrets.h was compared too)." : " (no local secrets.h to compare)."));
}
