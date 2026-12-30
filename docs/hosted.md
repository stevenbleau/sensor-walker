# Using a hosted Supabase project

A real board cannot reach the Supabase stack on your laptop: the firmware only uploads over HTTPS
with a verified certificate. For the bench test you need a hosted project.

**The project this prototype uses was set up on 2026-12-29** (by the director, with Steven's
account): all 10 migrations pushed, `ingest` deployed, one user, sign-ups off, one simulated walker.
The engineer did not run these steps: every command below was checked against the installed Supabase
CLI's own help (version 3.8.0, `npm run supabase:hosted -- <command> --help`), and the three rules
under the next heading are what the director found when running them. No real board has uploaded
to the project yet.

Your local stack and its simulated data are not touched by any of this.

## Hosted commands go through `npm run supabase:hosted`

`npm run supabase -- <args>` is for the local stack. `npm run supabase:hosted -- <args>` is the same
wrapper with its working folder set to `~/.cache/sensor-walker/supabase-hosted`
(`scripts/supabase-hosted.mjs`). The link to the hosted project is saved in that folder, so it never
sits in the folder the local stack and its test runs share (`~/.cache/sensor-walker/supabase-workdir`).
The folder's copy of `supabase/` is refreshed from the repository before each command.

It refuses `start`, `stop`, `status` and `db reset`: those are for the local stack, and a reset
must never reach the hosted database. To use another folder, set `SENSOR_WALKER_HOSTED_DIR`.

What the first version of this page had wrong for CLI 3.8.0:

- **Database commands are local by default.** `db push` and `migration list` act on the local
  database unless you add `--remote` (the linked project).
- **A change to a hosted project needs a yes.** Answer the prompt, or pass `--yes`. The CLI accepts
  that only as the flag or as `SUPABASE_YES` exported in your shell.

## 1. Create the project

In the Supabase dashboard: New project. Pick a region near you and a database password, and save the
password in your password manager. Note the **project ref**: the 20 letters in the project's address,
`https://<project-ref>.supabase.co`.

Then turn sign-ups off: Authentication, Sign In / Providers, "Allow new users to sign up" off
`[assumed: the dashboard's wording may differ]`. The app has no sign-up page; this closes the API too.

## 2. Link the hosted folder to it

```
npm run supabase:hosted -- login
npm run supabase:hosted -- link --project-ref <project-ref>
```

`login` opens the browser. With the CLI logged in, `link` asks for no database password, and neither
do the commands below.

## 3. Push the migrations

```
npm run supabase:hosted -- db push --remote --dry-run
npm run supabase:hosted -- db push --remote
```

The first prints the migrations from `supabase/migrations/` that would be applied and changes
nothing. The second applies them after you answer yes (or add `--yes`). **Without `--remote` the
command acts on the local database.** Afterwards the hosted database has every table, with Row Level
Security on. To see what the hosted database has:

```
npm run supabase:hosted -- migration list --remote
```

## 4. Deploy `ingest`

```
npm run supabase:hosted -- functions deploy ingest --no-verify-jwt
```

`functions deploy` is remote only: it uses the linked project and asks for a yes (or `--yes`).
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

If the box was not ticked, the web app's sign-in page says "This account's email is not confirmed
yet. The walker's owner can confirm it in Supabase." Confirm the user in the dashboard
(Authentication, Users), or delete it and add it again with the box ticked.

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

**Do not leave it running without meaning to.** See "What it costs to leave it running" below.
Always pass `--minutes` to `sim:live`.
With a window, and a time limit of its own (15 minutes unless `--minutes` or `--no-limit` says
otherwise; the window has a button for more), it is `npm run sim:gui` with the same options, plus
`--site` for the "Open the Live page" link (`docs/simulator.md`, "The window"):

```
npm run sim:gui -- --url https://<project-ref>.supabase.co --token-file ~/sim-walker-token --site https://<user>.github.io/sensor-walker/
```

To remove the simulated walker and its data, delete its row in the dashboard (Table editor,
`walkers`): everything it sent goes with it.

## 8. The web app against the hosted project

```
npm run web:hosted
```

It serves the web app on http://localhost:5174 using `web/.env.hosted.local`. (`npm run web:dev`
stays on port 5173 and the local stack.) Sign in with the user from step 6. The app opens on the
Live page, which reads once a second while its tab is in view (`docs/web.md`).

## 9. The web app on a public address

GitHub Pages serves the built web app; the data stays in this Supabase project. The steps are in
`README.md`, "How the site is published": `npm run pages:vars` copies the two values of
`web/.env.hosted.local` into the repository's variables, and the workflow builds and publishes.

## Checking the certificate

The firmware trusts six root certificates (`firmware/src/hal/roots.h`): Google Trust Services R1 and
R4, ISRG Root X1 and X2 (Let's Encrypt), and the two SSL.com 2022 TLS roots.

**Checked by the director from this Mac on 2026-12-29:** the hosted project's chain is
`supabase.co` ← Google Trust Services WE6 ← GTS Root R4 (cross-signed by GlobalSign). GTS Root R4 is
one of the six bundled roots, so the chain should verify on the board.

**Still unproven on a board.** Nobody has seen the ESP32 complete this TLS handshake. Two things a
Mac cannot show: that the board's TLS library builds its chain to the bundled GTS Root R4 and not to
the GlobalSign cross-signature (which is not bundled), and that it handles this chain's elliptic
curve keys `[assumed: it does]`. A certificate authority can also change its chain at any time.

To look again:

```
openssl s_client -connect <project-ref>.supabase.co:443 -servername <project-ref>.supabase.co -showcerts </dev/null 2>/dev/null | grep -E "s:|i:"
```

The last `i:` line names the issuer at the top of what the server sends. If uploads fail with a
certificate error in the serial output (`upload failed (http, status -1)` or another negative
number), run this and tell the engineer what it prints.

## What is not set up here

- Removing old per-second samples on a schedule (the retention job) on the hosted project.
- Anything automatic on GitHub that touches this project: the Pages workflow only builds and
  publishes static files.

## What it costs to leave it running

**Calculated, not measured.** The plan limit below is marked `[assumed]`: it is Supabase's free-plan
limit as the engineer remembers it and could not be checked from here. Check the pricing page.

Every upload is one Edge Function call on the hosted project.

| Running | Function calls |
| --- | --- |
| One upload a second | 3,600 an hour, **about 86,400 a day** |
| The automatic loop (awake about 5 minutes in every 6, silent while asleep) | about 3,100 an hour, about 75,000 a day |
| The default 15 minutes of `npm run sim:gui` | about 800 |

The free plan's 500,000 calls a month `[assumed]` is under 6 days at one upload a second, and under
7 days of the automatic loop, leaving none for the real walker. Each upload also stores a row a
second of walking and rebuilds the summaries around it.

- `npm run sim:gui` on a hosted project stops by itself after 15 minutes unless told otherwise.
- `--minutes <n>` sets another length. `--no-limit` removes the limit: it then runs until the
  window is closed or Ctrl+C, and the terminal says what a day of that is. The two together are refused.
- `npm run sim:live` has no limit of its own: always pass `--minutes`.
- What the real walker's live uploads use is in `docs/firmware.md`, "Live uploads: what they cost".
