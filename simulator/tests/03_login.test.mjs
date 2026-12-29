// Not an acceptance check on its own: the local login milestone 3's web app will use.
// It is made by `npm run sim:year` (run by 02_history.test.mjs just before this file).

import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { after, before, test } from "node:test";
import { login as loginConfig } from "../config.mjs";
import { loginFile } from "../lib/login.mjs";
import { connect, stack } from "../lib/stack.mjs";
import { git } from "./helpers.mjs";

let db, login, jwt;
before(async () => {
  db = await connect();
  assert.ok(existsSync(loginFile), "no login file: 02_history.test.mjs (npm run sim:year) must run first");
  login = JSON.parse(readFileSync(loginFile, "utf8"));
});
after(async () => { await db.end(); });

const get = async (path, token) => {
  const res = await fetch(`${login.api_url}/rest/v1/${path}`, { headers: { apikey: login.anon_key, authorization: `Bearer ${token}` } });
  return { status: res.status, json: await res.json() };
};

test("the password is generated and lives only in a git-ignored file", () => {
  assert.equal(login.email, loginConfig.email);
  assert.ok(login.password.length >= 20, "a generated password, not a fixed one");
  assert.equal(git(["check-ignore", "-q", loginFile]).status, 0, "the login file is not git-ignored");
  assert.equal(git(["ls-files", "simulator/.local"]).stdout.trim(), "", "something in simulator/.local is tracked");
  assert.equal(statSync(loginFile).mode & 0o077, 0, "the login file is readable by other users");
  // Local only, and no secret key in the file.
  assert.match(login.api_url, /^http:\/\/(127\.0\.0\.1|localhost):/);
  const text = readFileSync(loginFile, "utf8");
  assert.ok(!text.includes(stack().SERVICE_ROLE_KEY), "the service role key is in the login file");
  const tracked = git(["grep", "-l", "--fixed-strings", login.password]);
  assert.equal(tracked.stdout.trim(), "", "the password appears in a tracked file");
});

test("the login works with the public key and sees the simulated walker, labeled", async () => {
  const res = await fetch(`${login.api_url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: login.anon_key },
    body: JSON.stringify({ email: login.email, password: login.password }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  jwt = (await res.json()).access_token;

  const walkers = await get("walkers?select=id,label,time_zone,is_simulated,last_seen_at", jwt);
  assert.equal(walkers.status, 200);
  assert.equal(walkers.json.length, 1, "the login sees exactly one walker");
  assert.equal(walkers.json[0].id, login.walker_id);
  assert.equal(walkers.json[0].is_simulated, true, "the web app can read the label");

  const days = await get(`daily_summaries?walker_id=eq.${login.walker_id}&select=day,avg_weight_lb,enough_data&order=day.desc&limit=400`, jwt);
  assert.equal(days.status, 200);
  assert.ok(days.json.length > 300, `the login reads ${days.json.length} days`);
  const walks = await get(`walks?walker_id=eq.${login.walker_id}&select=started_at&limit=5`, jwt);
  assert.equal(walks.json.length, 5);
});

test("the login cannot change the label, and a wrong password is refused", async () => {
  const patch = await fetch(`${login.api_url}/rest/v1/walkers?id=eq.${login.walker_id}`, {
    method: "PATCH",
    headers: { apikey: login.anon_key, authorization: `Bearer ${jwt}`, "content-type": "application/json", prefer: "return=representation" },
    body: JSON.stringify({ is_simulated: false }),
  });
  assert.ok(!patch.ok, `a user changed is_simulated (${patch.status})`);
  const { rows } = await db.query("select is_simulated from public.walkers where id = $1", [login.walker_id]);
  assert.equal(rows[0].is_simulated, true);

  const bad = await fetch(`${login.api_url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: login.anon_key },
    body: JSON.stringify({ email: login.email, password: "not-the-password" }),
  });
  assert.equal(bad.status, 400);
});
