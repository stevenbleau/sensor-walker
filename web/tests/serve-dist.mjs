#!/usr/bin/env node
// Serves web/dist under a SUBPATH, the way GitHub Pages serves a project site
// (https://<user>.github.io/<repo>/). The browser tests run against this, so a build that only
// works at the root of a domain fails them. Unknown paths get a 404, as on GitHub Pages.

import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SUBPATH = "/sensor-walker/";
export const PORT = Number(process.env.WEB_TEST_PORT ?? 4317);
const dist = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".json": "application/json" };

if (!existsSync(join(dist, "index.html"))) {
  console.error("web/dist is missing. Run `npm run web:build` first.");
  process.exit(1);
}

createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (!path.startsWith(SUBPATH)) {
    res.writeHead(404, { "content-type": "text/plain" }).end("Not found (the app is served under " + SUBPATH + ")");
    return;
  }
  let file = normalize(join(dist, path.slice(SUBPATH.length)));
  if (!file.startsWith(dist)) return void res.writeHead(403).end();
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!existsSync(file)) return void res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }).end(readFileSync(file));
}).listen(PORT, "127.0.0.1", () => console.log(`Serving web/dist at http://127.0.0.1:${PORT}${SUBPATH}`));
