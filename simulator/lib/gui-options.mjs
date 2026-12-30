// `npm run sim:gui`'s arguments (pure). The target options are sim:live's own (live-target.mjs);
// the window adds --no-open and --site, a time limit by default for a hosted project, and
// --no-limit to take that limit away.

import { parseArgs, resolveTarget, USAGE } from "./live-target.mjs";

export const GUI_USAGE = `Usage:
  npm run sim:gui                                     the local stack, the saved login's simulated walker
  npm run sim:gui -- --url https://<ref>.supabase.co --token-file <path> --site <the web app's address>
                                                      a hosted project, as the walker whose upload token is in that file

Options for the window:
  --no-open              Print the window's address and do not open it.
  --site <address>       The web app that shows this walker, for the "Open the Live page" link
                         (a hosted project only; the local stack links to npm run web:dev).
  --minutes <n>          He stops after this long, the walker goes to sleep and the uploads stop.
                         Default: 15 for a hosted project, no limit on the local stack.
  --no-limit             No time limit, also for a hosted project: it runs until the window is
                         closed or Ctrl+C. One upload a second is about 86,400 function calls a
                         day on that project (docs/hosted.md). Not together with --minutes.

The target options are those of sim:live:

${USAGE.replaceAll("sim:live", "sim:gui")}`;

/** The Live page of a web app address: https://user.github.io/sensor-walker -> .../sensor-walker/#/live */
export function liveLink(site) {
  let url;
  try {
    url = new URL(site);
  } catch {
    throw new Error(`--site must be the web app's address, like https://<user>.github.io/sensor-walker/, not "${site}"`);
  }
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("--site must start with https:// (http is only for this machine)");
  if (url.username || url.password) throw new Error("--site must be the plain address: no user or password");
  return `${url.origin}${url.pathname.replace(/\/*$/, "/")}#/live`;
}

/**
 * @returns {help} or {target, open, where: {kind, address, liveUrl, assumedCount}, limitMinutes, noLimit}
 *   limitMinutes  null for no limit
 *   noLimit       true when --no-limit took a hosted project's limit away (the window then says so)
 */
export function guiOptions(argv, env, readFile, guiCfg) {
  const rest = [];
  let open = true, site, noLimit = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--no-open") open = false;
    else if (a === "--no-limit") noLimit = true;
    else if (a === "--site") { site = argv[++i]; if (site === undefined) throw new Error("--site needs a value"); }
    else if (a.startsWith("--site=")) site = a.slice("--site=".length);
    else rest.push(a);
  }
  const args = parseArgs(rest);
  if (args.help) return { help: true };
  if (noLimit && args.minutes !== undefined) throw new Error("--no-limit and --minutes cannot be used together: choose no limit, or a number of minutes");
  const target = resolveTarget(args, env, readFile);
  // Hosted: any address that is not this machine. Each upload there is a function call on someone's plan.
  const hosted = target.mode === "remote" && !target.local;
  if (site !== undefined && !hosted) throw new Error("--site is for a hosted project (with --url). The local stack links to http://localhost:5173");
  const where = hosted
    ? { kind: "hosted", address: new URL(target.url).origin, liveUrl: site === undefined ? null : liveLink(site), assumedCount: true }
    : { kind: "local", address: target.mode === "local" ? "the local stack" : new URL(target.url).origin, liveUrl: guiCfg.localLiveUrl, assumedCount: target.mode !== "local" };
  // The safe default for a hosted project stays a limit; only --no-limit removes it.
  const limitMinutes = noLimit ? null : target.minutes ?? (hosted ? guiCfg.hostedMinutes : null);
  return { target, open, where, limitMinutes, noLimit: noLimit && hosted };
}
