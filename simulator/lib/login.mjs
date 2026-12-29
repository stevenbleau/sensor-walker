// The simulated local login for the web app (I/O). Local stack only.
// The password is random, made once at run time, and written only to a git-ignored file.
// While that file exists, every later load (after a database reset too) gives the user the same
// password, so a signed-in browser keeps working. `npm run sim:delete` keeps the password too.
// Delete the file (or `npm run sim:delete -- --forget-login`) and the next load makes a new one.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localDir, login as loginConfig } from "../config.mjs";
import { authAdmin, repoRoot, stack } from "./stack.mjs";

export const localPath = (name) => join(repoRoot, localDir, name);
export const loginFile = localPath("login.json");

// Marks the user as simulated, so the delete command can find it. Users cannot edit app_metadata.
const SIMULATED = { simulated: true };

export async function simulatedUserIds(db) {
  const { rows } = await db.query(`select id from auth.users where raw_app_meta_data @> '{"simulated": true}'::jsonb`);
  return rows.map((r) => r.id);
}

/** The password already in the login file, or null when the file is missing, unreadable or holds none. */
export function savedPassword(file = loginFile) {
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    const usable = saved.email === loginConfig.email && typeof saved.password === "string" && saved.password.length >= 20;
    return usable ? saved.password : null;
  } catch {
    return null;
  }
}

/**
 * Creates the simulated user, or sets the existing one's password, and lets it see the walker.
 * The password is the one already in the login file; a new one is generated only when there is none.
 */
export async function ensureLogin(db, walkerId) {
  const s = stack();
  const kept = savedPassword();
  const password = kept ?? randomBytes(18).toString("base64url");
  const { rows } = await db.query("select id from auth.users where email = $1", [loginConfig.email]);
  let userId;
  if (rows.length) {
    userId = rows[0].id;
    await authAdmin(`users/${userId}`, { method: "PUT", body: { password, app_metadata: SIMULATED } });
  } else {
    const user = await authAdmin("users", {
      method: "POST",
      body: { email: loginConfig.email, password, email_confirm: true, app_metadata: SIMULATED },
    });
    userId = user.id;
  }
  await db.query(
    "insert into public.walker_access (user_id, walker_id) values ($1, $2) on conflict do nothing",
    [userId, walkerId],
  );
  mkdirSync(localPath(""), { recursive: true });
  writeFileSync(loginFile, JSON.stringify({
    note: "Simulated login for the local stack only. Made by `npm run sim:year`, which keeps this password while this file exists. Do not commit.",
    api_url: s.API_URL,
    anon_key: s.ANON_KEY, // the public key: it is meant to be in the web app
    email: loginConfig.email,
    password,
    walker_id: walkerId,
  }, null, 2) + "\n", { mode: 0o600 });
  return { userId, email: loginConfig.email, file: loginFile, passwordKept: kept !== null };
}

/**
 * Deletes the simulated login from the database. The password is kept in the login file (Steven,
 * 2026-12-28: "use the same email and password for every session"), so the next load recreates
 * the same login. Everything else in the file (walker ID, API address) is dropped: it described
 * data that is gone. Pass forgetLogin to remove the file too; the next load then makes a new password.
 */
export async function deleteSimulatedUsers(db, { forgetLogin = false } = {}) {
  const ids = await simulatedUserIds(db);
  for (const id of ids) await authAdmin(`users/${id}`, { method: "DELETE" });
  const kept = savedPassword();
  if (forgetLogin || kept === null) {
    if (existsSync(loginFile)) rmSync(loginFile);
  } else {
    writeFileSync(loginFile, JSON.stringify({
      note: "Simulated login for the local stack only. The simulated data was deleted; this keeps the password so the next `npm run sim:year` makes the same login again. Do not commit.",
      email: loginConfig.email,
      password: kept,
    }, null, 2) + "\n", { mode: 0o600 });
  }
  return ids.length;
}
