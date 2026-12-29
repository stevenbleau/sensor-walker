import { defineConfig } from "vitest/config";

// Unit tests only (pure logic, no database, no browser). The browser tests are Playwright's.
export default defineConfig({
  root: import.meta.dirname,
  test: { include: ["tests/unit/**/*.test.ts"], environment: "node" },
});
