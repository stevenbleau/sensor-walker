# Simulator (milestone 2)

Everything here is in `simulator/`. It makes **simulated data** for the local stack so the web app can be
built and checked before the hardware exists. It is not a measurement of anything and describes no real
person. Every walker it makes is flagged `is_simulated`, and one command removes all of it.

Local only, with one exception. The simulator refuses to run against anything but the local stack
(`simulator/lib/stack.mjs`). The exception is `sim:live` (or `sim:gui`, the same device with a window)
given an address and a walker token: then it is only a device, and can upload to any project's
`ingest` as that walker (below).

## Commands

| Command | What it does | Time |
| --- | --- | --- |
| `npm run sim:year` | One year of history for one walker, plus the local login | about 20 s |
| `npm run sim:device` | Plays the fake device scenario on its own new walker | about 2 s |
| `npm run sim:live` | A live fake device: one upload a second, in real time, to the saved login's walker, until Ctrl+C | until stopped |
| `npm run sim:gui` | The same live fake device with a small window: a man walking with a walker, and a button to stop and start him (below) | until the window is closed |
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

## The live fake device (`npm run sim:live`; 2026-12-29)

So the Live page can be watched before the hardware exists. With the stack running and the year
loaded (`npm run sim:year`), start `npm run web:dev`, sign in, and in another terminal:

```
npm run sim:live                    # until Ctrl+C
npm run sim:live -- --minutes 10    # or for 10 minutes
```

It uploads to the local `ingest` once a second, in real time, as the simulated walker the saved login
already sees, and behaves as firmware 0.5.0 does (`0.5.0-sim`): `now` in every upload, samples only
while in use, one upload in flight, nothing dropped until the server confirms it, a last upload that
says `sleeping`, then silence until it wakes. The loop, about 6 minutes, then again:

| For | It does | The Live page shows |
| --- | --- | --- |
| 90 s | Walks: about 106 lb, a little more on the left, both wheels turning | Live, speed, a walk growing |
| 20 s | Stops and leans: about 122 lb, wheels still | Live, speed 0.0 |
| 60 s | Walks again | Live |
| 130 s | Hands off: under 1 lb. In use for 10 more seconds, then awake and idle | Awake, not in use |
| 45 s | Asleep after 2 idle minutes; one last upload said so | Asleep since ... |
| | Weight comes back: it wakes and the loop starts again | Live |

The numbers are in `simulator/config.mjs` (`live`). The readings are a fixed function of the time, so
a rerun over the same seconds sends the same values and the server counts nothing twice.

It adds real rows to today for that walker, so today's totals on the other pages grow while it
runs. Everything it sends belongs to a walker flagged simulated and `npm run sim:delete` removes it;
`npm run sim:year` replaces the year and starts clean. On the local stack it sets a fresh token on
that walker each time it starts (the database owner may; only the hash is stored), and refuses a
walker that is not flagged simulated. `-- --walker <id>` picks another simulated walker.

**Against another project.** A device needs only an `ingest` address and its own walker token:

```
npm run sim:live -- --url https://<ref>.supabase.co --token-file <a file holding only the token>
WALKER_TOKEN=<token> npm run sim:live -- --url https://<ref>.supabase.co
```

There is no `--token` option: a token typed as an argument is saved in the shell's history. It never
takes a secret key, and refuses anything that looks like a Supabase key. Addresses must be `https://`
unless they are this machine. Add `--wheel-sensors 1` if the walker was added with one. Make the
walker with `npm run walker:add -- --simulated ...` so the web app labels it "Simulated data"
(`docs/hosted.md`, which also says what leaving it running costs). This path is tested against the
local stack by address and token; it has never been run against a hosted project.

## The window (`npm run sim:gui`; Steven, 2026-12-29)

"An easy way to start the simulation ... a simple and lightweight gui ... that shows this man walking
with a walker. It should run as is but also give me the ability to start and stop him from walking."

```
npm run sim:gui                      # the local stack, the saved login's simulated walker
npm run sim:gui -- --url https://<project-ref>.supabase.co --token-file <path> --site <the web app's address>
```

It is `sim:live` with a window. The device and its upload loop are the same code
(`lib/live-device.mjs`, `lib/live-runner.mjs`), the target options are the same, and so are the rules
about tokens and keys. It starts in about a second and opens a small window (860 by 680). With
Google Chrome installed that is a Chrome window without tabs or an address bar; without it, a tab in
the default browser. `-- --no-open` prints the window's address instead.

**To stop it:** close the window, or press Ctrl+C in the terminal. Either way the device sends what
it still holds, once, and the command ends; on Ctrl+C the window closes itself. Nothing is left
running (if Chrome was not running before, Chrome itself stays open with no window, as any Mac
application does). A closed window is noticed when its connection ends, and the command stops 10
seconds later, so a reload is not taken for a close.

### What the button does

Left alone it runs the automatic loop exactly as `sim:live` does (walk, lean, walk, hands off, sleep,
wake), and the man follows it.

| Control | What happens |
| --- | --- |
| **Stop walking** (shown while he walks) | Takes over from the loop. He stops and takes his hands off the walker. From then on the walker does what the firmware does: in use for 10 more seconds (the wheel moved recently), then awake and not in use, asleep after 2 idle minutes with one last upload that says so, then no uploads |
| **Start walking** (shown otherwise) | Takes over from the loop. He walks until stopped. If the walker was asleep its first wheel count wakes it, with the `wake` event the firmware sends |
| Space bar | The same button |
| **Automatic loop** switch | On at the start. The button turns it off. Turning it on again starts the loop from its beginning (a walk) |

Manual walking is the loop's walking phase, the same function (`liveReading(..., "walk")`): about
106 lb, a little more on the left, about 13 counts a second on each wheel, the same scatter. Nothing
new is made up, and the upload contract, `ingest` and the web app are unchanged.

### What the window shows

- The man and the walker, moved by the device's own readings: walking while the wheels count (his
  stride rate follows the speed), standing with his hands on the grips while there is weight on the
  back legs, standing with his hands at his sides when there is none, and the walker dimmed with
  "Walker asleep" while it sleeps.
- The state in the device's words (Walking; In use, not moving; Awake, not in use; Walker asleep),
  speed, weight left and right, and the distance this session in feet. These are the numbers it
  uploads: left and right are the newest reading; speed is the last 5 seconds' distance over their
  walking seconds, as on the Live page; the session is the Live page's session, one walk: walking
  with pauses under 60 seconds, "Last session" once 60 seconds have passed, and the first seconds
  of a walk counted from zero. The 60 and the 10 are the simulator's own copies (`definitions` in
  `simulator/config.mjs`) of the database's values, which a device cannot read.
  On the local stack the distance per wheel count is read from the walker's row. For another
  project the window cannot know it and says that it assumes 50 mm.
- Where it uploads to, uploads sent and failed, and the last failure in plain words.
- "SIMULATED DATA" and "A tracking prototype. Not a medical device.", always.
- "Open the Live page": http://localhost:5173/#/live on the local stack (`npm run web:dev`). For a
  hosted project the link is shown only when `--site` gives the web app's address.
- With `prefers-reduced-motion` nothing moves: one still pose for each state.

### The time limit for a hosted project, and why

Each upload to a hosted project is one Edge Function call on that project's plan (`docs/hosted.md`,
"What it costs to leave it running"). So with `--url` and an address that is not this machine, he
stops by himself after `--minutes`, **15 when not given**. That default is the safe one for anyone
who runs the command without thinking about it.

| Option | On a hosted project | The window shows |
| --- | --- | --- |
| neither | 15 minutes | "Time left 14:59" and a "15 more minutes" button |
| `--minutes <n>` | `n` minutes, any length | The time left: a clock under an hour, hours and minutes from an hour up ("Time left 9 h 59 min"). The button adds 15 minutes |
| `--no-limit` | No limit: it runs until the window is closed or Ctrl+C | "No time limit", and no button |

```
npm run sim:gui -- --url https://<project-ref>.supabase.co --token-file <path> --no-limit
npm run sim:gui -- --url https://<project-ref>.supabase.co --token-file <path> --minutes 600
```

`--no-limit` together with `--minutes` is refused. With `--no-limit` the terminal still prints the
cost line, and adds the number for a day. The walker still sleeps and wakes by its own rules, so
the loop goes on exactly as on the local stack.

When a limit ends he stops and takes his hands off; the walker goes to sleep by its own rule about
2 minutes later, says so in one last upload, and after that nothing is sent, not even the hourly
check-in, however long the window stays open. "15 more minutes" starts the loop again. The local
stack has no limit unless `--minutes` is given, and shows no row for it; `--no-limit` there changes
nothing.

If the project refuses the token (401) or has no `ingest` (404), nothing more is sent, the window
says why, and the command ends with a failure when the window is closed.

### The window's server

A tiny web server from Node's own `http` (`lib/gui-server.mjs`): no new dependency, no build step.

- It listens on 127.0.0.1 only, on a free port.
- It refuses any request whose `Host` is not its own address or whose `Origin` is another site's.
- Every path starts with a random key made for that run. The opened address carries it; the page's
  own requests are relative, so they carry it too. Without it there is nothing: no page, no state,
  no button. The key is printed only with `--no-open`.
- It serves a fixed list of files, the state as a stream (once a second) and one control
  (`start`, `stop`, `auto`, `extend`). The walker token never reaches it, so it cannot serve it; the
  token is in no response and no line of the terminal's output.

### The drawing

`simulator/gui/man.svg` is the owner's drawing of a man standing, cleaned: the hidden reference
layer (a linked picture) and the hidden arm variants holding a pole, a crutch and a cane are
removed, the left leg is shown, and the style classes became attributes. No shape was changed. The
drawing is a rig (head, torso, upper and lower arms, thighs, calves, feet), and
`simulator/gui/rig.js` moves those parts: each gets one turn about its own joint, worked out from
where the feet and hands have to be, so a foot on the floor does not slide and a hand stays on its
grip. `simulator/gui/walker.svg` is new: a two-wheel folding walker in the drawing's greys and
stroke weight (those of its own cane and poles), drawn twice, the far side behind him.

Where the picture is imperfect:

- The drawing has one lower arm and hand, so the far arm is a copy of the near one. Its hand shows
  only as a second fist just ahead of the near one.
- The fist is drawn closed around an upright pole, not a level grip. It sits on the grip and hides
  most of it.
- He stands inside the walker, so its near back leg crosses his body and his feet pass its tips.
- There is no walking artwork: the legs are the standing pose turned at hip, knee and ankle, so the
  trousers do not fold, and a thin line shows at the knee when it bends far.
- His stride is about 0.7 m a cycle, so at the simulated 1.45 mph a cycle takes about 1.1 s. That is
  the pace the numbers give; the stride length is a guess `[assumed]` (`GAIT` in `rig.js`).

Tests: `npm run check:gui` (`docs/checks.md`).

## Labeling and deleting

- `walkers.is_simulated` (migration `20261228000006_simulated.sql`): false by default. Logged-in
  users can read it; nobody can set it through the API, and `ingest` never touches it. The simulator
  sets it when it creates a walker with the database owner's connection.
- Simulated walkers' labels start with "Simulated", and their uploads carry firmware `0.1.0-sim`
  (`0.5.0-sim` from `sim:live`).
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
  run-live.mjs               npm run sim:live
  run-gui.mjs                npm run sim:gui
  gui/                       the window: one page (index.html, gui.css, gui.js), the drawing and
                             the walker (man.svg, walker.svg), the rig (rig.js, scene.js), its tests
  delete-simulated.mjs       npm run sim:delete
  scenarios/offline-resend.mjs
  lib/                       pure logic: definitions, time, random, motion, history, device
                             live-device, live-target, gui-control, gui-options (pure)
                             I/O: stack, login, load-history, run-scenario, live-setup,
                             live-runner (the upload loop), gui-server (the window's server)
  tests/                     npm run test:m2
```
