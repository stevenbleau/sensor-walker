# Database and ingest (milestone 1)

Everything here is in `supabase/`: the migrations, the `ingest` Edge Function and the tests.
The spec is `sensor-walker-plan.md`, sections 5, 7 and 9. This is a tracking prototype, not a medical device.

## Tables

| Table | One row is | Notes |
| --- | --- | --- |
| `walkers` | A walker | `label`, `time_zone` (IANA name), `token_hash`, `distance_per_count_mm` (default 50), `height_setting`, `weight_display_factor` (default 1.0), `firmware_version`, `last_seen_at`, `is_simulated` (default false; milestone 2), `wheel_sensors` (1 or 2, default 2; milestone 4) |
| `walker_access` | A user who may see a walker | The owner adds rows by hand |
| `goals` | A target average in pounds for a date range | `direction` is `at_or_under` or `at_least` and is required. Past goals are kept. Result columns added in milestone 3 (below) |
| `baselines` | A date range the user picked | At most one per walker has `is_active = true` |
| `samples` | One second of raw readings | `t`, `l`, `r` (signed pounds), `lc`, `rc` (wheel counts). Primary key `(walker_id, t)` |
| `minute_summaries` | One UTC minute | `active_seconds`, `walking_seconds`, `weight_sum_left_lb`, `weight_sum_right_lb`, `peak_weight_lb`, `distance_mm` |
| `walks` | One walk | `started_at` and `ended_at` are its first and last walking second; `walking_seconds`, `weight_sum_lb`, `peak_weight_lb`, `distance_mm` |
| `events` | Zeroing, sleep, wake, check-in, faults, calibration, height changes | Unique on `(walker_id, t, type)` |
| `commands` | A request from the app, such as `zero` | `status`: `pending`, `sent`, `done`, `failed`; `result` |
| `walker_live` | The newest reading a walker sent (one row a walker; 2026-12-29) | `t`, `l`, `r`, `lc`, `rc`, `in_use`, `moving`, `sleeping`, `asleep_since`, `received_at`. Not a sample: see "The `now` reading" below |
| `app_config` | The single config row | Not in the plan's table list. Holds the [assumed] values (below) |

View `daily_summaries`: the minute rows grouped into the walker's local days, with `avg_weight_lb`,
`avg_speed_mm_per_s` and `enough_data` computed from the sums.

No table holds a person's name or health details. People appear only as auth user IDs.
`weight_display_factor` is stored but not applied here; all stored pounds are as measured.

## Definitions as built (plan section 5)

| Term | Rule in the database |
| --- | --- |
| Moving | A wheel counted in this second or the one before it (a 2 second window) |
| Walking second | A sample that is moving |
| In use | Either leg over 4 lb, or a wheel counted within the last 10 seconds |
| Weight | Left + right. In sums and peaks each leg below zero counts as zero. The raw signed value stays in `samples` |
| Average weight | `(weight_sum_left_lb + weight_sum_right_lb) / walking_seconds`, summed over the period first |
| Distance | `(left counts + right counts) / wheel_sensors x distance_per_count_mm`. `wheel_sensors` is the walker's number of front wheels with a sensor: 1 or 2. With 1, the unused side always sends 0 |
| Average speed | `distance_mm / walking_seconds` |
| Walk | Walking seconds joined while fewer than 60 seconds without walking separate them; kept if it has at least 10 walking seconds |
| Peak weight | The heaviest walking second. Standing and leaning are not counted |
| Enough data | At least 10 minutes of walking in the period |

**Never average averages.** Minutes, walks and days store sums and walking seconds. Divide only at the end.

Days are grouped by `walkers.time_zone`, so a day in a daylight saving change is 23 or 25 hours long.

## The [assumed] values

All in the one row of `public.app_config`:

| Column | Default | Plan |
| --- | --- | --- |
| `moving_window_seconds` | 2 | Moving [assumed] |
| `walk_gap_seconds` | 60 | Walk [assumed] |
| `min_walk_seconds` | 10 | Walk [assumed] |
| `enough_data_minutes` | 10 | Enough data [assumed] |
| `sample_retention_days` | 90 | Retention [assumed] |
| `one_goal_per_day` | true | Goals [assumed] |
| `in_use_min_lb`, `in_use_window_seconds` | 4, 10 | In use (not marked assumed, kept here too) |

To change one: `update public.app_config set walk_gap_seconds = 45;` then rebuild the summaries that
should use it: `select public.rebuild_summaries('<walker id>', '<from>', '<to>');`. Rebuild only ranges
whose per-second samples still exist. A rebuild over purged days would replace their summaries with nothing.
The same applies after changing a walker's `distance_per_count_mm` or `wheel_sensors`.

`wheel_sensors` (milestone 4, migration `20261228000008_wheel_sensors.sql`) is per walker, not in
`app_config`. It must match `WHEEL_SENSORS` in `firmware/include/config.h`. The simulated walker and
every walker made before milestone 4 keep the default of 2, so their distances are unchanged. Signed-in
users can read the column; the web app's Latest view divides by it too.

## Ingest contract

```
POST <project URL>/functions/v1/ingest
x-walker-token: <the walker's secret token>
content-type: application/json
```

Request, as in plan section 7:

```json
{
  "firmware": "0.1.0",
  "sent_at": "2026-12-28T23:15:00Z",
  "samples": [{"t": "2026-12-28T23:10:01Z", "l": 9.4, "r": 8.7, "lc": 9, "rc": 9}],
  "events": [{"t": "2026-12-28T23:09:58Z", "type": "wake", "data": {"source": "wheel"}}],
  "command_results": [{"id": "<command id>", "status": "done", "result": {}}],
  "now": {"t": "2026-12-28T23:15:00Z", "l": 9.4, "r": 8.7, "lc": 9, "rc": 9, "in_use": true, "moving": true, "sleeping": false}
}
```

- `now` is optional (below). An upload with `now` and no samples is valid.
- Times are UTC and end in `Z`. Sample times are cut to the whole second.
- `l` and `r` are pounds and may be negative. `lc` and `rc` are whole counts, 0 or more.
- Event `type` is lower_snake_case. `data` is an object and optional.
- `command_results[].status` is `done` or `failed`. `result` is an object and optional. (The plan leaves this shape open; this is the shape built.)
- Limits per upload: 5000 samples, 500 events, 50 command results, 1 MB.
- A sample or event stamped more than an hour ahead of the server is refused.

Responses:

| Status | Meaning | What the walker does |
| --- | --- | --- |
| 200 `{"accepted": n, "commands": [{"id": "…", "type": "zero"}]}` | All `n` samples sent are safely handled | Delete those samples. Run the commands |
| 400 `{"error": "…"}` | The body is malformed. Nothing was stored | Fix the firmware; resending will not help |
| 401 | Missing or wrong token. Nothing was stored | Keep the samples |
| 500 | Storing failed. Nothing was stored | Keep the samples and retry later |

Rules:

- **Safe to repeat.** A sample already stored for that walker and second is skipped, so a resend changes
  no total. `accepted` still counts it, so the walker can delete it. Events repeat safely on walker + time + type.
- One upload is one database transaction: samples, events, command results and the rebuilt summaries
  are all stored, or none are.
- After new samples arrive, the minutes and walks they can touch are deleted and recomputed from the raw
  samples. This is the same for live and late batches, so a late batch can extend, join or split walks.
- A command is returned at every upload until the walker reports a result for it. The firmware must
  treat a command ID it has already run as done and report the result again.
- A sample older than the retention period less one day is acknowledged but not stored.

### Tokens

Each walker has its own random token. The database stores only its SHA-256 hash (`walkers.token_hash`),
and logged-in users cannot read that column.

To add a real walker, use the script (milestone 4). It makes the token, stores only the hash, links
the walker to an existing user by email, and prints the token once for `firmware/include/secrets.h`:

```
npm run walker:add -- --label "Bench walker" --time-zone America/Chicago --wheel-sensors 1 --email <user's email>
```

It works against the project named in the repository root's git-ignored `.env.local` (`docs/hosted.md`),
or the local stack when that file does not exist. It never prints a secret key and writes no file.

By hand, the same thing is: make a token, keep it for `firmware/include/secrets.h`, and insert the hash:

```sql
insert into public.walkers (label, time_zone, token_hash)
values ('Walker 1', 'America/Chicago', encode(sha256('<token>'::bytea), 'hex'));
insert into public.walker_access (user_id, walker_id) values ('<auth user id>', '<walker id>');
```

`openssl rand -hex 32` makes a suitable token.

### The `now` reading (live uploads, 2026-12-29)

Firmware 0.5.0 sends `now` in every upload: what the walker reads at that moment, in use or not.

- `t`: the second it was read. `l`, `r`: pounds, as in a sample. `lc`, `rc`: wheel counts in that second.
- `in_use`, `moving`: the walker's own view of plan section 5. `sleeping`: true in the last upload
  before sleep and in the hourly check-in while asleep, false otherwise. All three are required.
- It is checked like the rest: a missing or mistyped field, or a time more than an hour ahead,
  refuses the whole upload with 400 and a message that starts with `now`.
- **It is not a sample.** It goes to `walker_live`, one row a walker, and replaces the row only when
  its `t` is the same or newer: a late or repeated upload never puts an older reading back. It never
  touches `samples`, the summaries or `walks`. A second in use is still stored through `samples`.
- `asleep_since` is the `t` of the first reading that said `sleeping`; later sleeping readings keep
  it; a reading that is awake clears it. `received_at` is the database's clock when the row was written.
- Uploads without `now` (older firmware, the simulated year) work as before and leave the row alone.

`public.live_feed(p_walker, p_after, p_seconds)` is the web app's Live page in one read: the
database's clock, the `walker_live` row, the samples of the last `p_seconds` (default 120, at most
600; only those after `p_after` when given), the latest walk and today's minute sums in the walker's
time zone. It runs with the caller's rights, so Row Level Security decides what comes back; for a
walker the caller cannot see it returns nothing.

`session` in that answer is the walker's current or most recent session under the one rule of the
app, the rule of `public.walks` (`20261229000011_live_session_rule.sql`; Steven, 2026-12-29: "Yes,
same rule"). Before that migration it was one stretch of the walker being awake
(`20261229000010_live_session.sql`); events no longer start or end it.

| Key | Meaning |
| --- | --- |
| `started_at` | Its first walking second |
| `ended_at` | Null while a walking second now would still join it: the database's clock is at most `walk_gap_seconds` after its last walking second. After that, its last walking second |
| `distance_mm` | The stored walk's distance |
| `walking_seconds` | Its length: the stored walk's walking seconds |
| `counted` | True for a stored walk. False for the first seconds of a walk (below) |

- **It is the stored walk, read as it is.** `ingest` rebuilds the walks around every upload that
  brings a sample, in the same transaction, so with one upload a second the latest row of `walks`
  is at most a second behind the walker. Nothing about the rule is repeated in `live_feed`, and the
  gap and the minimum are read from `app_config` on every call.
- **The first seconds of a walk** are not a stored walk yet (under `min_walk_seconds`). They are
  returned too, with `counted: false` and no end: the walking seconds since the last break of over
  `walk_gap_seconds`, grouped as `rebuild_summaries` groups them, with the same distance formula
  over the same samples. At `min_walk_seconds` it is the stored walk with the same start and
  distance. If the gap passes first, it was not a session and `session` is the last stored walk
  again. This is the one place `live_feed` reads raw samples for the session: at most the last
  `(min_walk_seconds + 2) x walk_gap_seconds` seconds of them.
- **A late batch** changes the stored walks (it can join two), and `session` follows at the next read.
- No stored walk and no walking in progress: null. Nothing is stored for the session itself.
- `walk` is unchanged (the latest stored walk). `ingest`, the upload contract, the function's
  signature and its grants did not change; it still runs with the caller's rights.

## Security

- Row Level Security is on for every table. Table privileges are granted explicitly, never by default.
- Anonymous: no privileges at all.
- Logged in: read rows for walkers listed for them in `walker_access`; insert `commands`, `goals` and
  `baselines` for those walkers; update and delete their `baselines` (the plan's web app needs this);
  read `app_config`. Nothing else. `walkers.token_hash` is not readable, so the web app must name the
  walker columns it wants rather than `select=*`.
- `walker_live`: readable for walkers listed for the user; nobody can write it through the API. Only
  `ingest` writes it. `live_feed` can be run by logged-in users and returns only what they may read.
- `ingest_batch`, `rebuild_summaries` and `purge_old_samples` can be run only with the service role.
- The service role key is used only inside the Edge Function, from the environment Supabase provides.
  It is not in this repository. Public sign-up is off in `supabase/config.jsonc`.

## Retention

`select public.purge_old_samples();` deletes per-second samples older than `sample_retention_days` for
all walkers and returns how many. `select public.purge_old_samples('<walker id>');` does the same for one
walker (added in milestone 2 for the simulator). Summaries and walks are kept. It is **not scheduled**: nothing deletes
data until someone runs it or a schedule is added in a later milestone.

## Simulated data (milestone 2)

`walkers.is_simulated` marks walkers made by `simulator/`. Logged-in users can read it for their own
walkers. No API role can set it, and `ingest` never reads or writes it. `select public.delete_simulated_walkers();`
(service role only) deletes every flagged walker and, by cascade, all of its rows. See `docs/simulator.md`.

## Goal results (milestone 3)

Migration `20261228000007_goal_results.sql` adds four columns to `goals`: `final_avg_lb`,
`final_walking_seconds`, `result` (`met`, `not_met` or `not_enough_walking`) and `recorded_at`.

Logged-in users still cannot update `goals`. The only way to fill these columns is the function
`record_goal_result(goal id)`, which the web app calls the first time a goal is seen after its last day:

- It works the numbers out itself from `minute_summaries` over the goal's dates in the walker's time
  zone (weight sum divided by walking seconds). The caller cannot pass in an average or a result.
- It refuses before the goal's last day has ended in the walker's time zone.
- It records once. Calling it again returns the stored row unchanged, so data that uploads later
  does not change a recorded result.
- It refuses a goal on a walker the caller has no row for in `walker_access`, with the same answer
  as for a goal that does not exist.
- `not_enough_walking` when the walking time is under `app_config.enough_data_minutes`.

Tests: `web/tests/db/goal_result.test.mjs` (including a second user who cannot use it on someone
else's walker).
