// Plan section 9: the check that fails if a secret key appears in the built web app.
// This proves the check itself: it must catch a planted secret and must leave the public key alone.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, expect, test } from "vitest";
// @ts-expect-error plain JavaScript script, no type declarations
import { scan } from "../../../scripts/check-web-secrets.mjs";

const jwt = (payload: object) =>
  [{ alg: "HS256", typ: "JWT" }, payload].map((p) => Buffer.from(JSON.stringify(p)).toString("base64url")).join(".") + ".c2lnbmF0dXJlLW5vdC1yZWFs";
// Made here for the test. They sign nothing and open nothing.
const ANON = jwt({ iss: "test", role: "anon", exp: 1983812996 });
const SERVICE = jwt({ iss: "test", role: "service_role", exp: 1983812996 });
const script = join(import.meta.dirname, "..", "..", "..", "scripts", "check-web-secrets.mjs");

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "web-secrets-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><script src=assets/app.js></script>");
});
afterEach(() => rmSync(dir, { recursive: true }));
const bundle = (text: string) => writeFileSync(join(dir, "assets", "app.js"), text);

test("the public key in a build is fine", () => {
  bundle(`const url="http://127.0.0.1:54321",key="sb_publishable_AbCdEfGhIjKlMnOpQrStUv",legacy="${ANON}";`);
  expect(scan(dir)).toEqual([]);
  expect(spawnSync("node", [script, dir]).status).toBe(0);
});

test("a service role key in a build fails the check", () => {
  bundle(`const a="${ANON}";const oops="${SERVICE}";`);
  const found = scan(dir);
  expect(found).toHaveLength(1);
  expect(found[0]).toEqual({ file: join("assets", "app.js"), what: 'a key (JWT) with role "service_role"' });
  const run = spawnSync("node", [script, dir], { encoding: "utf8" });
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("SECRET FOUND");
});

test("a new-style secret key, a named secret, a private key and a known value each fail it", () => {
  bundle(`fetch(u,{headers:{apikey:"sb_secret_${"x".repeat(24)}"}})`);
  expect(scan(dir).map((f: { what: string }) => f.what)).toEqual(["a Supabase secret key (sb_secret_…)"]);
  bundle(`const env={SUPABASE_SERVICE_ROLE_KEY:"not-a-jwt-but-still-a-secret"}`);
  expect(scan(dir)).toHaveLength(1);
  bundle("-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----");
  expect(scan(dir)).toHaveLength(1);
  bundle(`const jwtSecret="a-secret-that-matches-no-pattern-at-all"`);
  expect(scan(dir)).toEqual([]);
  expect(scan(dir, [{ name: "JWT secret", value: "a-secret-that-matches-no-pattern-at-all" }])).toHaveLength(1);
});
