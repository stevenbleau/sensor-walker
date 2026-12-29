// scripts/check-firmware-secrets.mjs: proof that it catches what it is there to catch, and that
// the repository as it stands is clean.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { defines, PLACEHOLDERS, scan } from "../check-firmware-secrets.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const example = readFileSync(join(repoRoot, "firmware/include/secrets.example.h"), "utf8");
const exampleFile = { path: "firmware/include/secrets.example.h", text: example };
const token = randomBytes(32).toString("hex");
const what = (found) => found.map((f) => `${f.file}: ${f.what}`).join("\n");

test("the repository is clean, and the secrets file is ignored and not tracked", () => {
  const r = spawnSync("node", ["scripts/check-firmware-secrets.mjs"], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /Secrets check passed/);
  const git = (args) => spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
  assert.equal(git(["check-ignore", "-q", "firmware/include/secrets.h"]).status, 0);
  assert.equal(git(["ls-files", "firmware/include/secrets.h"]).stdout.trim(), "");
  assert.equal(git(["ls-files", "firmware/include/secrets.example.h"]).stdout.trim(), "firmware/include/secrets.example.h");
});

test("the committed example holds only placeholders", () => {
  assert.deepEqual(defines(example), PLACEHOLDERS);
  assert.deepEqual(scan([exampleFile]), []);
});

test("it catches a tracked secrets file, a tracked environment file, and a secrets file that is not ignored", () => {
  assert.match(what(scan([{ path: "firmware/include/secrets.h", text: "" }])), /secrets file is tracked/);
  assert.match(what(scan([{ path: "web/.env.local", text: "X=1" }])), /environment file is tracked/);
  assert.match(what(scan([{ path: ".env", text: "X=1" }])), /environment file is tracked/);
  assert.deepEqual(scan([{ path: "web/.env.example", text: "VITE_SUPABASE_URL=http://127.0.0.1:54321" }]), []);
  assert.match(what(scan([exampleFile], {}, false)), /not ignored by git/);
});

test("it catches a token, a Wi-Fi value or a secret key in a tracked file", () => {
  // A real token pasted into the example file.
  const pasted = example.replace(PLACEHOLDERS.WALKER_TOKEN, token);
  assert.match(what(scan([{ ...exampleFile, text: pasted }])), /WALKER_TOKEN in the example file is not its placeholder/);
  assert.match(what(scan([{ ...exampleFile, text: example.replace(PLACEHOLDERS.WIFI_PASSWORD, "hunter2hunter2") }])), /WIFI_PASSWORD in the example/);

  // The same lines in any other tracked file, and a bare token anywhere (docs, notes, code).
  assert.match(what(scan([{ path: "firmware/include/config.h", text: `#define WALKER_TOKEN "${token}"\n` }])), /defines WALKER_TOKEN/);
  assert.match(what(scan([{ path: "firmware/src/production/main.cpp", text: '  #define WIFI_PASSWORD "hunter2hunter2"\n' }])), /defines WIFI_PASSWORD/);
  assert.match(what(scan([{ path: "docs/bench.md", text: `my token is ${token} ok` }])), /64-character hex string/);

  // Supabase secret keys.
  assert.match(what(scan([{ path: "docs/hosted.md", text: `SUPABASE_SECRET_KEY=${["sb", "secret", "abcdefgh12345678"].join("_")}` }])), /Supabase secret key/);
  const jwt = (role) => ["eyJhbGciOiJIUzI1NiJ9", Buffer.from(JSON.stringify({ role, iss: "supabase" })).toString("base64url"), "c2lnbmF0dXJlLXNpZ25hdHVyZQ"].join(".");
  assert.match(what(scan([{ path: "scripts/x.mjs", text: `const k = "${jwt("service_role")}"` }])), /role "service_role"/);
  assert.deepEqual(scan([{ path: "scripts/x.mjs", text: `const k = "${jwt("anon")}"` }]), [], "the public key is not a secret");

  // Values from the developer's own untracked secrets.h, found in a tracked file.
  const local = { WIFI_SSID: "HomeNet-2G", WIFI_PASSWORD: "correct horse battery", SUPABASE_URL: "https://abcd.supabase.co", WALKER_TOKEN: token };
  assert.match(what(scan([{ path: "docs/bench.md", text: "join HomeNet-2G with correct horse battery" }], local)), /WIFI_SSID from your local secrets\.h[\s\S]*WIFI_PASSWORD from your local/);
  assert.deepEqual(scan([{ path: "docs/hosted.md", text: "https://abcd.supabase.co" }], local), [], "the project address is public");
  // Placeholders left in a local secrets.h are not treated as secrets.
  assert.deepEqual(scan([exampleFile, { path: "docs/bench.md", text: "your-wifi-name" }], PLACEHOLDERS), []);
});

test("found values are never printed", () => {
  const found = scan([{ path: "docs/bench.md", text: `token ${token}` }], { WALKER_TOKEN: token });
  assert.ok(found.length >= 1);
  assert.ok(!JSON.stringify(found).includes(token));
});
