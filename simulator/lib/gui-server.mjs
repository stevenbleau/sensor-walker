// The window's own tiny web server (Node's http, nothing else). It serves one static page and a
// small control interface for that page alone:
//   - it listens on 127.0.0.1 only, on a free port;
//   - a request whose Host is not its own address, or whose Origin is another site's, is refused;
//   - every path starts with a random key made for this run, which the opened address carries,
//     so no other page or program on the laptop can read the state or press the button;
//   - it knows nothing secret: the walker token never comes near it.
//
//   GET  /<key>/              the page (index.html) and its files, a fixed list
//   GET  /<key>/events        the state, pushed once a second (server-sent events). An open stream
//                             is how the server knows the window is still there
//   POST /<key>/control       {"action": "start" | "stop" | "auto" | "extend"}

import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const guiDir = join(dirname(fileURLToPath(import.meta.url)), "..", "gui");

const FILES = {
  "": ["index.html", "text/html; charset=utf-8"],
  "gui.css": ["gui.css", "text/css; charset=utf-8"],
  "gui.js": ["gui.js", "text/javascript; charset=utf-8"],
  "scene.js": ["scene.js", "text/javascript; charset=utf-8"],
  "rig.js": ["rig.js", "text/javascript; charset=utf-8"],
  "man.svg": ["man.svg", "image/svg+xml"],
  "walker.svg": ["walker.svg", "image/svg+xml"],
};
const FONT = /^font-(400|500|700)\.woff2$/;
const ACTIONS = new Set(["start", "stop", "auto", "extend"]);

// The web app's font, from the package the web app already uses (a dev dependency). Without it the
// page falls back to the system font.
function fontFile(weight) {
  try {
    const pkg = createRequire(import.meta.url).resolve("@fontsource/plus-jakarta-sans/package.json");
    const file = join(dirname(pkg), "files", `plus-jakarta-sans-latin-${weight}-normal.woff2`);
    return existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

const HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",          // the address holds the key: never hand it to a link's target
  "cross-origin-resource-policy": "same-origin",
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

/**
 * @param getState      () => the view to show (plain data)
 * @param onControl     (action) => void; the new state is sent back
 * @param onPages       (count) => void, whenever a page connects or leaves
 * @returns {listen(): Promise<{port, origin, url}>, push(), bye(reason), close(), pages()}
 */
export function createGuiServer({ getState, onControl, onPages = () => {}, dir = guiDir }) {
  const key = randomBytes(24).toString("base64url");
  const streams = new Set();
  let origin = null;

  const sameKey = (given) => {
    const a = Buffer.from(given), b = Buffer.from(key);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const send = (res, status, type, body) => res.writeHead(status, { ...HEADERS, "content-type": type }).end(body);
  const refuse = (res, status) => send(res, status, "text/plain; charset=utf-8", status === 403 ? "Refused" : status === 405 ? "Method not allowed" : "Not found");
  const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

  const server = createServer((req, res) => {
    // Its own address only. A page on another site, or a name that merely points here, is refused.
    if (req.headers.host !== new URL(origin).host) return refuse(res, 403);
    if (req.headers.origin !== undefined && req.headers.origin !== origin) return refuse(res, 403);
    const site = req.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin" && site !== "none") return refuse(res, 403);

    const path = new URL(req.url, origin).pathname;
    const parts = path.split("/");            // "", key, name
    if (parts.length !== 3 || !sameKey(parts[1])) return refuse(res, 404);
    const name = parts[2];

    if (name === "control") {
      if (req.method !== "POST") return refuse(res, 405);
      if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) return refuse(res, 403);
      let text = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => { text += chunk; if (text.length > 200) req.destroy(); });
      req.on("end", () => {
        let action;
        try {
          action = JSON.parse(text).action;
        } catch { /* refused below */ }
        if (!ACTIONS.has(action)) return send(res, 400, "application/json", JSON.stringify({ error: "unknown action" }));
        onControl(action);
        send(res, 200, "application/json", JSON.stringify(getState()));
        push();
      });
      return;
    }
    if (req.method !== "GET") return refuse(res, 405);
    if (name === "events") {
      res.writeHead(200, { ...HEADERS, "content-type": "text/event-stream", connection: "keep-alive" });
      res.write(event("state", getState()));
      streams.add(res);
      onPages(streams.size);
      res.on("close", () => { streams.delete(res); onPages(streams.size); });
      return;
    }
    if (FONT.test(name)) {
      const file = fontFile(FONT.exec(name)[1]);
      return file ? send(res, 200, "font/woff2", readFileSync(file)) : refuse(res, 404);
    }
    const entry = Object.hasOwn(FILES, name) ? FILES[name] : null;
    if (!entry) return refuse(res, 404);
    send(res, 200, entry[1], readFileSync(join(dir, entry[0])));
  });

  function push() {
    const text = event("state", getState());
    for (const res of streams) res.write(text);
  }

  return {
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          const { address, port } = server.address();
          origin = `http://${address}:${port}`;
          resolve({ port, address, origin, url: `${origin}/${key}/` });
        });
      });
    },
    push,
    /** Tells every open page that the simulator has stopped, and why. */
    bye(reason) {
      for (const res of streams) res.end(event("bye", { reason }));
    },
    close() {
      for (const res of streams) res.destroy();
      return new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
    },
    pages: () => streams.size,
  };
}
