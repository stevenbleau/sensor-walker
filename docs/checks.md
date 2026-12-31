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
the tests in `simulator/tests/` in order. About 3 minutes: the last file loads the year four times
and resets the database once.
`npm run check:m1` still passes on the same migrations.

The last two test files delete all simulated data, so the database is clean afterwards. The local
login's saved password is kept (milestone 4): the next load brings the user back with the same
password (`docs/simulator.md`).
For milestone 3, run `npm run check:m3` or `npm run sim:year` to put the simulated year (and the local login) back.

| Acceptance check (plan section 10, milestone 2) | Test file |
| --- | --- |
| A fake device sends realistic batches to `ingest`, including offline gaps and resends: afterwards the database equals the device's ledger | `simulator/tests/01_fake_device.test.mjs` |
| A generator creates one year of history with a known weight trend, plus quiet days and missing days: the database equals the manifest for every day | `simulator/tests/02_history.test.mjs` |
| Simulated data is clearly labeled and easy to delete: flagged, a real walker untouched, nothing simulated left | `simulator/tests/04_label_delete.test.mjs` |
| (extra) the simulator's pure logic with no database: hand-worked section 5 numbers, daylight saving days, same seed same year, device against an in-memory server | `simulator/tests/00_unit.test.mjs` |
| (extra) the local login: generated password only in a git-ignored file, signs in, sees only the simulated walker | `simulator/tests/03_login.test.mjs` |
| (Steven, 2026-12-28) the local login is stable: the same email and password work after a database reset and a second load; a new password only when the file is deleted or holds none; never printed | `simulator/tests/05_stable_login.test.mjs` |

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
runs every milestone 3 test. About 2 minutes, of which the browser tests are about 1 minute 30 seconds. It leaves the
simulated year loaded, so `npm run web:dev` works straight afterwards (`docs/web.md`).

Order matters: `npm run check:m2` ends by deleting all simulated data and `npm run check:m4` resets the
database. Run `check:m1`, `check:m2`, `check:m4`, `check:live`, `check:pages`, then `check:m3` last (or `npm run sim:year` afterwards).

The browser tests run the built app in Chromium (Playwright), served under `/sensor-walker/` the way
GitHub Pages would serve it, with the browser's clock set to Tokyo time so that any use of the
browser's time zone instead of the walker's would show. Expected numbers come from the simulator's
manifest (`simulator/.local/manifest.json`), not from the app's own code.

The simulated year ends at the moment it is loaded, so which days are missing, and whether today has
any data yet, changes with the date and the hour. Three browser tests assumed otherwise and failed when
run just after midnight on 2026-12-29; they now pick a day that has walking (`dayWithData` in
`web/tests/support.ts`) and accept a missing day in the comparison week. The app was not changed for this.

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

The acceptance checks of milestone 3 are about pounds, so `01` to `04` open every view with Weight
chosen (`?m=weight`); the rest run on the default.

Added after milestone 3 at Steven's request (the metric switch, and the layout at every width):

| Acceptance check | Test file |
| --- | --- |
| Speed and distance show the simulator's known numbers: for each view, the plotted values (speed line, distance dots, running total) and the headline card's figures equal the manifest's sums for that period | `web/tests/e2e/08-metrics.spec.ts` (the seven tests named after the views) |
| A missing day is a gap on all three metrics; a quiet day shows its real small values | `web/tests/e2e/08-metrics.spec.ts` ("a missing day is a gap…") |
| The goal and baseline lines appear only on Weight | `web/tests/e2e/08-metrics.spec.ts` ("the goal line and the baseline line…") |
| At 390, 600, 768, 1024, 1280 and 1440: no horizontal scroll on any view with each metric selected, and the metric switch is reachable | `web/tests/e2e/09-responsive.spec.ts` ("every view with … selected", once per metric) |
| (extra) the switch by keyboard, its text alternative, the table following it, the choice kept in the URL across reload, back, views and dates | `web/tests/e2e/08-metrics.spec.ts` ("the switch…") |
| (extra) at every width: no clipped or overlapping text, the chart fills its card and follows a resize, no lone narrow column; the layout steps; and proof that the check catches a broken layout | `web/tests/e2e/09-responsive.spec.ts` |
| (extra) speed and distance arithmetic with no database: sums before dividing, 0 against a gap, the rolling speed by hand, one distance unit | `web/tests/unit/aggregate.test.ts` ("speed and distance for the charts") |

Added on 2026-12-29 at Steven's request (Activity, the fourth measurement; `docs/web.md`). These run
inside `npm run check:m3`; the browser file runs at 390 wide and at 1440 wide.

| Acceptance check | Test |
| --- | --- |
| The activity figures for a day, a week, a month and a year from known walks: times add up, counts, average and longest session, days with a session, time in use | `web/tests/unit/activity.test.ts` ("a day", "a week", "a month and a year") |
| A session crossing midnight, and the 23 and 25 hour days: the walker's local day of its start | same file ("which day a session belongs to…") |
| An empty period against a period with data: no data is a gap, in use with no session is zero | same file ("an empty period is not a period with data") |
| The time formatting: "1 h 12 min", "8 min", "under 1 min"; the word "session" from one constant | same file ("the time of activity as text") |
| Activity can be chosen on Trends at phone and desktop sizes; the choice (`m=activity`) survives a reload and moving between periods and dates | `web/tests/e2e/14-activity.spec.ts` ("Activity is the fourth choice…") |
| On a day, the headline time equals the sum of the listed sessions' lengths, the number of sessions equals the number of rows, and each row is the manifest's walk. Each row's length is written to the second ("3 min 40 s", "40 s"), and the rows as read from the screen add up to the headline (Steven, 2026-12-29: rows rounded to minutes did not) | same file ("a day: the headline time…": the row texts are read back into seconds and added; `expectSessions` checks every row's words on every view) |
| Week, month and year show the chart of walking time and the count, equal to the manifest; a chosen day lists its sessions; a month opens from the year; days to come and days with no data have no bar | same file ("a week…", "a week in progress and a month with a gap…", "a month and a year…") |
| Latest and Custom range, and two ranges side by side with nothing said about the difference | same file ("latest and custom range…") |
| A period with nothing recorded says "No sessions recorded" and shows no number | same file ("a period with nothing recorded…") |
| The sessions cannot be read: a plain message, no crash, and Try again works | same file ("when the sessions cannot be read…") |
| The simulated-data tag is there; no goal, baseline, comparison, "enough data" note, advice or judging word; only the app's colors; nothing cut off, overlapping or off the window; tiles aligned | same file ("every Activity view…", "the Activity views at the sizes in between…") |
| The other three measurements are unchanged | every earlier file of `web/tests/e2e/`. Two of their lines name the switch's choices and now list four (`08-metrics.spec.ts`, `09-responsive.spec.ts`); nothing else in them was touched |

The same run saves `qa/report/activity-<day|week|month|year|…>-<phone|wide>.png` for looking at.

Added on 2026-12-28 at Steven's request (distance is the headline by default, in the Telo style):

| Acceptance check | Test file |
| --- | --- |
| With no metric in the URL, every view's headline is distance and equals the manifest's total for that period; the previous-period figure equals the manifest's total for the same days | `web/tests/e2e/10-distance.spec.ts` ("with no metric in the URL…", "Latest: the headline…") |
| The running total at each bucket equals the manifest's cumulative sum; a missing day adds nothing and is marked as no data | `web/tests/e2e/10-distance.spec.ts` ("the running total at each bucket…"); every view's running total in `08-metrics.spec.ts` |
| Choosing Weight gives the same numbers, notes and goal line as before | `web/tests/e2e/01` to `04` (all run on the Weight view), `10-distance.spec.ts` ("choosing Weight…") |
| No "better", "worse", "ahead", "behind", "passed", "beat" or "lead" anywhere in the app's text | `web/tests/e2e/10-distance.spec.ts` ("no better, worse…": every view with each metric, as chart and as table, Goals with goals in every state, Walker; it first proves it can see such a word) |
| At 390, 768, 1024 and 1440 with Distance as headline: no horizontal scroll, the dot matrix and list fit their cards | `web/tests/e2e/10-distance.spec.ts` ("at 390, 768, 1024 and 1440…"), and `09-responsive.spec.ts` at six widths |
| (extra) the list: each day against the previous period's same day, neutral words, one style for more and less; tapping a day lists its walks | `web/tests/e2e/10-distance.spec.ts` ("the list…") |
| (extra) the running total, the dot size (8 to 12 dots) and the difference wording with no database | `web/tests/unit/aggregate.test.ts` ("distance as the headline…") |

Added on 2026-12-28 at Steven's request (the styling matches his Figma file; `docs/design-spec.md`):

| Acceptance check | Test file |
| --- | --- |
| Computed styles on the Week view at 390 wide equal the spec: body background, page padding, 48 px header, page title 34 / 40 / 500; 16 px to the switch, 16 px to the cards, 8 px between cards | `web/tests/e2e/11-figma-style.spec.ts` ("page…") |
| Period switch height 44, padding 2, the active segment's colors; the metric and Chart / Table switches by the same rules, equal-width | `11-figma-style.spec.ts` ("period switch…") |
| Cards radius 28 and padding 20; headline number 48px / 48px / 700 / -1.44px on Distance, Speed and Weight; unit 17px / 24px, 8 px after it on its baseline; kicker 13px / 16px / 0.78px uppercase; 8 px and 4 px inside the headline card | `11-figma-style.spec.ts` ("cards…") |
| Stats in Stat/Value 20 / 32, centred | `11-figma-style.spec.ts` ("stats…") |
| A dot is 10 by 10, 2 px apart, at least 8 tall, label 6 px below; legend as specified | `11-figma-style.spec.ts` ("dot matrix…") |
| Line chart: 160 px plot, 36 px scale column, 7 px points, 10 px now dot, two-line day labels | `11-figma-style.spec.ts` ("line chart…") |
| Day-by-day rows: 64 px and 96 px columns, 12 px padding and gaps, rules between rows, one style for more and less | `11-figma-style.spec.ts` ("day-by-day rows…") |
| Nav height 64, radius 32, 48 px round icon-only items, each with its accessible name and a `title`; the sidebar keeps text labels | `11-figma-style.spec.ts` ("bottom nav…", "chips, the list row card…") |
| Chips accent-tint, 6 by 12, Label/Small; the list row card radius 24 | `11-figma-style.spec.ts` ("chips, the list row card…") |
| No stray sizes: every text on every view (chart and table) is one of the spec's 14 type styles | `11-figma-style.spec.ts` ("every text…") |
| The stylesheet's tokens equal the spec's, and no rule sets type, a radius, a gap, padding or a margin with a literal value | `web/tests/unit/tokens.test.ts` |
| Contrast 4.5 to 1, tap targets, focus rings, no clipped or overlapping text at six widths | unchanged: `06-layout.spec.ts`, `09-responsive.spec.ts` |

Added on 2026-12-28, the polish round (Steven: "Fix the polish list"):

| Fix | Test file |
| --- | --- |
| 1. Weight chart: goal and baseline lines look different, each labeled on the chart, labels overlap nothing (points, lines, other labels, axis) at 390, 768, 1024, 1280 and 1440; legend swatches match the lines | `web/tests/e2e/12-polish.spec.ts` ("weight chart…"); placement rules in `web/tests/unit/aggregate.test.ts` ("a line's label…") |
| 2. One dot is 1, 2, 2.5 or 5 times a power of ten; columns 7 to 13 dots | `aggregate.test.ts` ("one dot is a round number…"), `12-polish.spec.ts` ("dot matrix…"), `08-metrics.spec.ts` (every view) |
| 3. One unit down each list, table column and chart; feet whole, miles two decimals; the walks table too | `12-polish.spec.ts` ("one distance unit…"), `aggregate.test.ts` ("one unit down a list…"), `10-distance.spec.ts` ("the list…") |
| 4. The metric switch above the headline card, under the date row, on every view at six widths | `12-polish.spec.ts` ("the Distance / Speed / Weight switch…"), `11-figma-style.spec.ts` ("page…", "period switch…") |
| 5. "5 goals" / "1 goal", not "5 kept" | `03-goals.spec.ts` (the four past goals), `aggregate.test.ts` ("how many past goals…") |
| 6. At 1024, 1280 and 1440 the headline and the stats are one card with no large empty area | `12-polish.spec.ts` ("wide screens…"), `09-responsive.spec.ts` ("the layout steps…") |
| 7. Chart headings on one line at 768, 1024, 1280 and 1440; charts stacked until there is room | `12-polish.spec.ts` ("the two chart headings…") |
| 8. A day that has not happened shows empty dots only; legend and note stay; line charts unchanged | `12-polish.spec.ts` ("dot matrix…") |

In `08-metrics` and `10-distance` the plotted values are read from the chart itself (each column of
a chart carries its unrounded value) and compared with sums worked out in the test from the manifest.
The Day view is by hour and the manifest is by day, so there the hours are checked to add up to the
day. The Latest speed line is a 5-second rolling average, so its points are not compared one by one:
the headline and the per-minute bars and table are, and the rolling arithmetic is in the unit tests.

| Command | What it does |
| --- | --- |
| `npm run web:dev` | Serves the app locally against the local stack |
| `npm run web:build` | Type-checks and builds to `web/dist/` |
| `npm run web:env` | Writes the local settings file from the running stack (public key only) |
| `npm run web:secrets` | Fails if a secret key is in `web/dist/` |
| `npm run test:m3` | Runs the milestone 3 tests without resetting (needs the simulated year and a build) |
| `npm run shots:m3` | Screenshots of every view and state at 390 and 1440 into `qa/report/` (git-ignored), named `m3-<nn>-<what>-<phone or wide>.png`. The plain names show the default, Distance, as the headline; Weight and Speed as the headline are `m3-<nn>-weight-…` and `m3-<nn>-speed-…`; the sizes in between are `m3-size-<600, 768, 1024 or 1280>-<what>.png` |

## Milestone 4: firmware logic, tested without hardware

```
npm run check:m4
```

It starts the local stack if needed, wipes the local database and reapplies every migration, then
runs: the firmware's unit tests on the laptop, a compile of all four build modes (with 2 wheel sensors
and with 1), the contract test against the local `ingest`, the wheel sensor database and web tests, the
script tests, and the firmware secrets check. About 3 minutes once PlatformIO has its tools; the first
run downloads them.

It needs PlatformIO Core (`pio`) installed (`docs/bench.md`). It leaves the database without simulated
data, so run `npm run check:m3` after it. Order for all checks: `check:m1`, `check:m2`, `check:m4`,
then `check:m3` last.

**No hardware test is part of this, and none has been run.** Only Steven runs those
(`docs/bench.md`, results sheet). What could not be tested without a board: `docs/firmware.md`.

| Acceptance check (plan section 10, milestone 4) | Test |
| --- | --- |
| Unit tests cover in-use detection | `firmware/test/test_logic/test_main.cpp`, tests named `in_use_*` (4), `sampling_*` (2), `pulses_*` (3) |
| Unit tests cover zeroing rules | same file, `zero_*` (5), `commands_zero_*` (2) |
| Unit tests cover batching | same file, `batching_*` (3) |
| Unit tests cover retry | same file, `retry_*` (5) |
| Unit tests cover time correction | same file, `time_*` (5) |
| Unit tests cover sleep decisions | same file, `sleep_*` (7) |
| All build modes compile: `bench`, `calibrate`, `powerbank_test`, `production` | `scripts/firmware-build.mjs` (`npm run test:m4:build`): each mode with `WHEEL_SENSORS` 2 and 1 |

| Also asked for (Steven, 2026-12-28) | Test |
| --- | --- |
| One wheel sensor in the firmware: only that pin counts and wakes, the unused count is 0, the wheel mismatch fault is never raised | `test_main.cpp`: `wheels_one_sensor_only_that_pin_counts_and_wakes`, `wheels_one_sensor_on_the_right`, `faults_wheel_mismatch_only_with_two_sensors` |
| Two wheel sensors in the firmware: the plan's behavior | `test_main.cpp`: `wheels_two_sensors_both_count_both_wake_and_a_mismatch_is_a_fault` |
| `calibrate` distance uses the configured sensor(s) only | `test_main.cpp`: `calibrate_distance_uses_the_configured_sensors_only` |
| Database: a one-sensor walker gets the right distance; a two-sensor walker is unchanged; a resend does not double it; only 1 or 2 allowed; rebuild after a change | `supabase/tests/08_wheel_sensors.test.mjs` |
| Web app's Latest view divides by the walker's setting | `web/tests/unit/wheel-sensors.test.ts` |
| Contract: the firmware's payload builder (laptop build) posts to the local `ingest` and gets 200 with every sample accepted; a repeat does not double distance; a `zero` command comes back, the firmware's parser reads it, and its result is accepted | `firmware/contract/contract.test.mjs` |
| The firmware version is sent as `firmware` | `test_main.cpp`: `upload_sends_the_firmware_version_and_boot_event`, `json_upload_is_exactly_the_contract`; and the contract test |
| Commands, faults, upload JSON, block format, power bank run arithmetic | `test_main.cpp`: `commands_*`, `faults_*`, `json_*`, `powerbank_run_history`, `calibrate_counts_per_pound` |
| `walker:add` adds a real walker with only the token's hash stored, links it by email, prints the token once, writes no file, never prints a secret key, and uses the project the environment file points at | `scripts/tests/add-walker.test.mjs` |
| No secret in the repository: `secrets.h` ignored and untracked, the example holds placeholders only, no token, Wi-Fi value or secret key in a tracked file | `npm run firmware:secrets` (`scripts/check-firmware-secrets.mjs`), itself tested by `scripts/tests/firmware-secrets.test.mjs` |
| `sim:delete` and `check:m2` keep the saved login's password | `simulator/tests/05_stable_login.test.mjs` (`sim:delete keeps the saved password…`, and the last test), `simulator/tests/04_label_delete.test.mjs`; run by `npm run check:m2` |

| Command | What it does |
| --- | --- |
| `npm run test:m4:unit` | The 68 firmware logic tests: 54 from milestone 4 at upload interval 300, 14 for live uploads (`pio test -e native -d firmware`) |
| `npm run test:m4:build` | Compiles the four modes, with 2 and with 1 wheel sensor, live and at interval 300 (12 builds) |
| `npm run test:m4:contract` | The contract test (needs the local stack) |
| `npm run test:m4:db` | The wheel sensor database and web tests |
| `npm run test:m4:scripts` | The `walker:add` and secrets check tests |
| `npm run firmware:secrets` | The secrets check on the tracked files |
| `npm run walker:add -- …` | Adds a real walker (`docs/hosted.md`) |
| `npm run web:hosted` | Serves the web app on port 5174 against a hosted project (`docs/hosted.md`). Written, not run |

## Live feed (Steven, 2026-12-29)

```
npm run check:live
```

It starts the local stack if needed, wipes the local database and reapplies every migration, then
runs the live tests of each part: database, firmware (laptop tests, 12 compiles, contract),
simulator, and, after loading the simulated year and building the web app, the web unit tests and
the Live page's browser tests at 390 and 1440. About 6 minutes: the browser tests run in real time,
a second at a time. It leaves the simulated year loaded. Screenshots go to `qa/report/live-*.png`.

No hardware test is among these. The firmware's upload task only compiles (`docs/firmware.md`).

| Asked for | Test |
| --- | --- |
| **Firmware.** One upload a second while awake | `firmware/test/test_logic/test_main.cpp`: `test_live_*` (`one_upload_a_second…`) |
| `now` in every upload, in use or not | same file, `test_live_*` (`now_in_every_upload…`); `firmware/contract/contract.test.mjs` |
| A slow or failed upload loses nothing and the backlog drains; Wi-Fi down keeps sampling and storing | same file, `test_live_*` (slow, failed, lost reply, offline then back) |
| Interval 300 behaves exactly as before | The 54 milestone 4 tests, which now build their rig with interval 300; `test_config_*` |
| Sleep rules unchanged; the last upload before sleep says so | same file, `test_live_*` (sleep, wake, check-in); the contract test's last `now` |
| All four modes compile with 1 and 2 wheel sensors, live and at 300 | `scripts/firmware-build.mjs` (`npm run test:m4:build`) |
| **Database.** `now` is validated; with no samples it is valid; it never touches samples, summaries or walks | `supabase/tests/09_live.test.mjs` |
| Only the newest reading is kept; an older one never replaces it; a repeat is safe | same file |
| `asleep_since` is set by the first sleeping reading, kept by later ones, cleared by waking | same file |
| A user reads the live row and `live_feed` only for their walkers; nobody but `ingest` writes | same file; `supabase/tests/01_schema.test.mjs` (Row Level Security on) |
| Uploads without `now` keep working | same file; every earlier test (`check:m1`, `check:m2`) |
| **Web.** Sign-in lands on `#/live`; the nav is Live, Trends, Goals, Walker on phone and desktop | `web/tests/e2e/13-live.spec.ts` ("sign-in lands on Live…"); `11-figma-style.spec.ts` (four nav items) |
| Never heard from | same test: status, dashes, no invented number |
| Live: weight, left, right, speed, the walk and today equal what was sent | `13-live.spec.ts` ("live: the numbers are what was sent…"), numbers worked by hand in the file |
| The chart advances every second; a gap is left open | same test (`data-last-t` moves on; two separate runs after 4 silent seconds) |
| A stale feed is marked stale; old numbers are not shown as current | same test: "No update for N seconds" counting up, "Last known reading" with its time, the word "now" gone |
| Awake and not in use; asleep since a time (not "no update"); awake again | `13-live.spec.ts` ("awake and not in use, asleep…") |
| Three charts in the order Distance, Speed, Weight | `13-live.spec.ts` ("live: the numbers are what was sent…") |
| The distance line ends at the distance sent through `ingest` in the window, and the number is written beside the chart | same test: seconds sent x 325 mm, worked by hand; `web/tests/unit/live.test.ts` ("distance covered within the window") |
| A gap in readings is a gap in the distance line; it picks up at the same level | same test (two pieces, open seconds between them); `live.test.ts` |
| The status card is back: first card, dot, title and sentence in every state, and no status in the header | `13-live.spec.ts` (`statusCardOnce` in never, live, stale, awake, asleep and at seven widths; each state's sentence) |
| While live nothing in the status card changes from one second to the next; no number blanks or changes width | `13-live.spec.ts` ("while live, the status card does not change…"): with `sim:live` running, the card's text and box and every live number sampled every 100 ms for 5 s |
| **One meaning of session** (Steven, 2026-12-29: "Yes, same rule"): `live_feed`'s `session` is the current or latest stored walk. The gap rule at 59 s and at 60 s | `supabase/tests/11_live_session_rule.test.mjs` ("the gap rule…"; also in `check:m1`) |
| The minimum length: 9 walking seconds is not a session, 10 is | same file ("the minimum length…") |
| The first seconds of a walk: counted from the first second, marked not counted, never stepping back when it becomes a session (1 to 12 seconds, one by one) | same file ("the first seconds of a walk…") |
| A walker paused inside the gap is still "this session"; after the gap it is the "last session", equal to the stored walk a user reads for Activity; a sleep or a wake changes nothing | same file ("a walker paused inside the gap…") |
| A late batch that joins two walks | same file ("a late batch…") |
| The gap and the minimum come from `app_config`, not from numbers in the function | same file ("the gap and the minimum are read from app_config…": both changed, then put back) |
| Another user's walker stays invisible; the answer keeps every key an older page reads; still security invoker, not open to the public | same file ("another user's walker…"); `10_live_session.test.mjs` ("a user without access…") |
| The uploads of the earlier session tests under the one rule: two walks with a long pause are two sessions; events start and end nothing; wheel sensors | `supabase/tests/10_live_session.test.mjs` (its first two tests were written for the time awake and were changed to the one rule) |
| This session on the page: whole feet with a thousands separator; the earlier walk is not in it; "since 7:11 pm"; "Last session" with its start and length when silent or asleep; it goes on after a short pause and a wake | `13-live.spec.ts` ("this session: feet of the current session…"); `web/tests/unit/live.test.ts` ("the session") |
| Last session on Live is the session Activity lists: same start, same distance to the millimetre, same length to the second | `13-live.spec.ts` ("last session on Live is the session Activity lists…": the Live page, then the Activity day's last row, then the stored row) |
| The first ten seconds of a walk on the page: "This session" from the first second, "under 10 s so far" nine times, the number only goes up | `13-live.spec.ts` ("the first ten seconds of a walk…") |
| The new page against a database without the migration: the stored walk by the same rule, no crash; with no `session` key at all, the same | `13-live.spec.ts` ("a database from before the one rule…": the old answer played back); `live.test.ts` ("comes from the database's session…") |
| Nothing recorded yet: a dash and the one rule in a sentence | `13-live.spec.ts` ("sign-in lands on Live…") |
| Charts stacked under 768, two and one from 768, three across from 1280; no sideways scroll | `13-live.spec.ts` ("a hidden tab stops asking…": the widths loop) |
| A hidden tab stops asking and catches up when shown | `13-live.spec.ts` ("a hidden tab stops asking…"): requests counted |
| 390 to 1440 with no sideways scroll, charts and labels inside their cards | same test at seven widths; every state at 390 and 1440 |
| Wording: no advice or judgment, "Simulated data", the not-a-medical-device line | every state in `13-live.spec.ts` (`plainWording`) |
| 48 px headline number, cards radius 28, tokens only | `13-live.spec.ts` (computed style); `web/tests/unit/tokens.test.ts` |
| (extra) the page's rules with no database: states, ages, speed looking back, walk in progress, gaps, scale | `web/tests/unit/live.test.ts` |
| **Simulator.** `sim:live`: the loop, `now` in every upload, nothing lost on failures | `simulator/tests/06_live.test.mjs` (pure tests) |
| It feeds the Live page of the saved login | `13-live.spec.ts` ("`npm run sim:live` feeds the Live page…") |
| Local by default; another project by address and token from a file or the environment; no token argument, no secret key | `06_live.test.mjs` (target rules; the real command against the local stack both ways) |
| Flagged simulated and removed by `sim:delete` | `06_live.test.mjs` |
| `walker:add -- --simulated` | `scripts/tests/add-walker.test.mjs` |

| Command | What it does |
| --- | --- |
| `npm run sim:live` | The live fake device (`docs/simulator.md`) |
| `npm run test:live:db` | The live database tests |
| `npm run test:live:firmware` | Firmware unit tests, compiles and contract test |
| `npm run test:live:sim` | The `sim:live` and `walker:add` tests. Deletes all simulated data: load the year again afterwards |
| `npm run test:live:web` | Web unit tests, the secrets check and the Live browser tests (needs the year loaded and the app built) |

## Milestone 8: the web app on GitHub Pages (2026-12-29)

```
npm run check:pages
```

It starts the local stack if needed, wipes the local database and reapplies every migration, loads
the simulated year, builds the web app, then runs: the workflow and guard tests, the `pages:vars`
and `supabase:hosted` tests, the sign-in and bundle check unit tests, the bundle secrets check on
the build, and the subpath and sign-in browser tests at 390 and 1440. About 1 minute. It leaves the
simulated year loaded.

**Nothing in it touches GitHub or the hosted Supabase project.** `gh` and the Supabase CLI are
replaced by stand-ins that only write down how they were called. The workflow has not run on GitHub:
that needs the push to `main`, which the director does.

| Asked for | Test |
| --- | --- |
| The workflow file parses; it runs on a push to `main` that touches the web app or the workflow, and by hand | `scripts/tests/pages-workflow.test.mjs` ("the workflow parses…") |
| Least permissions (`contents: read`, `pages: write`, `id-token: write`), one deployment at a time, a build job and a deploy job and nothing else, official actions only, no command but the guard, `npm ci`, the build and the bundle check | same file ("least permissions…", "order…") |
| The two settings come from repository variables, never secrets | same file ("the two settings…") |
| The guard stops the build when a variable is missing, the address is not `https://`, or the key is a secret key (`sb_secret_…`, or a legacy key whose role is not `anon`); it never prints a value | same file, the five "guard step…" tests. They take the guard step's command from the workflow and run it with good and bad values |
| The bundle check runs on the built files and fails on a planted secret key | same file ("bundle check step, run for real…"); `web/tests/unit/secrets.test.ts`; `npm run web:secrets` on the real build |
| `npm run pages:vars`: reads the hosted settings file, refuses a secret key the same way, sets the two variables with `gh`, each value on standard input, prints only names and the repository; `--repo`, default from `origin`; stops when `gh` fails | `scripts/tests/pages-vars.test.mjs` (six tests, stand-in `gh` on the PATH) |
| `npm run supabase:hosted` runs the CLI in `~/.cache/sensor-walker/supabase-hosted`, never the local stack's folder; refuses local-stack commands and `db reset` | `scripts/tests/pages-vars.test.mjs` (the two "supabase:hosted…" tests, stand-in CLI) |
| Under `/sensor-walker/`: the sign-in page loads, every file and font is found, nothing is asked of the site root (the server's own request list, which includes a browser's favicon request) | `web/tests/pages/01-subpath.spec.ts` ("the sign-in page loads…", "the built files name nothing…", "the address without its last slash…") |
| Hash routes work after a reload under the subpath: Live, Week with a metric, Month, Goals, Walker; an unknown route; sign-out | same file ("hash routes keep working…") |
| Sign-in: a wrong password (for real, local stack) and an unconfirmed email (the server's answer played back) get different messages; anything else keeps the connection message | `web/tests/pages/02-signin.spec.ts`; `web/tests/unit/signin.test.ts` |
| Live: the Distance graph's number reads as the window's ("+25 ft in the last two minutes") | `web/tests/e2e/13-live.spec.ts` ("this session…"), in `check:live` |
| Live at 390: nothing under the stats wraps; each stat's few words and the "Last known reading" line take one line | same test (`oneLine`), in `check:live`; `web/tests/unit/live.test.ts` ("the session") |

Not automated: that the unconfirmed-email answer of a hosted project is exactly the one played back
(the local stack does not ask for confirmation), and the certificate chain in `docs/hosted.md`
(checked by hand by the director, unproven on a board).

| Command | What it does |
| --- | --- |
| `npm run pages:vars [-- --repo owner/name]` | Sets the two repository variables from the hosted settings file. **Writes to GitHub**: Steven runs it |
| `npm run pages:guard` | The workflow's guard, on the two values in your environment |
| `npm run supabase:hosted -- <args>` | The Supabase CLI for the hosted project (`docs/hosted.md`) |
| `npm run test:pages` | The milestone 8 tests without resetting (needs the simulated login and a build) |

### Why the CLI runs through `scripts/supabase-local.mjs`

The edge runtime container mounts `supabase/functions` from the host. This repository sits in iCloud
Drive, and on 2026-12-28 (Docker Desktop 28.0.4, Supabase CLI 3.8.0) starting that container from the
iCloud path hung and jammed the whole Docker daemon until Docker was restarted. The script copies
`supabase/config.jsonc`, `migrations/` and `functions/` to `~/.cache/sensor-walker/supabase-workdir`
before each command and points the CLI there. The repository stays the only source of truth; the copy
can be deleted at any time. Set `SENSOR_WALKER_STACK_DIR` to use a different folder.

Do not run `npx supabase start` directly from this folder while it is in iCloud Drive.

## The simulator's window (Steven, 2026-12-29)

```
npm run check:gui
```

It starts the local stack if needed, wipes the local database and reapplies every migration, loads
the simulated year, builds the web app, then runs the window's tests: the control and the rig with
no clock or network, the server and the real command against a stand-in for `ingest` on this
machine, and a browser at the window's size, once in every state and once beside the web app's Live
page on the local stack. About 2 minutes. It leaves the simulated year loaded. Screenshots go to
`qa/report/sim-gui-*.png`. Nothing in it touches a hosted project.

Run it before `check:m2` (which deletes the simulated data) or load the year again afterwards.
`check:m2`, `check:live` and `check:m3` still pass unchanged: `sim:live` now takes its upload loop
from `simulator/lib/live-runner.mjs`, which the window shares.

| Asked for | Test |
| --- | --- |
| Left alone it is `sim:live`: the automatic loop sends exactly the same uploads | `simulator/gui/tests/01_control.test.mjs` ("the automatic loop sends exactly what sim:live sends"); `simulator/tests/06_live.test.mjs` unchanged, in `check:m2` and `check:live` |
| Stop and Start change what the device samples and uploads: walking seconds and wheel counts only while walking; not in use after Stop; `sleeping` after the idle time, then silence; a wake event on Start | `01_control.test.mjs` ("Stop and Start…"); the real command over HTTP in `03_server.test.mjs` ("the command…") |
| Manual walking is the loop's walking: same speed, weight and scatter | `01_control.test.mjs` (same test: second for second against `liveReading`) |
| The switch returns to the loop | `01_control.test.mjs` ("the switch…"); `browser/01-states.spec.ts` |
| The hosted time limit stops the uploads: 15 minutes by default, hands off, asleep, then nothing, no hourly check-in; "15 more minutes" | `01_control.test.mjs` ("a time limit…", "a hosted project gets 15 minutes…"); `browser/01-states.spec.ts` ("a hosted project…") |
| `--no-limit` on a hosted project never ends by time (26 hours of simulated seconds), sends exactly what the device with no window sends, and still sleeps and wakes every loop; without it a hosted project keeps 15 minutes; the local stack is unchanged | `01_control.test.mjs` ("--no-limit on a hosted project…") |
| `--no-limit` with `--minutes` is refused | `01_control.test.mjs` ("--no-limit together with --minutes is refused…") |
| The window's words: "No time limit" and no button; a long limit as hours and minutes ("Time left 9 h 59 min"), the button still adds 15 minutes; a clock under an hour | `01_control.test.mjs` ("the countdown's words…"); `browser/01-states.spec.ts` ("a hosted project with no time limit says so…"; screenshots `sim-gui-hosted-no-limit.png`, `sim-gui-hosted-long-limit.png`) |
| The numbers shown are the device's own readings | `01_control.test.mjs` ("the window's numbers…"); against the database through the Live page in `browser/02-live.spec.ts` |
| The window's session is the Live page's: pauses under the walk gap join, 61 s after the last walking second it is "Last session", a burst under 10 s is not one, the first seconds never step back | `01_control.test.mjs` ("the window's session is the Live page's…": against the rule worked out in the test from the uploads); `browser/02-live.spec.ts` (the window's feet against the Live page's) |
| The server refuses a wrong Host, a wrong Origin and a missing or wrong key, serves only its fixed files, and binds only 127.0.0.1 | `03_server.test.mjs` ("the server: 127.0.0.1 only…") |
| It exits when the page stops checking in (about 10 s), after one last upload; nothing is left running | `03_server.test.mjs` ("the command…": the stream is closed, the process ends, the port is closed) |
| Ctrl+C: the page is told, one last upload, exit | `03_server.test.mjs` ("Ctrl+C…"); `browser/02-live.spec.ts` |
| The token appears in no response and no log line; no token argument, no secret key | `03_server.test.mjs` (every response and the whole output searched; "a refused token…"; "the command refuses…") |
| Starts in about a second | `03_server.test.mjs` ("the command…": ready in under 3 s on a busy machine) |
| The page loads, the man is animated, Stop then Start change the state shown and the numbers, and the web app's Live page shows the same state within a few seconds | `browser/02-live.spec.ts` (the real command on the local stack; left, right, speed and session feet compared with the Live page) |
| Every state at the window's size: walking, in use and not moving, hands off, asleep; hosted with time left, time up, an upload error, a refused token, stopped; a narrow window | `browser/01-states.spec.ts`; screenshots `qa/report/sim-gui-*.png` |
| "SIMULATED DATA" and the not-a-medical-device line always; no advice words; nothing scrolls | `browser/01-states.spec.ts` (`always`, in every state) |
| The button and the switch have accessible names and visible focus; Space toggles | `browser/01-states.spec.ts` (roles and names, the focus ring's computed style, Space with the focus on the page, on the button and on the switch) |
| `prefers-reduced-motion`: a still pose for each state | `browser/01-states.spec.ts` ("reduced motion…") |
| The walk: a foot on the floor does not slide, the legs reach and do not come apart at a joint, knees bend forward, the hands stay on the grips, the stride rate follows the speed, the wheels turn with the floor | `simulator/gui/tests/02_rig.test.mjs`; hands on the grip in the browser in `browser/01-states.spec.ts` |

Not automated: how the walk looks. The engineer read the screenshots; Steven judges it by eye.
Checked by hand once on this Mac (2026-12-29), with a stand-in for `ingest`: the real Chrome window
opens at 860 by 680, with Chrome not running and with it already running, and closes on Ctrl+C.
Never run against a hosted project.

| Command | What it does |
| --- | --- |
| `npm run sim:gui` | The live fake device with its window (`docs/simulator.md`, "The window") |

## Sit-to-stand spikes in the live fake device (Steven, 2026-12-30)

```
npm run check:m2 && npm run check:live && npm run check:gui && npm run check:pages && npm run check:m3
```

No new command: the spikes' tests are in the checks that already cover the live fake device, its
window and the Live page. Run them in this order, `check:m3` last (it leaves the simulated year loaded).

| Check | Test |
| --- | --- |
| Every spike lasts 3 to 8 s and the lengths differ from one occurrence to the next; the same occurrence repeats exactly | `simulator/tests/06_live.test.mjs` ("every spike lasts 3 to 8 seconds…": 300 loops read second by second); `simulator/gui/tests/01_control.test.mjs` ("a manual spike is the loop's spike…": 60 presses) |
| The peak is above the walking level and each cell stays under its limit (110 lb bench, 441 lb cell); no wheel counts during a spike; the usual scatter and left and right share | the same two tests |
| A push, not a square block: a fast rise, a peak, an easing fall; for the sit-down an easing rise and a fast drop | `06_live.test.mjs` ("a spike is a push, not a square block…") |
| The loop's walks, lean and hands-off seconds read as before, against main's own values | `06_live.test.mjs` ("the loop's walks, its lean…"), against `simulator/tests/fixtures/main-loop.json`, written from main's code before the change |
| No spike at the lean | the same test, 50 loops |
| Manual Start and Stop produce the spikes; the button answers at once; a second press in the middle of a spike | `01_control.test.mjs` ("Stop and Start…", "pressing again in the middle of a spike…"); the real command over HTTP in `03_server.test.mjs` ("the command…"); in a browser `browser/01-states.spec.ts` and `browser/02-live.spec.ts` |
| A sleeping device wakes by its real rule, and how much of a stand-up it records (best all, worst 4 seconds lost) | `06_live.test.mjs` ("asleep when he stands up…": 300 loops against a table worked by hand); `01_control.test.mjs` ("a sleeping walker and a stand-up…": 40 presses) |
| The run begins with the stand-up, in `sim:live` and `sim:gui` | `01_control.test.mjs` ("the command's run begins…"); the real commands in `06_live.test.mjs` ("sim:live on the local stack…") and `03_server.test.mjs` |
| Every upload of a full loop is accepted by the local `ingest` | `06_live.test.mjs` ("a whole loop through the local ingest…": 308 uploads) |
| What the summaries make of the spikes: one walking second a sit-down, none a stand-up; the spikes' peaks are not the peak weight; active time holds them | the same test, against `walks` and `minute_summaries` |
| The web app's Live page weight graph shows a spike | `browser/02-live.spec.ts`: the stored seconds on both sides of hands off, the graph's scale, and `qa/report/spikes-live-weight-graph.png`, `spikes-live-page.png`, `spikes-window-walking-again.png`; the window in `sim-gui-standing-up.png`, `sim-gui-standing-up-asleep.png`, `sim-gui-sitting-down.png` |
| Live: a last session that began yesterday keeps its note on one line, at 390 and 360, 1440 and 1280, just after the walker's midnight and at noon, at any real time of day | `web/tests/e2e/13-live.spec.ts` ("just after the walker's midnight…", "last session on Live is the session Activity lists…"); `web/tests/unit/live.test.ts` ("says in one line…") |

Existing tests whose expected values changed because of the spikes, each re-pointed with numbers
worked by hand in the test's own comments:

| Test | What changed |
| --- | --- |
| `06_live.test.mjs` "the loop is a walk…" | The hands-off phase now holds the sit-down (seconds 170 to 174) and the stand-up (340 to 344) |
| `06_live.test.mjs` "the device…" | It wakes in second 343 by load, not in 345 by wheel |
| `06_live.test.mjs` "sim:live on the local stack…", "sim:live by URL and token…" | The first 7 seconds are the stand-up, with no wheel counts; the second runs 12 s where it ran 6 |
| `01_control.test.mjs` "Stop and Start…" | Stop is a 7 s sit-down before hands off; Start wakes it in second 403 by load and he walks from 404: 596 walking samples, not 600 |
| `01_control.test.mjs` "the switch returns…" | From off the walker the loop begins with an 8 s stand-up |
| `01_control.test.mjs` "a time limit…" | He sits down when the time ends; after more time it wakes 3 seconds in, by load, and two held-back check-ins go first |
| `01_control.test.mjs` "the window's numbers…", "the window's session…" | Stand-ups come before the walking: the burst and the first-seconds runs start after them |
| `01_control.test.mjs` "upload failures…" | The view has two more fields, `doing` and `loadPollSeconds` |
| `03_server.test.mjs` "the command…" | The stand-up first, a sit-down after Stop, a stand-up after Start |
| `browser/01-states.spec.ts`, `browser/02-live.spec.ts` | The same in a browser: the stand-up from sleep, the sit-down after Stop, more time |
| `web/tests/e2e/13-live.spec.ts` "`npm run sim:live` feeds the Live page…" | The page is signed in before the device starts and the run is the stand-up's length (7 s, asked of `loopLeadSeconds`) plus 17 s. It first checks the stand-up was seen (over 127 lb and under 199, speed 0, no walk begun), then that every reading shown over the next walking seconds is 85 to 127 lb. Why: the run now begins with the stand-up, so the first reading is a push, not walking |
| `web/tests/e2e/13-live.spec.ts` "while live, the status card does not change…" | The wait for 4 walking seconds is allowed the stand-up's length on top of the usual 10 s, and the reading is checked to be a walking one (speed over 0.5 mph, under 127 lb) before the card is watched. Why: the wheels are still for the stand-up's 7 s, so walking begins later |
| `web/tests/e2e/13-live.spec.ts` "last session on Live…" | The walker's zone is chosen so that it is about noon there; the midnight case is its own test |
| `npm run test:gui:unit` | The control, rig, server and command tests (no database, no browser) |
| `npm run test:gui:browser` | The browser tests (needs the stack, the year loaded and the web app built) |
