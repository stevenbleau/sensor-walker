# Recovery: when something stops working

Start from what you see. Each row says what to check and what it costs.

**Not a medical device.** **None of the walker-side rows has been tried on hardware**: they are
written from the firmware's code and its laptop tests. `[assumed]` marks a guess. Bench-day faults
(wiring, flashing, serial messages) are in `docs/bench.md`, "Troubleshooting".

## What the walker keeps, and what it loses

| Event | Kept | Lost |
| --- | --- | --- |
| Wi-Fi away, minutes to hours | Every in-use second, in flash, sent when Wi-Fi is back | Nothing, until storage is full (400 blocks `[assumed]`, about 33 hours of use); then the oldest, reported as a `samples_dropped` fault |
| Power cut | Samples already sealed into a block in flash; calibration; the saved zero | Up to 5 minutes of unsaved samples (plan section 6), and events not yet sent |
| A new flash of the firmware | Calibration and zero `[assumed: unproven on a board]` | Nothing else expected |
| An upload whose reply was lost | Sent again with the same times; the server never counts it twice | Nothing |

## The web app

| You see | Check | Fix |
| --- | --- | --- |
| "That email and password do not match an account." | The email and password | Reset the password in the Supabase dashboard: Authentication, Users. There is no reset page in the app |
| "This account's email is not confirmed yet…" | The user was added without "Auto Confirm User" | Confirm the user in the dashboard, or delete it and add it again |
| "Sign-in did not work. Check the connection…" | Your connection. Then the Supabase project: a free project is paused after about a week without use `[assumed]` | Restore the project in the dashboard |
| Signed in, but "no walker" | The login is not linked to a walker | `docs/setup.md`, "Giving a second person a login" |
| "No update for N minutes" on Live | See "The walker is silent" below | |
| The walker "may be out of power or out of Wi-Fi range" (no check-in for over 2 hours) | The same | |
| The published page is blank or shows an old version | The repository's Actions tab: did "Publish the web app to GitHub Pages" pass? | Run it again by hand (Actions, the workflow, "Run workflow"). If it stopped at the settings step, run `npm run pages:vars` |
| The published page loads but sign-in never works | The two repository variables name another project, or the key was rotated | `npm run pages:vars` again, then run the workflow |
| Numbers look wrong after a change to the wheel sensors | `WHEEL_SENSORS` and `walkers.wheel_sensors` must agree | `docs/setup.md`, "Settings that must agree" |

## The walker is silent

In order, cheapest first:

1. **Power.** Is the power bank on and charged? Some banks switch off under a small load
   (milestone 5 tests this). Unplug and replug the board: it starts by itself; there is no switch.
2. **Wi-Fi.** The board needs 2.4 GHz, and the name and password in `secrets.h`. A changed router
   password means a new `secrets.h` and a new flash. A phone hotspot is a quick test.
3. **Wait an hour.** Asleep, it connects once an hour. In use, it uploads every second (or every
   5 minutes with `UPLOAD_INTERVAL_S 300`). Stored samples follow by themselves.
4. **Serial.** Plug it into the computer: `pio device monitor -d firmware`. The lines to look for
   are in `docs/bench.md`, "Troubleshooting": `upload failed (wifi…)`, `(time…)`, `(http, status 401)`,
   a negative status (certificate), or `STOPPED: …`.
5. **The project.** Is the Supabase project paused or over a limit? The dashboard says so.

## Readings look wrong

| You see | Likely cause | Fix |
| --- | --- | --- |
| Weight is off by a steady amount | It zeroed with something on it, or did not zero | Hands off, walker still, then the Zero button on the Walker page. It runs at the next connection (up to an hour when asleep) and shows the result. Every zero is in the event log with old and new values |
| Weight reads about zero while someone leans | A light steady hand was zeroed out (plan section 12), or a cell is not responding | The event log; then `bench` mode to see each cell |
| One leg always 0, or a fault event about a load cell | Wiring to that HX711, or the cell | `bench` mode, `docs/bench.md` troubleshooting |
| Distance is half or double | The wheel sensor settings do not agree | `docs/setup.md` |
| Distance is off by a few percent | `distance_per_count_mm` is still the default 50 | The 10 m walk, `docs/calibration.md` |
| Pounds changed after the height was adjusted | Load is shared differently between the legs | Record the height change; run the reference check again. Earlier pounds may not be comparable |
| The monthly reference check moved by over 1 lb | A shifted cell or plug | Inspect the leg before further use. Recalibrate on the bench if the cell was disturbed |

## Lost or leaked things

| Lost or leaked | What to do |
| --- | --- |
| The walker's token (lost) | It is shown once and stored only as a hash. Give the walker a new one in the SQL editor, put it in `secrets.h`, flash again. The walker's history stays: |
| | `update public.walkers set token_hash = encode(sha256('<new token>'::bytea), 'hex') where id = '<walker id>';` (`openssl rand -hex 32` makes a token) |
| The walker's token (leaked) | The same, at once: the old token stops working with that update |
| The Supabase secret key (leaked) | Dashboard, Project Settings, API keys: revoke it and make a new one. Put the new one in the git-ignored environment file in the repository root. It is used by `walker:add` only; the web app and the walker never have it |
| The publishable key (rotated) | It is public by design, so a leak is not an event. After rotating it: update the hosted environment file in `web/`, `npm run pages:vars`, run the workflow |
| A user's password | Dashboard, Authentication, Users |
| A secret committed by mistake | Rotate it first (above): a public repository's history is public at once. Then remove it from the file. Tell the director before rewriting any history |
| `firmware/include/secrets.h` | Copy `secrets.example.h` again and fill it in (`docs/bench.md` step 6) |

## Starting something over

| To redo | How | It removes |
| --- | --- | --- |
| The local database | `npm run db:reset`, then `npm run sim:year` | Local data only |
| Simulated data, local | `npm run sim:delete` | Every simulated walker and its rows; real walkers are untouched |
| A simulated walker on the hosted project | Delete its row in the dashboard (Table editor, `walkers`) | Everything it sent |
| A real walker's data | The same: delete its `walkers` row. **This cannot be undone** | All its samples, summaries, walks, goals and events |
| The load cell factors | `calibrate`, menu 5, then calibrate again | Both factors |
| The published site | Run the workflow again; it replaces the whole site | Nothing in Supabase: the site holds no data |
| Taking the site down | Repository Settings, Pages: unpublish | The address stops working; the data stays in Supabase |

There is no automatic backup of the hosted database on the free plan `[assumed]`. Per-second samples
are kept 90 days `[assumed]`; summaries are kept. The scheduled removal of old samples is not set up
on the hosted project yet (`docs/hosted.md`, "What is not set up here").
