// The Supabase client (I/O). The URL and the PUBLIC key come from Vite env vars at build time.
// The public (publishable/anon) key is meant to be in the page (plan section 9). The secret
// (service role) key must never be here; scripts/check-web-secrets.mjs fails the build check if it is.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

export const isConfigured = Boolean(url && key);

export const supabase: SupabaseClient = createClient(url || "http://localhost", key || "not-configured", {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "sensor-walker-auth" },
});
