#!/usr/bin/env node
// Serves web/dist under a SUBPATH, the way GitHub Pages serves a project site
// (https://<user>.github.io/<repo>/). The browser tests run against this, so a build that only
// works at the root of a domain fails them. Unknown paths get a 404, as on GitHub Pages, and the
// subpath without its last slash is redirected to the one with it, as GitHub Pages does.

import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SUBPATH = "/sensor-walker/";
export const PORT = Number(process.env.WEB_TEST_PORT ?? 4317);
export const dist = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml", ".json": "application/json" };

/**
 * The server, not yet listening. `onRequest({ path, status })` is told about every request it
 * answers, including the ones a browser makes on its own (a favicon), so a test can see them all.
 */
export function subpathServer(onRequest = () => {}) {
  return createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const answer = (status, headers, body) => {
      onRequest({ path, status });
      res.writeHead(status, headers).end(body);
    };
    if (path === SUBPATH.slice(0, -1)) return answer(301, { location: SUBPATH });
    if (!path.startsWith(SUBPATH)) return answer(404, { "content-type": "text/plain" }, "Not found (the app is served under " + SUBPATH + ")");
    let file = normalize(join(dist, path.slice(SUBPATH.length)));
    if (!file.startsWith(dist)) return answer(403, {});
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) return answer(404, { "content-type": "text/plain" }, "Not found");
    answer(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }, readFileSync(file));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!existsSync(join(dist, "index.html"))) {
    console.error("web/dist is missing. Run `npm run web:build` first.");
    process.exit(1);
  }
  subpathServer().listen(PORT, "127.0.0.1", () => console.log(`Serving web/dist at http://127.0.0.1:${PORT}${SUBPATH}`));
}
