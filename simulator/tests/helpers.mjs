// Shared by the milestone 2 tests.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { repoRoot } from "../lib/stack.mjs";

/**
 * Two sums of the same numbers added in a different order (the database adds per minute, then per
 * day) agree to rounding only. A lost or doubled sample would differ by pounds, not by a millionth.
 */
export function close(actual, expected, label, tolerance = 1e-6) {
  assert.ok(
    Math.abs(Number(actual) - expected) <= tolerance * Math.max(1, Math.abs(expected)),
    `${label}: database ${actual}, expected ${expected}`,
  );
}

/** Runs one of the simulator's commands the way `npm run` does. */
export function runCommand(script, args = []) {
  const r = spawnSync("node", [script, ...args], { cwd: repoRoot, encoding: "utf8" });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}

export function git(args) {
  return spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
}
