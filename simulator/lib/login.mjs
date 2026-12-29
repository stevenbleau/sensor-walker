// The simulated local login for the web app (I/O). Local stack only.
// The password is random, made at run time, and written only to a git-ignored file.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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

/** Creates the simulated user (or gives the existing one a new password) and lets it see the walker. */
export async function ensureLogin(db, walkerId) {
  const s = stack();
  const password = randomBytes(18).toString("base64url");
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
    note: "Simulated login for the local stack only. Made by `npm run sim:year`. Do not commit.",
    api_url: s.API_URL,
    anon_key: s.ANON_KEY, // the public key: it is meant to be in the web app
    email: loginConfig.email,
    password,
    walker_id: walkerId,
  }, null, 2) + "\n", { mode: 0o600 });
  return { userId, email: loginConfig.email, file: loginFile };
}

export async function deleteSimulatedUsers(db) {
  const ids = await simulatedUserIds(db);
  for (const id of ids) await authAdmin(`users/${id}`, { method: "DELETE" });
  if (existsSync(loginFile)) rmSync(loginFile);
  return ids.length;
}
