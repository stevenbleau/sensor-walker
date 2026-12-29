# Checks

One command per milestone. Each runs every automated test for that milestone and exits 0 only if all pass.

## Milestone 1: database and ingest

```
npm run check:m1
```

It starts the local Supabase stack if needed, wipes the local database and reapplies every migration
(`supabase db reset`), then runs the tests in `supabase/tests/` against the running stack.

### Setup on a fresh clone

1. Node 20 or newer, and Docker Desktop running.
2. `npm install` (installs the Supabase CLI and the `pg` test driver into `node_modules`; nothing global).
3. `npm run check:m1`. The first run downloads about 3 GB of Docker images.
4. `npm run db:stop` when finished.

No accounts, keys or env files are needed. The local stack makes its own keys, and the tests read them
from `supabase status` at run time.

### What each test file proves

| Acceptance check (plan section 10, milestone 1) | Test file |
| --- | --- |
| Migrations create every table with Row Level Security on | `supabase/tests/01_schema.test.mjs` |
| Sending the same batch twice leaves totals unchanged | `supabase/tests/02_resend.test.mjs` |
| A wrong token is rejected | `supabase/tests/03_token.test.mjs` |
| An anonymous user can read nothing, and a user cannot see another user's walker | `supabase/tests/04_security.test.mjs` |
| A late batch updates the correct past day | `supabase/tests/05_late_batch.test.mjs` |
| Averages match hand-calculated answers, including walks of very different lengths | `supabase/tests/06_averages.test.mjs` |
| (extra) ingest validation, commands, events, retention purge, goal and baseline rules | `supabase/tests/07_contract.test.mjs` |

### Other commands

| Command | What it does |
| --- | --- |
| `npm run db:start` | Starts only the database, auth, REST, edge runtime and gateway containers |
| `npm run db:reset` | Wipes the local database and reapplies the migrations |
| `npm run test:m1` | Runs the tests without resetting |
| `npm run db:stop` | Stops the stack (data is kept in a Docker volume) |
| `npm run supabase -- <args>` | Any other Supabase CLI command, against the local stack |

## Milestone 2: simulator

```
npm run check:m2
```

It starts the local stack if needed, wipes the local database and reapplies every migration, then runs
the tests in `simulator/tests/` in order. About 1 minute, of which the tests are about 35 seconds.
`npm run check:m1` still passes on the same migrations.

The last test file deletes all simulated data, so the database is clean afterwards.
For milestone 3, run `npm run check:m3` or `npm run sim:year` to put the simulated year (and the local login) back.

| Acceptance check (plan section 10, milestone 2) | Test file |
| --- | --- |
| A fake device sends realistic batches to `ingest`, including offline gaps and resends: afterwards the database equals the device's ledger | `simulator/tests/01_fake_device.test.mjs` |
| A generator creates one year of history with a known weight trend, plus quiet days and missing days: the database equals the manifest for every day | `simulator/tests/02_history.test.mjs` |
| Simulated data is clearly labeled and easy to delete: flagged, a real walker untouched, nothing simulated left | `simulator/tests/04_label_delete.test.mjs` |
| (extra) the simulator's pure logic with no database: hand-worked section 5 numbers, daylight saving days, same seed same year, device against an in-memory server | `simulator/tests/00_unit.test.mjs` |
| (extra) the local login: generated password only in a git-ignored file, signs in, sees only the simulated walker | `simulator/tests/03_login.test.mjs` |

| Command | What it does |
| --- | --- |
| `npm run sim:year` | Generates the simulated year and the local login (`docs/simulator.md`) |
| `npm run sim:device` | Runs the fake device scenario (offline gap, late backlog, resend) |
| `npm run sim:delete` | Deletes every simulated walker, its rows and the simulated login |
| `npm run test:m2` | Runs the milestone 2 tests without resetting |

## Milestone 3: web app on simulated data

```
npm run check:m3
```

It starts the local stack if needed, wipes the local database and reapplies every migration, loads
the simulated year (`npm run sim:year`), writes the web app's local settings, builds the web app, and
runs every milestone 3 test. About 2 minutes, of which the browser tests are about 1 minute 20 seconds. It leaves the
simulated year loaded, so `npm run web:dev` works straight afterwards (`docs/web.md`).

Order matters when running all three: `npm run check:m2` ends by deleting all simulated data. Run
`check:m1`, then `check:m2`, then `check:m3` last (or `npm run sim:year` after `check:m2`).

The browser tests run the built app in Chromium (Playwright), served under `/sensor-walker/` the way
GitHub Pages would serve it, with the browser's clock set to Tokyo time so that any use of the
browser's time zone instead of the walker's would show. Expected numbers come from the simulator's
manifest (`simulator/.local/manifest.json`), not from the app's own code.

| Acceptance check (plan section 10, milestone 3) | Test file |
| --- | --- |
| Every view shows the simulator's known trend correctly: Latest, Day, Week, Month, Year and Custom equal the manifest | `web/tests/e2e/01-views.spec.ts` |
| Daylight saving days, partial weeks and empty periods display properly | `web/tests/e2e/02-calendar.spec.ts` |
| A goal works in both directions, mid-period, at the end, and with too little walking | `web/tests/e2e/03-goals.spec.ts`, `web/tests/db/goal_result.test.mjs` |
| Any custom range gives the same average as a hand calculation | `web/tests/e2e/04-custom.spec.ts` |
| With no baseline or goal set, nothing looks unfinished (at 390 and 1440, with screenshots) | `web/tests/e2e/05-fresh.spec.ts` |
| Works on a phone-size screen: 390 wide, no sideways scroll, every control reachable (also run at 1440) | `web/tests/e2e/06-layout.spec.ts` |
| Plan section 9: no secret key in the built web app | `scripts/check-web-secrets.mjs` (`npm run web:secrets`), proven to catch one by `web/tests/unit/secrets.test.ts` |
| A user cannot record a goal result on someone else's walker | `web/tests/db/goal_result.test.mjs` |
| (extra) the aggregation module with no database: sums before dividing, time zones, 23 and 25 hour days, like-with-like periods, goal progress | `web/tests/unit/aggregate.test.ts` |
| (extra) plan section 8 "Other behavior": sign in and out, walker picker, simulated label, check-in notice, Zero, display factor, baseline, loading, error, offline, no third-party requests | `web/tests/e2e/07-states.spec.ts` |
| Owner reviews the design | Steven. Not automated; `npm run shots:m3` makes the screenshots |

Added after milestone 3 at Steven's request (speed and distance charts, and the layout at every width):

| Acceptance check | Test file |
| --- | --- |
| Speed and distance charts show the simulator's known numbers: for each view, the plotted values and the sentence under the chart equal the manifest's sums for that period | `web/tests/e2e/08-metrics.spec.ts` (the seven tests named after the views) |
| A missing day is a gap on all three metrics; a quiet day shows its real small values | `web/tests/e2e/08-metrics.spec.ts` ("a missing day is a gap…") |
| The goal and baseline lines appear only on Weight | `web/tests/e2e/08-metrics.spec.ts` ("the goal line and the baseline line…") |
| At 390, 600, 768, 1024, 1280 and 1440: no horizontal scroll on any view with each metric selected, and the metric switch is reachable | `web/tests/e2e/09-responsive.spec.ts` ("every view with … selected", once per metric) |
| (extra) the switch by keyboard, its text alternative, the table following it, the choice kept in the URL across reload, back, views and dates | `web/tests/e2e/08-metrics.spec.ts` ("the switch…") |
| (extra) at every width: no clipped or overlapping text, the chart fills its card and follows a resize, no lone narrow column; the layout steps; and proof that the check catches a broken layout | `web/tests/e2e/09-responsive.spec.ts` |
| (extra) speed and distance arithmetic with no database: sums before dividing, 0 against a gap, the rolling speed by hand, one distance unit | `web/tests/unit/aggregate.test.ts` ("speed and distance for the charts") |

In `08-metrics` the plotted values are read from the chart itself (each column of the chart carries
its unrounded value) and compared with sums worked out in the test from the manifest. The Day view is
by hour and the manifest is by day, so there the hours are checked to add up to the day. The Latest
speed line is a 5-second rolling average, so its points are not compared one by one: the sentence and
the per-minute bars and table are, and the rolling arithmetic is in the unit tests.

| Command | What it does |
| --- | --- |
| `npm run web:dev` | Serves the app locally against the local stack |
| `npm run web:build` | Type-checks and builds to `web/dist/` |
| `npm run web:env` | Writes the local settings file from the running stack (public key only) |
| `npm run web:secrets` | Fails if a secret key is in `web/dist/` |
| `npm run test:m3` | Runs the milestone 3 tests without resetting (needs the simulated year and a build) |
| `npm run shots:m3` | Screenshots of every view and state at 390 and 1440 into `qa/report/` (git-ignored), named `m3-<nn>-<what>-<phone or wide>.png`. The speed and distance charts are `m3-<nn>-speed-…` and `m3-<nn>-distance-…`; the sizes in between are `m3-size-<600, 768, 1024 or 1280>-<what>.png` |

### Why the CLI runs through `scripts/supabase-local.mjs`

The edge runtime container mounts `supabase/functions` from the host. This repository sits in iCloud
Drive, and on 2026-12-28 (Docker Desktop 28.0.4, Supabase CLI 3.8.0) starting that container from the
iCloud path hung and jammed the whole Docker daemon until Docker was restarted. The script copies
`supabase/config.jsonc`, `migrations/` and `functions/` to `~/.cache/sensor-walker/supabase-workdir`
before each command and points the CLI there. The repository stays the only source of truth; the copy
can be deleted at any time. Set `SENSOR_WALKER_STACK_DIR` to use a different folder.

Do not run `npx supabase start` directly from this folder while it is in iCloud Drive.
