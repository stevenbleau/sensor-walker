// The local login keeps its password (Steven, 2026-12-28: "use the same email and password for
// every session"). While simulator/.local/login.json exists, loading the year again, even after a
// database reset, recreates the user with the same email and password. Only when the file is gone
// is a new password generated. The password is never printed.
//
// `npm run sim:delete` keeps the password as well, and this whole file puts back the login file it
// found, so no test run (and so no `npm run check:m2`) changes the saved password.
//
// Runs last: it resets the local database, and it ends with `sim:delete` so the database is left
// as clean as 04_label_delete left it.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { login as loginConfig } from "../config.mjs";
import { loginFile, savedPassword } from "../lib/login.mjs";
import { repoRoot } from "../lib/stack.mjs";
import { git, runCommand } from "./helpers.mjs";

const readLogin = () => JSON.parse(readFileSync(loginFile, "utf8"));

// The login file as it was before this test file ran (the owner's saved password, if there is one).
// The tests below delete it and generate new passwords on purpose; `after` puts the original back.
const original = existsSync(loginFile) ? readFileSync(loginFile, "utf8") : null;
const originalPassword = savedPassword();
after(() => {
  if (original !== null) writeFileSync(loginFile, original, { mode: 0o600 });
});

async function signIn(login, password = login.password) {
  const res = await fetch(`${login.api_url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: login.anon_key },
    body: JSON.stringify({ email: login.email, password }),
  });
  return res.status;
}

function loadYear() {
  const r = runCommand("simulator/generate-year.mjs");
  assert.equal(r.status, 0, r.output);
  return r.output;
}

test("the same login works after a reset and a second load; a new password only when the file is gone", { timeout: 600_000 }, async () => {
  // Start from nothing, as after `npm run sim:delete`.
  if (existsSync(loginFile)) rmSync(loginFile);

  // First load: a password is generated.
  const out1 = loadYear();
  const first = readLogin();
  assert.equal(first.email, loginConfig.email);
  assert.ok(first.password.length >= 20, "a generated password");
  assert.ok(!out1.includes(first.password), "the password was printed");
  assert.equal(await signIn(first), 200, "the first login does not work");

  // Reset the database: the user is gone, the file is still there.
  const reset = spawnSync("node", ["scripts/supabase-local.mjs", "db", "reset"], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(reset.status, 0, `${reset.stdout}\n${reset.stderr}`);
  assert.ok(existsSync(loginFile), "a database reset removed the login file");
  assert.equal(await signIn(first), 400, "the user survived the reset, so this test proves nothing");

  // Second load: the same email and password work again.
  const out2 = loadYear();
  const second = readLogin();
  assert.equal(second.email, first.email);
  assert.equal(second.password, first.password, "the password changed although the file was there");
  assert.ok(!out2.includes(second.password), "the password was printed");
  assert.equal(await signIn(second), 200, "the kept login does not work after the reset");

  // A third load with the user still present keeps it too.
  loadYear();
  assert.equal(readLogin().password, first.password);
  assert.equal(await signIn(first), 200);

  // Delete the file: the next load generates a new password, and the old one stops working.
  rmSync(loginFile);
  const out3 = loadYear();
  const third = readLogin();
  assert.equal(third.email, first.email);
  assert.notEqual(third.password, first.password, "no new password after the file was deleted");
  assert.ok(third.password.length >= 20);
  assert.ok(!out3.includes(third.password), "the password was printed");
  assert.equal(await signIn(third), 200);
  assert.equal(await signIn(third, first.password), 400, "the old password still works");

  // A file with no password counts as no file.
  writeFileSync(loginFile, JSON.stringify({ email: loginConfig.email }) + "\n", { mode: 0o600 });
  loadYear();
  const fourth = readLogin();
  assert.ok(fourth.password.length >= 20 && fourth.password !== third.password);
  assert.equal(await signIn(fourth), 200);

  // Still never committed, never in a tracked file.
  assert.equal(git(["check-ignore", "-q", loginFile]).status, 0, "the login file is not git-ignored");
  for (const p of [first.password, third.password, fourth.password]) {
    assert.equal(git(["grep", "-l", "--fixed-strings", p]).stdout.trim(), "", "a password appears in a tracked file");
  }
});

test("sim:delete keeps the saved password; the next load makes the same login again", { timeout: 300_000 }, async () => {
  loadYear();
  const before = readLogin();
  assert.equal(await signIn(before), 200);

  const del = runCommand("simulator/delete-simulated.mjs");
  assert.equal(del.status, 0, del.output);
  assert.ok(!del.output.includes(before.password), "the password was printed");
  assert.match(del.output, /saved password was kept/);
  assert.equal(await signIn(before), 400, "the login survived the delete");      // gone from the database
  assert.equal(savedPassword(), before.password, "the delete lost the saved password");

  const out = loadYear();
  const again = readLogin();
  assert.equal(again.email, before.email);
  assert.equal(again.password, before.password, "a new password after sim:delete");
  assert.ok(!out.includes(again.password), "the password was printed");
  assert.equal(await signIn(again), 200, "the same login does not work after sim:delete and a new load");

  // Asked to forget it: the file goes, and the next load would generate a new one.
  const forget = runCommand("simulator/delete-simulated.mjs", ["--forget-login"]);
  assert.equal(forget.status, 0, forget.output);
  assert.ok(!existsSync(loginFile), "the password file remains after --forget-login");
});

test("afterwards everything simulated is deleted, and the owner's saved password is back", async () => {
  // Put the file back first (as `after` would), then delete: the delete must leave that password alone.
  if (original !== null) writeFileSync(loginFile, original, { mode: 0o600 });
  const r = runCommand("simulator/delete-simulated.mjs");
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /Deleted 0 simulated walker/);
  assert.equal(savedPassword(), originalPassword, "this test run changed the saved password");
});
