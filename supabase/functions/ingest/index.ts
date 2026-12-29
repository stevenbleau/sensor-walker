// ingest: the only way a walker's data enters the database (plan section 7).
//
//   POST /functions/v1/ingest
//   x-walker-token: <the walker's secret token>
//   body: {firmware, sent_at, samples, events, command_results, now?}
//   200:  {accepted, commands}
//
// The token is never stored. Its SHA-256 hash is compared with walkers.token_hash.
// All writing and summary rebuilding happens in one database transaction (ingest_batch).

import { LIMITS, validateBatch } from "./validate.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
// Provided by the Supabase runtime. Never sent to a client and never written in this repository.
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY") ?? "";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json(405, { error: "use POST" });

  const token = req.headers.get("x-walker-token") ?? "";
  if (token.length < 16 || token.length > 200) return json(401, { error: "invalid walker token" });

  const text = await req.text();
  if (text.length > LIMITS.maxBodyBytes) return json(413, { error: "upload too large, send fewer samples" });

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: "body is not valid JSON" });
  }
  const checked = validateBatch(body, Date.now());
  if (!checked.ok) return json(400, { error: checked.error });

  if (!SUPABASE_URL || !SERVICE_KEY) {
    console.error("ingest: missing SUPABASE_URL or service key in the function environment");
    return json(500, { error: "server is not configured" });
  }

  const rpc = await fetch(`${SUPABASE_URL}/rest/v1/rpc/ingest_batch`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      apikey: SERVICE_KEY,
      authorization: `Bearer ${SERVICE_KEY}`,
    },
    body: JSON.stringify({ p_token_hash: await sha256Hex(token), p_body: checked.batch }),
  });
  if (!rpc.ok) {
    console.error("ingest: database call failed", rpc.status, await rpc.text());
    return json(500, { error: "could not store the upload, send it again later" });
  }
  const result = await rpc.json();
  if (result === null) return json(401, { error: "invalid walker token" });
  return json(200, result);
});
