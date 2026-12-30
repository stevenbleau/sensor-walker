# Setup: from nothing to a walker that reports

The order of everything, with the guide that holds each step. Nothing here is new: it is the map.

**Not a medical device.** A tracking prototype. **No step that touches hardware has been run by
anyone yet**: those guides are written from the code and marked where they guess (`[assumed]`).
Only Steven runs hardware tests and records the results (`docs/bench.md`, results sheet).

| # | Step | Guide | Proven? |
| --- | --- | --- | --- |
| 1 | Install Node 20 or newer and Docker Desktop, then `npm install` | `docs/checks.md` | Run on Steven's Mac |
| 2 | Run the checks on the laptop: `npm run check:m1` … `check:m3` | `docs/checks.md` | Automated |
| 3 | See the web app with simulated data: `npm run web:dev` | `docs/web.md`, `docs/simulator.md` | Automated |
| 4 | Create the hosted Supabase project, push the migrations, deploy `ingest`, add the first user | `docs/hosted.md` steps 1 to 6 | Done on 2026-12-29 |
| 5 | Publish the web app on GitHub Pages | `README.md`, "How the site is published" | Workflow tested on the laptop; not yet run on GitHub when this was written |
| 6 | Install PlatformIO, plug in the bare ESP32, flash `bench` | `docs/bench.md` steps 1 to 3 | Unproven on hardware |
| 7 | Power bank test, ESP32 only (milestone 5) | `docs/bench.md` step 5 | Unproven on hardware |
| 8 | Wire the load cells and the wheel sensor | `docs/wiring.md` | Unproven on hardware |
| 9 | Calibrate each load cell on the bench | `docs/calibration.md` | Unproven on hardware |
| 10 | Add the walker to the hosted project (prints its token once) | `docs/hosted.md` step 7 | Script tested against the local stack |
| 11 | Make `firmware/include/secrets.h`, flash `production` | `docs/bench.md` steps 6 and 7 | Unproven on hardware |
| 12 | Watch the Live page while pressing and turning (milestone 6) | `docs/bench.md` step 8 | Unproven on hardware |
| 13 | Mount on the walker: load test the legs first, then the reference check and the 10 m walk (milestone 7) | `docs/calibration.md` | Unproven on hardware |
| 14 | Give someone a login, if anyone but Steven will look | `docs/hosted.md` step 6, then link the user (below) | Not automated |

## Settings that must agree

| Setting | In the firmware | In the database |
| --- | --- | --- |
| Number of wheel sensors | `WHEEL_SENSORS` in `firmware/include/config.h` | `walkers.wheel_sensors` (set by `walker:add --wheel-sensors`) |
| Distance per count | Not used by the firmware in `production` | `walkers.distance_per_count_mm` (50 until the 10 m walk) |
| The walker's token | `WALKER_TOKEN` in `secrets.h` | Only its hash, `walkers.token_hash` |
| The project's address | `SUPABASE_URL` in `secrets.h` | The same project the web app's two settings name |
| Time zone | None: the board sends UTC | `walkers.time_zone` |

## Giving a second person a login

1. Supabase dashboard: Authentication, Users, Add user, with "Auto Confirm User" ticked.
2. Let that user see the walker, in the SQL editor:

```sql
insert into public.walker_access (user_id, walker_id)
values ('<the user id from the Users page>', '<the walker id>');
```

Use a label for the walker, never a person's name, and store no health details (plan section 7).

## Where secrets live

| Secret | Where | Committed? |
| --- | --- | --- |
| Wi-Fi name and password, walker token | `firmware/include/secrets.h` | Never (git-ignored; `secrets.example.h` is the template) |
| Supabase secret key | The git-ignored environment file in the repository root, for `walker:add` only | Never |
| Supabase publishable key and address | The git-ignored hosted environment file in `web/`, and the repository's Actions variables | Public by design; still not in a tracked file |

`npm run firmware:secrets` and `npm run web:secrets` check the tracked files and the built web app.
