# Sensor walker

Firmware, database and web app for a folding two-wheel walker with sensors. It shows how much weight
one person puts on their walker over days, weeks, months and years, with speed and distance.

**A tracking prototype. Not a medical device.** It gives no advice and interprets nothing. Pounds
are measured at the two back legs only, so they are less than the load on the whole walker; compare
them with the same walker's own past numbers (`sensor-walker-plan.md`, section 12).

```
2 load cells (back legs) -> 2 HX711 boards -\
                                             ESP32 -> Wi-Fi -> Supabase "ingest" function
wheel sensor (front wheel) -----------------/                        |
                                                               Supabase Postgres
                                                                     |
                                              Static web app on GitHub Pages (login required)
```

## What is in this repository, and what is not

| Folder | What |
| --- | --- |
| `firmware/` | PlatformIO project for the ESP32 |
| `supabase/` | Database migrations, the `ingest` function, database tests |
| `web/` | The web app (Vite, React, TypeScript) |
| `simulator/` | A fake device and a generator of one simulated year |
| `scripts/` | Checks and small tools |
| `docs/` | The guides below |

**No data and no secret is in this repository.** Readings live only in a Supabase project. Wi-Fi
details, walker tokens and the Supabase secret key are kept in git-ignored files and are checked for
by `npm run firmware:secrets` and `npm run web:secrets`. The web app's two settings (the project's
address and its publishable key) are public by design, since every visitor's browser receives them;
they are held as repository variables, not in a file. The database lets a signed-in user read only
the walkers they were given, and lets an anonymous visitor read nothing. There is no sign-up.
Simulated data is always labeled as simulated.

## State of the work

Built and tested on a laptop: the database and `ingest`, the simulator, the web app, the firmware's
logic. **Nothing has run on a real board yet.** No hardware test is reported as passed here; the
owner runs those and records the results (`docs/bench.md`, `docs/calibration.md`).

## Guides

| For | Read |
| --- | --- |
| The whole setup, in order | `docs/setup.md` |
| Calibration: load cells, reference check, distance per count | `docs/calibration.md` |
| Recovery: what to do when something stops working | `docs/recovery.md` |
| Running the checks | `docs/checks.md` |
| The hosted Supabase project | `docs/hosted.md` |
| Bench day, step by step, with the results sheet | `docs/bench.md` |
| Wiring | `docs/wiring.md` |
| Firmware: behavior, and what could not be tested without a board | `docs/firmware.md` |
| Database and the upload contract | `docs/database.md` |
| The web app | `docs/web.md`, look: `docs/design-spec.md` |
| Simulated data | `docs/simulator.md` |
| The spec, team decisions, coding rules | `sensor-walker-plan.md`, `BRIEF.md`, `AGENTS.md` |

## Run it on a laptop

Node 20 or newer and Docker Desktop. No account is needed.

```
npm install
npm run check:m3     # starts the local stack, loads a simulated year, builds and tests the web app
npm run web:dev      # http://localhost:5173, sign-in in docs/web.md
```

All checks, in this order: `check:m1`, `check:m2`, `check:m4`, `check:live`, `check:pages`,
`check:m3` (last: it leaves the simulated year loaded). `docs/checks.md` says what each proves.

## How the site is published

The web app is a static site on GitHub Pages at `https://stevenbleau.github.io/sensor-walker/`.
GitHub Pages only serves the page. It receives and stores no data.

`.github/workflows/pages.yml` builds and publishes it:

- It runs on a push to `main` that touches the web app or the workflow, and by hand (Actions,
  "Publish the web app to GitHub Pages", "Run workflow").
- It reads two repository **variables** (not secrets): `VITE_SUPABASE_URL` and
  `VITE_SUPABASE_PUBLISHABLE_KEY`.
- Before building, it stops if either is missing, if the address is not `https://`, or if the key is
  a secret key. After building, it stops if a secret key is in the built files.
- It has read access to the repository, publishes with the official Pages actions, runs one
  deployment at a time, runs no tests against the Supabase project and writes nothing to it.

To set it up, once:

1. Make the hosted project and the web app's hosted settings file (`docs/hosted.md`, steps 1 to 5).
2. Repository Settings, Pages, "Build and deployment": set **Source** to **GitHub Actions**.
3. `npm run pages:vars`. It copies the two values from the settings file into the repository's
   variables with the `gh` CLI, refuses a secret key, and prints only the variable names. (By hand:
   Settings, Secrets and variables, Actions, the Variables tab.)
4. Push to `main`, or run the workflow by hand.
5. Supabase dashboard, Authentication, URL Configuration: set the Site URL to the site's address
   `[assumed: only links in emails from Supabase use it; password sign-in works without it]`.

`npm run check:pages` proves on a laptop that the build works under the `/sensor-walker/` subpath and
that the guards stop what they should.

### If the repository is made private

- GitHub Pages for a private repository needs a paid GitHub plan (Pro for a personal account). On
  the free plan, making the repository private unpublishes the site.
- A site published from a private repository on a personal account is still public: anyone with the
  address can load the page. That is fine here: the page holds no data, and nothing is readable
  without a login.
- The Actions variables and the workflow stay as they are. Private repositories have a monthly
  allowance of Actions minutes on the free plan; each run of this workflow takes about a minute or two `[assumed]`.
- Another host for static files, such as Cloudflare Pages, would also work: the build has relative
  paths and needs only the same two settings.
