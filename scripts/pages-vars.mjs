#!/usr/bin/env node
// npm run pages:vars [-- --repo owner/name]
//
// Run once by the repository's owner. Copies the web app's two PUBLIC settings from the hosted
// environment file in web/ (the one `npm run web:hosted` uses, docs/hosted.md) into the GitHub
// repository's Actions VARIABLES, where the Pages workflow reads them:
//   VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY
//
// It refuses a secret key exactly as the workflow does (scripts/pages-guard.mjs). Each value goes
// to the `gh` CLI on standard input: never as an argument, never printed. It prints only the
// variable names and the repository.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY_NAME, URL_NAME, problems } from "./pages-guard.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Built in code so that no command line ever names the file.
const HOSTED_FILE_NAME = [".env", "hosted", "local"].join(".");
const DEFAULT_FILE = join(repoRoot, "web", HOSTED_FILE_NAME);

const USAGE = `Usage:
  npm run pages:vars [-- --repo <owner/name>]

Options:
  --repo <owner/name>   The GitHub repository. Default: the one the "origin" remote points at.
  --file <path>         Read the two values from this file instead of web/${HOSTED_FILE_NAME}.
`;

function fail(message) {
  console.error(`pages:vars: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { console.log(USAGE); process.exit(0); }
    const eq = a.indexOf("=");
    const key = eq === -1 ? a : a.slice(0, eq);
    if (key !== "--repo" && key !== "--file") fail(`unexpected "${key}".\n\n${USAGE}`);
    const value = eq === -1 ? argv[++i] : a.slice(eq + 1);
    if (!value) fail(`${key} needs a value.\n\n${USAGE}`);
    out[key.slice(2)] = value;
  }
  return out;
}

/** KEY=VALUE lines. Values are returned to the caller only; nothing is put in process.env or printed. */
function readEnvFile(file) {
  const out = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith("#")) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

/** owner/name from a GitHub remote address (https or ssh), or null. */
export function repoFromRemote(remote) {
  const m = /github\.com[:/]+([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?\s*$/.exec(remote ?? "");
  return m ? `${m[1]}/${m[2]}` : null;
}

function defaultRepo() {
  const r = spawnSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" });
  if (r.status !== 0) fail("this folder has no \"origin\" remote. Pass --repo <owner/name>.");
  const repo = repoFromRemote(r.stdout);
  if (!repo) fail("the \"origin\" remote is not a GitHub repository. Pass --repo <owner/name>.");
  return repo;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const file = args.file ? resolve(args.file) : DEFAULT_FILE;
  const shown = args.file ? file : `web/${HOSTED_FILE_NAME}`;
  if (!existsSync(file)) fail(`${shown} does not exist. Make it first (docs/hosted.md, "Environment files").`);

  const env = readEnvFile(file);
  const values = { [URL_NAME]: (env[URL_NAME] ?? "").trim().replace(/\/+$/, ""), [KEY_NAME]: (env[KEY_NAME] ?? "").trim() };
  const found = problems({ url: values[URL_NAME], key: values[KEY_NAME] });
  if (found.length) fail(`nothing was sent to GitHub. In ${shown}:\n${found.map((f) => `  - ${f}`).join("\n")}`);

  const repo = args.repo ?? defaultRepo();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) fail(`--repo must look like owner/name, not "${repo}".`);

  for (const name of [URL_NAME, KEY_NAME]) {
    // No --body: gh reads the value from standard input, so it is in no argument list or shell history.
    const r = spawnSync("gh", ["variable", "set", name, "--repo", repo], { input: values[name], encoding: "utf8" });
    if (r.error) fail(`could not run the GitHub CLI (gh). Install it and run \`gh auth login\`. (${r.error.code ?? r.error.message})`);
    if (r.status !== 0) {
      // gh's own message, with the values taken out in case it ever echoes one.
      let said = `${r.stderr ?? ""}`.trim();
      for (const v of Object.values(values)) said = said.split(v).join("[value hidden]");
      fail(`gh could not set ${name} on ${repo}.${said ? `\n${said}` : ""}`);
    }
    console.log(`Set repository variable ${name} on ${repo}.`);
  }
  console.log("Both are public by design: they end up in the published page. The values were not printed.");
}
