// Where `npm run sim:live` sends, worked out from its arguments (pure: no I/O, so it is tested directly).
//
//   no --url          the local stack, as the walker the saved test login sees (or --walker <id>)
//   --url <address>   any project's ingest, with that walker's own upload token
//
// A device only ever holds its own token. This command never takes a secret key, and never takes
// the token on the command line, where it would land in the shell's history.

export const TOKEN_ENV = "WALKER_TOKEN";

export const USAGE = `Usage:
  npm run sim:live                                    the local stack, the saved login's simulated walker
  npm run sim:live -- --minutes 10                    stop after 10 minutes (default: until Ctrl+C)
  npm run sim:live -- --walker <id>                   the local stack, another SIMULATED walker
  npm run sim:live -- --url https://<ref>.supabase.co --token-file <path>
                                                      another project, as the walker whose upload token is in that file
  ${TOKEN_ENV}=... npm run sim:live -- --url https://<ref>.supabase.co
                                                      the same, with the token in the environment

Options:
  --url <address>        A project's address, or its full ingest address (.../functions/v1/ingest).
  --token-file <path>    A file holding only the walker's upload token (printed once by walker:add).
  --wheel-sensors <1|2>  How many wheels send counts. Must match the walker. Default 2.
  --minutes <n>          Run this long, then stop.

There is no --token option: a token typed on the command line is saved in the shell's history.
Never give this command a secret (service role) key. A device only needs its own token.`;

const BOOLEAN = new Set(["help"]);

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h") { out.help = true; continue; }
    if (!a.startsWith("--")) throw new Error(`unexpected "${a}"`);
    const eq = a.indexOf("=");
    const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (BOOLEAN.has(key)) { out[key] = true; continue; }
    const value = eq === -1 ? argv[++i] : a.slice(eq + 1);
    if (value === undefined) throw new Error(`--${key} needs a value`);
    out[key] = value;
  }
  return out;
}

/** https://x.supabase.co, with or without the ingest path, becomes the ingest address. */
export function ingestUrl(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    throw new Error(`--url must be an address like https://<project-ref>.supabase.co, not "${address}"`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("--url must start with https://");
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol === "http:" && !local) throw new Error("--url must start with https:// (http is only for the local stack)");
  if (url.username || url.password || url.search) throw new Error("--url must be the plain address: no user, password or query");
  const path = url.pathname.replace(/\/+$/, "");
  if (path === "" ) return { url: `${url.origin}/functions/v1/ingest`, local };
  if (path === "/functions/v1/ingest") return { url: `${url.origin}${path}`, local };
  throw new Error("--url must be the project's address, or end in /functions/v1/ingest");
}

const looksLikeSecretKey = (text) => /^sb_secret_/.test(text) || /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./.test(text);

/** Checks a token's shape without ever echoing it. */
export function checkToken(token, from) {
  const t = (token ?? "").trim();
  if (!t) throw new Error(`${from} is empty. It must hold the walker's upload token (printed once by walker:add).`);
  if (looksLikeSecretKey(t)) {
    throw new Error(`${from} holds what looks like a Supabase key, not a walker token. Never give the simulator a secret key: a device only needs its own token.`);
  }
  if (t.length < 16 || t.length > 200 || /\s/.test(t)) throw new Error(`${from} does not hold a walker token (16 to 200 characters, no spaces).`);
  return t;
}

/**
 * @param args      parseArgs() output
 * @param env       process.env
 * @param readFile  (path) => string, so the file read stays with the caller
 * @returns {mode: "local", walkerId?} or {mode: "remote", url, token, tokenFrom, local}; plus minutes, wheelSensors
 */
export function resolveTarget(args, env, readFile) {
  for (const key of Object.keys(args)) {
    if (key === "token" || key === "walker-token") {
      throw new Error("there is no --token option: a token on the command line is saved in the shell's history. Use --token-file <path>, or the " + TOKEN_ENV + " environment variable.");
    }
    if (/secret|service|key/i.test(key)) {
      throw new Error(`there is no --${key} option. Never give the simulator a secret key: a device only needs its own token.`);
    }
    if (!["url", "token-file", "wheel-sensors", "minutes", "walker", "help"].includes(key)) throw new Error(`unknown option --${key}`);
  }
  const minutes = args.minutes === undefined ? null : Number(args.minutes);
  if (minutes !== null && !(minutes > 0)) throw new Error("--minutes must be a number above 0");
  const wheelSensors = args["wheel-sensors"] === undefined ? null : Number(args["wheel-sensors"]);
  if (wheelSensors !== null && wheelSensors !== 1 && wheelSensors !== 2) throw new Error("--wheel-sensors must be 1 or 2");

  if (args.url === undefined) {
    if (args["token-file"] !== undefined) throw new Error("--token-file needs --url: say which project the token belongs to");
    return { mode: "local", walkerId: args.walker ?? null, minutes, wheelSensors };
  }
  if (args.walker !== undefined) throw new Error("--walker is for the local stack. With --url the token says which walker it is");
  const target = ingestUrl(args.url);
  let token, tokenFrom;
  if (args["token-file"] !== undefined) {
    tokenFrom = `the file ${args["token-file"]}`;
    let text;
    try {
      text = readFile(args["token-file"]);
    } catch {
      throw new Error(`could not read ${tokenFrom}`);
    }
    token = checkToken(text, tokenFrom);
  } else if (env[TOKEN_ENV]) {
    tokenFrom = `the ${TOKEN_ENV} environment variable`;
    token = checkToken(env[TOKEN_ENV], tokenFrom);
  } else {
    throw new Error(`with --url, give the walker's token with --token-file <path> or in the ${TOKEN_ENV} environment variable`);
  }
  return { mode: "remote", url: target.url, local: target.local, token, tokenFrom, minutes, wheelSensors: wheelSensors ?? 2 };
}
