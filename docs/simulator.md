# Simulator (milestone 2)

Everything here is in `simulator/`. It makes **simulated data** for the local stack so the web app can be
built and checked before the hardware exists. It is not a measurement of anything and describes no real
person. Every walker it makes is flagged `is_simulated`, and one command removes all of it.

Local only. The simulator refuses to run against anything but the local stack (`simulator/lib/stack.mjs`).

## Commands

| Command | What it does | Time |
| --- | --- | --- |
| `npm run sim:year` | One year of history for one walker, plus the local login | about 20 s |
| `npm run sim:device` | Plays the fake device scenario on its own new walker | about 2 s |
| `npm run sim:delete` | Deletes every simulated walker with all its rows and the simulated login. Keeps the login's saved password; add `-- --forget-login` to remove that too | 1 s |

The stack must be running (`npm run db:start`). `npm run sim:year -- --seed 123` uses another seed.
Running `sim:year` again replaces the previous simulated year.

### The local login stays the same

The login is `simulated-user@example.test` with a password that is generated once and written to
`simulator/.local/login.json`. While that file holds an email and a password, `sim:year` recreates
the local user with those same values, after a database reset too, so one sign-in works in every
session (Steven, 2026-12-28). `npm run sim:delete` and `npm run check:m2` keep it too (milestone 4):
the delete removes the login from the database and leaves only the email and password in the file,
and the tests put back the file they found. A new password is generated only when the file is
missing or holds no password: after `npm run sim:delete -- --forget-login`, or after deleting the
file by hand. The password is never hard-coded, never printed, never committed, and the user exists
on the local stack only. Read it from the file.
Tests: `simulator/tests/05_stable_login.test.mjs`, `simulator/tests/04_label_delete.test.mjs`.

Files written to `simulator/.local/` (git-ignored; `sim:delete` removes the manifest and the ledger
and keeps only the email and password in `login.json`):

| File | Contents |
| --- | --- |
| `login.json` | The local login for the web app: API URL, public anon key, email, **generated password** (kept across loads and resets while this file exists), walker ID |
| `manifest.json` | What the generator made, day by day (below) |
| `device-ledger.json` | What the fake device recorded and every upload it tried |

## The known trend

Written in `simulator/config.mjs` (`history.trend`) and copied into the manifest:

> Average weight while walking (left + right back leg) is aimed at a straight line from **124.0 lb on the
> first day to 106.0 lb on the last**: `target_lb(day) = 124 - 18 x day / 364`, about -0.0495 lb a day.

On top of the line: each day has its own level (noise with a standard deviation of 2 lb), each session
differs from the day by about 1.5 lb, and seconds scatter by about 5 lb. So single days sit a few pounds
off the line and longer periods sit on it. The numbers follow the plan's own examples ("Average 118 lb
this week"). They mean nothing clinically.

## What the year contains

- 365 local days for one walker in `America/Chicago`, ending today. Today holds only sessions that
  would already have finished.
- Normal days: 3 to 6 sessions between 07:00 and 21:00, from under a minute to over 20 minutes, at
  least 12 minutes of walking in total.
- **Quiet days** (about 8%): 1 to 7 minutes of walking, so "enough data" is false.
- **Missing days** (about 3% scattered, plus one 14-day gap): nothing at all. The gap always contains
  a whole Monday-to-Sunday week.
- Standing reads higher than walking; now and then the back legs are lifted (readings near zero or
  slightly negative); short stops inside a walk, and some stops long enough to split it in two.
- Events: wake and sleep around each session, one logged zero a day, hourly check-ins while asleep.
- The spring and autumn daylight saving days (23 and 25 hours) both have data.

**Size chosen:** about 25 minutes of walking a day, which is roughly 550,000 per-second samples for the
year, 135 hours of walking and 1,650 walks. The plan's 3 hours a day would be about 4 million rows.
The smaller year loads in about 20 seconds and leaves about 140,000 raw rows (a few megabytes) after
the purge, and the web app sees the same shapes either way.

**Same seed, same data.** Each day is generated from `seed` and its position in the year, so the same
seed gives the same samples. The calendar dates move with the day you run it, because the year must
end today for the retention window to be real.

## How a year gets in

`ingest` does not store samples older than the retention period (90 days), so a year cannot simply be
uploaded. The simulator never computes or inserts a summary. It does this, oldest day first
(`simulator/lib/load-history.mjs`):

1. **Days older than the retention window:** the day's per-second samples are inserted into `samples`
   (and its events into `events`) directly, then `rebuild_summaries` runs for that day. That is the
   function `ingest` runs after every upload, so minutes, walks and days are built by the same code.
2. **`purge_old_samples(<walker>)`** then deletes that walker's samples older than the retention period.
   This is the retention function itself, limited to the one walker so that a real walker in the same
   database is never purged by the simulator.
3. **Days inside the retention window (the most recent 88):** sent to the `ingest` function over HTTP
   with the walker's token, in 5-minute batches with their events, exactly as a device sends them.

The result is what a walker used for a year leaves behind: minute summaries, walks and daily summaries
for the whole year, per-second samples only for the recent window, `last_seen_at` set by the last upload.

## The manifest

`manifest.json` is the generator's own account, computed in JavaScript from the samples it made
(`simulator/lib/definitions.mjs`), never read back from the database:

- `trend`: the formula and its numbers; `seed`; `start_date`, `end_date`; `definitions` used.
- `quiet_days`, `missing_days`: lists of dates.
- `days[]`: for every day its `kind`, `target_lb`, `samples`, `walking_seconds`, `active_seconds`,
  `weight_sum_left_lb`, `weight_sum_right_lb`, `peak_weight_lb`, `distance_mm`, `enough_data`,
  `loaded_via` (`direct`, `ingest` or `nothing`) and its `walks`.
- `retention`: how many samples were generated, purged and sent through ingest.

`simulator/tests/02_history.test.mjs` compares the database with it day by day.

## The fake device

`simulator/lib/device.mjs` follows plan section 6: one sample a second recorded only while in use, an
upload every 5 minutes during use, samples deleted only when the server confirms them, sleep after
2 minutes idle, wake on a wheel or on load, an hourly check-in with no samples, commands taken from the
reply and their results reported in the same connection, automatic and commanded zeroing. Simulated
time is a loop over seconds; the timestamps it sends are real past UTC times.

The scenario (`simulator/scenarios/offline-resend.mjs`) covers 18 hours across a local midnight:

| Local time | What happens |
| --- | --- |
| Day 1 20:10 | Walk A, online |
| 21:00 | Network goes offline. Uploads fail and samples queue up |
| 22:15, 23:55 | Walks B and C, offline. C runs past midnight |
| Day 2 08:00 | Walk D, offline |
| 09:00 | Network back. The next hourly check-in sends the backlog in two uploads, about 11 hours late |
| 10:00 | Walk E. The reply to its first batch is lost, so the device sends that batch again |
| 10:07 | The app asks for a zero while the walker is in use: reported as failed |
| 11:30 | The app asks for a zero while idle: done at the next check-in |

The device keeps a **ledger** of every sample it recorded, every event, and every upload it tried.
`simulator/tests/01_fake_device.test.mjs` checks the database against the ledger.

Not modelled (milestone 4, firmware logic): time before the first clock sync, a full flash dropping
the oldest samples, load cell and wheel fault flags.

## Labeling and deleting

- `walkers.is_simulated` (migration `20261228000006_simulated.sql`): false by default. Logged-in
  users can read it; nobody can set it through the API, and `ingest` never touches it. The simulator
  sets it when it creates a walker with the database owner's connection.
- Simulated walkers' labels start with "Simulated", and their uploads carry firmware `0.1.0-sim`.
- The simulated login is marked `simulated` in its auth `app_metadata`.
- `npm run sim:delete` calls `public.delete_simulated_walkers()` (every table that holds walker data
  cascades from `walkers`), deletes the simulated login through the auth admin API, and removes the
  manifest and the ledger in `simulator/.local/`. It keeps the login's email and password in
  `login.json` (above). Unflagged walkers and other users are not touched.

## Layout

```
simulator/
  config.mjs                 every assumed value: definitions, device timings, the year and its trend
  generate-year.mjs          npm run sim:year
  run-device.mjs             npm run sim:device
  delete-simulated.mjs       npm run sim:delete
  scenarios/offline-resend.mjs
  lib/                       pure logic: definitions, time, random, motion, history, device
                             I/O: stack, login, load-history, run-scenario
  tests/                     npm run test:m2
```
