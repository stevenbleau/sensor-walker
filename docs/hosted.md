# Using a hosted Supabase project

A real board cannot reach the Supabase stack on your laptop: the firmware only uploads over HTTPS
with a verified certificate. For the bench test you need a hosted project.

**These steps were written, not run.** No hosted project existed when they were written. Every command
was checked against the installed Supabase CLI's own help (version 3.8.0), nothing more. You create
the project and run every step yourself.

Your local stack and its simulated data are not touched by any of this.

## 1. Create the project

In the Supabase dashboard: New project. Pick a region near you and a database password, and save the
password in your password manager. Note the **project ref**: the 20 letters in the project's address,
`https://<project-ref>.supabase.co`.

## 2. Link the repository to it

```
npm run supabase -- login
npm run supabase -- link --project-ref <project-ref>
```

`login` opens the browser. `link` asks for the database password.

## 3. Push the migrations

```
npm run supabase -- db push
```

It lists the migrations in `supabase/migrations/` and asks before applying them. Afterwards the
hosted database has every table, with Row Level Security on.

## 4. Deploy `ingest`

```
npm run supabase -- functions deploy ingest --no-verify-jwt
```

`--no-verify-jwt` matters: the walker sends its own token, not a Supabase login, and `ingest` checks
that token itself. `supabase/config.jsonc` already says `verify_jwt: false` for `ingest`; the flag makes
sure of it. Check it once:

```
curl -i -X POST https://<project-ref>.supabase.co/functions/v1/ingest -H "Authorization: Bearer wrong" -H "Content-Type: application/json" -d '{}'
```

The answer must come from `ingest` itself: status 401 with `{"error":"invalid walker token"}`.
If the body mentions a JWT instead, the flag was not applied: deploy again.

## 5. Environment files

Two git-ignored files. Never commit either one, and never paste the secret key anywhere else.

**For the scripts** (`walker:add`): a file named `.env.local` in the repository root, with two lines:

```
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SECRET_KEY=<the secret key>
```

The secret key is in the dashboard under Project Settings, API keys: the one that starts `sb_secret_`
(older projects: `service_role`). It can read and change everything, so it stays in this one file.
`SUPABASE_SERVICE_ROLE_KEY` is accepted as a second name for the same line. To keep the file somewhere
else, pass `--project-file <path>` to `walker:add`.

When this file does not exist, `walker:add` uses the local stack. It always prints which project it
is using, and never prints the key.

**For the web app**: a file named `.env.hosted.local` in `web/`, with two lines:

```
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=<the publishable key>
```

The publishable key starts `sb_publishable_` (older projects: `anon`). This one is meant to be public
(plan section 9). Never put the secret key in any file under `web/`.

## 6. The first user

There is no sign-up page. In the dashboard: Authentication, Users, Add user. Enter your email and a
password, and tick "Auto Confirm User".

## 7. Add the walker

```
npm run walker:add -- --label "Bench walker" --time-zone America/Chicago --wheel-sensors 1 --email <your email>
```

It prints the project it used, the walker's ID, and two lines for `firmware/include/secrets.h`.
The token is shown once and saved nowhere; the database holds only its hash. If you lose it, delete
the walker and add a new one. `--wheel-sensors` must match `WHEEL_SENSORS` in
`firmware/include/config.h`.

### A simulated walker on the hosted project (optional)

To watch the hosted Live page before the board is built, add a second walker flagged as simulated
and feed it from your laptop:

```
npm run walker:add -- --simulated --label "Simulated live walker" --time-zone America/Chicago --email <your email>
```

Save the token it prints into a file that holds nothing else, outside the repository (for example
`~/sim-walker-token`), then:

```
npm run sim:live -- --url https://<project-ref>.supabase.co --token-file ~/sim-walker-token --minutes 10
```

The token is never typed as an argument (it would stay in the shell's history), and `sim:live` never
takes the secret key: it is only a device. `walker:add` needs the secret key as before, from your
environment file. The web app shows "Simulated data" for this walker. Not run against a hosted
project by the engineer: tested against the local stack by address and token only.

**Do not leave it running.** It uploads about once a second: about 3,100 Edge Function calls an hour
of running, about 75,000 a day. The free plan's 500,000 calls a month `[assumed]` would be used up
in under 7 days, leaving none for the real walker. Always pass `--minutes`. The numbers, and what
the real walker's live uploads use, are in `docs/firmware.md`, "Live uploads: what they cost".
To remove the simulated walker and its data, delete its row in the dashboard (Table editor,
`walkers`): everything it sent goes with it.

## 8. The web app against the hosted project

```
npm run web:hosted
```

It serves the web app on http://localhost:5174 using `web/.env.hosted.local`. (`npm run web:dev`
stays on port 5173 and the local stack.) Sign in with the user from step 6. The app opens on the
Live page, which reads once a second while its tab is in view (`docs/web.md`).

Putting the web app on a public address is milestone 8, not this.

## Checking the certificate

The firmware trusts six root certificates (`firmware/src/hal/roots.h`): Google Trust Services R1 and
R4, ISRG Root X1 and X2 (Let's Encrypt), and the two SSL.com 2022 TLS roots. Which root a hosted
project really presents could not be checked **[assumed: one of these six]**. To see it:

```
openssl s_client -connect <project-ref>.supabase.co:443 -servername <project-ref>.supabase.co -showcerts </dev/null 2>/dev/null | grep -E "s:|i:"
```

The last `i:` line names the root. If it is none of the six, uploads will fail with a certificate
error in the serial output: tell the engineer which root it is.

## What is not set up here

- Removing old per-second samples on a schedule (the retention job) on the hosted project.
- A public web address (milestone 8).
