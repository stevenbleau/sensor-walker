# Sensor walker: build plan for Claude Code

Owner: Steven. Written 2026-12-28.

You are building the firmware, database and web app for a folding two-wheel walker with sensors. This file is the full brief. Nothing has been built yet. The owner handles all hardware work and all accounts.

## 1. Goal

Show whether one person is putting **more or less weight on their walker over days, weeks, months and years**, along with **speed and distance**. It should feel like a fitness tracking app.

- The main number is **average weight in pounds**. Percentages are secondary.
- People can set a **weight goal in pounds** for a period, such as next week.
- They can view any date range. A baseline is **optional** and only ever set by hand.
- Only the two back legs are measured, so pounds are consistent for this walker but are not the full load on it (see section 12).
- It must run unattended on a power bank for 1 to 2 weeks.
- One walker belongs to one person.
- This is a prototype for tracking. It is not a medical device and must not give medical advice or interpret results.

**Out of scope for now:** live streaming, motors, fall detection, front-leg load cells, a phone app, a Raspberry Pi.

## 2. How to work on this

1. Read this whole file, then propose a short task list before writing code.
2. Follow the milestones in section 10 in order. Milestones 1 to 4 need no hardware.
3. Stop at each milestone, show the acceptance checks passing, and wait for the owner.
4. Items marked **[assumed]** are sensible defaults, not owner decisions. Keep them in config so they are easy to change.
5. Check current library, Supabase and GitHub Pages docs before relying on version-specific behavior.
6. Ask before creating accounts, spending money, deploying, or making a repository public.
7. Never commit secrets (section 9).
8. Never report a hardware test as passed unless the owner ran it and gave you the result.

## 3. System overview

```
2 load cells (back legs) -> 2 HX711 boards -\
                                             ESP32 -> Wi-Fi every 5 min -> Supabase ingest function
2 wheel sensors (front wheels) -------------/                                      |
                                                                             Supabase Postgres
                                                                                   |
                                                              Static web app on GitHub Pages (login required)
```

GitHub Pages only serves the page. It cannot receive or store data. All data lives in Supabase.

Suggested repository layout:

```
firmware/     PlatformIO project (ESP32, Arduino framework)
supabase/     migrations, ingest function, database tests
web/          static web app
simulator/    fake device and historical data generator
docs/         setup, calibration and wiring notes
```

## 4. Hardware

The owner should confirm which parts have been bought. These are the current picks.

| Part | Qty | Pick | Notes |
| --- | --- | --- | --- |
| Button load cell, 200 kg, 20 mm diameter | 2 + 1 spare | UGLTSAGRE, or Phidgets 3137_0 | One in each back leg |
| HX711 amplifier | 2 | Degraw 2-pack | Runs at 3.3 V. Usually set to 10 samples a second |
| Hall sensor board, 49E + LM393 | 2 | XYGStudy | Runs at 3.3 V. Digital output only |
| Magnets, 6 x 2 mm | 16 | TRYMAG | 8 per front wheel, same side facing the sensor |
| ESP32 dev board, 30-pin, WROOM-32 | 1 | Any | Check it is not a WROVER |
| Power bank | 1 | One with an always-on output, 15,000 to 30,000 mAh | Must not shut off at about 20-30 mA |

There is no power switch.

### Pins

| Signal | GPIO | Often printed as |
| --- | --- | --- |
| Left back leg HX711 DT | 16 | RX2 |
| Left back leg HX711 SCK | 17 | TX2 |
| Right back leg HX711 DT | 18 | D18 |
| Right back leg HX711 SCK | 19 | D19 |
| Left front wheel sensor DOUT | 25 | D25 |
| Right front wheel sensor DOUT | 26 | D26 |

All four boards are powered from 3.3 V and GND. Never power them from 5 V, because that can damage the ESP32 inputs. On a WROVER board, use 32 and 33 instead of 16 and 17. Keep pins in one config file.

### Mounting facts that affect the code

- Each load cell sits between a plug inside the back frame leg and the top of the lower leg. It measures compression only.
- If the user lifts the back legs, readings drop to about zero or slightly negative. Store the raw signed value. Treat negatives as zero in averages.
- Front wheels are about 5 inches and are expected not to swivel. With 8 magnets, one count is about **50 mm**. The real value comes from a measured 10 m walk.
- One sensor per wheel cannot tell forward from backward.
- Distance is not counted while the walker is lifted off its wheels.

## 5. Definitions

Use these the same way in firmware, database, simulator and app.

| Term | Definition |
| --- | --- |
| Weight | Left back leg + right back leg, in pounds, after zeroing |
| Distance | Average of the two wheels' counts x distance per count |
| Moving | Either wheel counted within the last 2 seconds **[assumed]** |
| Walking second | A one-second sample where the walker is moving |
| Average weight | Mean weight over **walking seconds only** |
| Average speed | Distance / walking seconds |
| In use | Either back leg reads over 4 lb, or a wheel moved in the last 10 seconds |
| Active time | Total seconds in use |
| Walk | Consecutive walking with gaps under 60 seconds, lasting at least 10 seconds **[assumed]** |
| Goal | A target average weight in pounds for a date range, with a direction: "stay at or under" or "reach at least" |
| Baseline | Optional. A week or date range the user picks by hand. Never created automatically |
| Enough data | At least 10 minutes of walking in the period **[assumed]** |
| Normal variation | How much the average differs between repeat walks. Measured in the repeatability test and shown as a note, for example "day-to-day changes of 2 lb are normal" |

**Never average averages.** Store sums and walking seconds, then divide, so a 2-minute walk does not count the same as a 40-minute one.

Units: pounds, feet and miles, mph. Store distance in millimeters or meters internally.

## 6. Firmware

Use PlatformIO with the Arduino framework, board `esp32dev`, and the `bogde/HX711` library or an equivalent you can justify. Keep logic such as state changes, zeroing and batching separate from hardware calls so it can be unit tested on a laptop.

### Build modes

| Mode | Purpose |
| --- | --- |
| `bench` | Prints all sensors over serial. No sleep, no Wi-Fi |
| `calibrate` | Guided serial steps for each load cell and for distance per count |
| `powerbank_test` | ESP32 only. Sleeps, wakes every 10 minutes, saves a wake counter to flash, and prints it at the next USB boot |
| `production` | Full behavior below |

### Normal operation

1. Read each HX711 without blocking and average to **one sample per second**.
2. Count wheel pulses with interrupts. Count one edge per magnet and ignore pulses within 10 ms of the last.
3. Record a sample only while in use.
4. Every **5 minutes** during use, turn Wi-Fi on, sync time, upload the batch, fetch pending commands, then turn Wi-Fi off.
5. Delete local samples only after the server confirms them.
6. If Wi-Fi fails, keep samples in flash (LittleFS), retry at the next interval, and drop the oldest only when storage is full. Log how many were dropped.

Up to 5 minutes of unsaved samples may be lost if power cuts out. That is accepted.

### Sleep

- After **2 minutes** with no use, upload what is left, power down both HX711 boards, and enter **light sleep**.
- Wake when either wheel sensor changes state.
- Also wake every **5 seconds** to power up the load cells, let them settle, and check for more than 4 lb on either leg. If there is none, go back to sleep.
- Once an **hour**, connect briefly to check in and fetch commands, even with no samples.

Things to watch:

- A wheel can stop with a magnet in front of the sensor, so the idle level may be high or low. Set each wake level to the opposite of the pin's current level before every sleep.
- Setting GPIO wake levels can overwrite the interrupt type. Restore counting interrupts after waking.
- HX711 SCK must stay high to remain powered down. Make sure light sleep holds the pin.
- At 10 samples a second, the HX711 needs about 400 ms to settle after power-up. Discard readings until then.
- Do not zero on waking. Hands may already be on the grips.

Losing roughly the first half second of a walk is accepted.

### Time

- Store timestamps in UTC. The database converts to the walker's time zone.
- Before the first time sync, record time since boot and convert once the clock is set.
- Resync at each connection, since the clock drifts during sleep.

### Zeroing

| When | Rule |
| --- | --- |
| At boot | Zero if readings are steady. If a saved zero exists and the reading is more than 5 lb away from it, keep the saved zero and log a warning, since someone may be leaning **[assumed]** |
| Automatic | Wheels still for 60 seconds, and both legs steady and within 2 lb of empty |
| From the app | Run at the next connection, only if readings are steady. Report success or failure |

Save the zero and calibration in flash. Log every zero with the old and new values, so drift can be seen.

### Calibration

- **Load cells:** calibrate each one on the bench with known weights placed directly on it. Save the factor per side.
- **Reference check:** after mounting, hang 20 lb at a marked spot on each grip and record what the back leg reads. **It will read less than 20 lb**, because the front leg carries a share. Repeat monthly and compare with that recorded value, not with 20. Investigate a difference over about 1 lb.
- **Distance:** walk a measured 10 m and divide by the counts.

### Fault flags

Report these as events: load cell not responding, reading stuck or out of range, one wheel counting while the other does not, samples dropped, failed uploads.

## 7. Database and upload

Use Supabase with migrations kept in the repository.

### Upload endpoint

Do not let the ESP32 write straight to tables with the public key. That key is visible in the web page, so anyone could insert fake data. Instead:

- Create a Supabase Edge Function called `ingest`.
- Each walker has its own secret token, sent in a header. Store only a hash of it.
- The function checks the token, validates the data, writes it, updates summaries, and returns pending commands.
- The ESP32 must verify the server's TLS certificate. Do not disable verification.

Example request:

```json
{
  "firmware": "0.1.0",
  "sent_at": "2026-12-28T23:15:00Z",
  "samples": [
    {"t": "2026-12-28T23:10:01Z", "l": 9.4, "r": 8.7, "lc": 9, "rc": 9}
  ],
  "events": [
    {"t": "2026-12-28T23:09:58Z", "type": "wake", "data": {"source": "wheel"}}
  ],
  "command_results": []
}
```

`l` and `r` are pounds. `lc` and `rc` are wheel counts during that second.

Example response:

```json
{"accepted": 1, "commands": [{"id": "…", "type": "zero"}]}
```

Uploads must be **safe to repeat**. The ESP32 will resend if it misses the reply, and that must not double the distance.

### Tables

| Table | Contents |
| --- | --- |
| `walkers` | ID, label, time zone, token hash, distance per count, height setting, weight display factor (default 1.0), last seen |
| `goals` | Walker, start and end dates, target pounds, direction, created by. Past goals are kept |
| `baselines` | Optional. Walker, name, start and end dates. At most one is active |
| `walker_access` | Which logged-in users can see which walker |
| `samples` | One row per second: walker, time, left, right, left count, right count. Unique on walker + time |
| `minute_summaries` | Per minute: active seconds, walking seconds, weight sums while walking (left and right), peak weight, distance |
| `walks` | Start, end, walking seconds, weight sum, peak, distance |
| `events` | Zeroing, sleep, wake, check-in, faults, calibration, height changes |
| `commands` | Requests from the app, such as zero, with status and result |

Rules:

- Rebuild the affected minutes and walks whenever samples arrive, including late ones after an offline period.
- Group days by the walker's time zone, and handle daylight saving changes.
- Keep per-second samples for **90 days** and summaries forever **[assumed]**. At 3 hours of use a day, raw data is about 4 million rows a year, which may exceed Supabase's free storage. Check the current limit.
- Log every change to the height setting and mark it on charts, because it can change how load is shared between the legs and make earlier pounds not comparable.

### Security

- Turn on Row Level Security for every table.
- Logged-in users can read only walkers they have access to, and can create commands, goals and baselines only for those.
- Anonymous users can read and write nothing.
- Turn off public sign-up. The owner adds users.
- Identify walkers by label or ID. Do not store the user's name or health details.

## 8. Web app

A static site using Supabase login. Vite, React and TypeScript with a small chart library is a reasonable default **[assumed]**. It must work well on a phone and when hosted under a GitHub Pages subpath.

### Views

| View | Chart points | Numbers |
| --- | --- | --- |
| Latest | Every second | Weight, speed and distance for the most recent walk, plus last upload time |
| Day | By hour | Average and peak weight, average speed, distance, active time |
| Week | By day | Same, with the previous week's average in pounds alongside |
| Month | By day | Same, with the previous month's average alongside |
| Year | By month | Same, with the previous year's average alongside when there is data |
| Custom range | By day, or by month for ranges over 3 months | Same, for any start and end date |

### Weight display

- Lead with **pounds**: "Average 118 lb this week", with "Last week: 124 lb" below it.
- A percentage may appear as small secondary text. It is never the headline.
- Do not label changes as better or worse.

### Goals

- The user sets a target in pounds, a direction and dates. "Next week" is the default period.
- Direction is required, because some people aim to lean less and others are told to put more weight through the walker.
- When setting a goal, show the recent average next to the input so the target is realistic for this walker.
- During the period, show the average so far against the goal: "116 lb so far, goal: 120 lb or under".
- Draw the goal as a line on the chart for its dates only.
- At the end, record the final average and whether the goal was met. If there was not enough walking, say so instead.
- Only one goal can cover a given day **[assumed]**.
- The app never suggests a target. The user chooses it (see section 12 before using a number from a clinician).

### Date ranges and baseline

- A date picker works on every chart, and two ranges can be compared side by side in pounds.
- With no baseline set, the app simply tracks. Do not prompt for one.
- If the user sets one, draw it as a separate labeled line that can be turned off, edited or deleted.

### Other behavior

- Compare like with like. On a Wednesday, compare Monday to Wednesday with the same days last week.
- Tapping a day lists its walks: start time, length, distance, average weight.
- Include a short note by the weight: "Measured at the back legs. Compare it with your own past numbers."
- Use neutral colors for more or less weight.
- When there is not enough data, show the pounds with a "based on only 4 minutes of walking" note.
- Show gaps as gaps, never as zero.
- If there has been no check-in for over 2 hours, show that the walker may be out of power or out of Wi-Fi range.
- The Zero button explains that it runs at the next connection (up to an hour), asks for hands off, and shows the result.
- Store left and right separately, but do not show balance yet.
- Design the empty, loading, error and offline states. Meet basic accessibility: contrast, keyboard use, text alternatives for charts.

## 9. Secrets

| Secret | Where it goes |
| --- | --- |
| Wi-Fi name and password | `firmware/include/secrets.h`, ignored by git, with a `secrets.example.h` committed |
| Walker upload token | Same file |
| Supabase public (publishable/anon) key | In the web app. This one is meant to be public |
| Supabase secret (service role) key | Only in Supabase or local environment files. Never in the web app, firmware or repository |

Add a check that fails if a secret key appears in the built web app.

## 10. Milestones

### 1. Database and ingest, running locally
- [ ] Migrations create every table with Row Level Security on
- [ ] Sending the same batch twice leaves totals unchanged
- [ ] A wrong token is rejected
- [ ] An anonymous user can read nothing, and a user cannot see another user's walker
- [ ] A late batch updates the correct past day
- [ ] Averages match hand-calculated answers in a test, including walks of very different lengths

### 2. Simulator
- [ ] A fake device sends realistic batches to `ingest`, including offline gaps and resends
- [ ] A generator creates one year of history with a **known** weight trend, plus quiet days and missing days
- [ ] Simulated data is clearly labeled and easy to delete

### 3. Web app on simulated data
- [ ] Every view shows the simulator's known trend correctly
- [ ] Daylight saving days, partial weeks and empty periods display properly
- [ ] A goal works in both directions, mid-period, at the end, and with too little walking
- [ ] Any custom range gives the same average as a hand calculation
- [ ] With no baseline or goal set, nothing in the app looks unfinished
- [ ] Works on a phone-size screen
- [ ] Owner reviews the design

### 4. Firmware logic, tested without hardware
- [ ] Unit tests cover in-use detection, zeroing rules, batching, retry, time correction and sleep decisions
- [ ] All build modes compile

### 5. Power bank test (owner, ESP32 only)
- [ ] `powerbank_test` runs at least 4 hours without the bank shutting off, ideally overnight

### 6. Bench test (owner, all sensors)
- [ ] Each load cell stays steady under 45 to 110 lb for 10 minutes and returns close to zero
- [ ] Each wheel sensor gives one count per magnet: 10 turns gives exactly 80
- [ ] Data reaches Supabase and appears in the app
- [ ] It sleeps after 2 minutes, wakes from a wheel and from a load, and keeps its zero
- [ ] Unplugging the router for 30 minutes loses no samples

### 7. On the walker (owner)
- [ ] Owner has load tested each modified leg well beyond normal use before anyone leans on it
- [ ] Reference check and 10 m distance recorded
- [ ] Same person, same route, three times: average weights within about 10%. Use the result for the "normal variation" note
- [ ] Runs for several days. Battery use is measured and replaces the estimates below

### 8. Deploy
- [ ] Web app live on GitHub Pages, or another host the owner picks
- [ ] Setup, calibration and recovery steps written in `docs/`

## 11. Battery estimates

Calculated, not measured, for 3 hours of use a day:

| Power bank | Estimated life |
| --- | --- |
| 15,000 mAh | about 12 days |
| 30,000 mAh | about 3 weeks |

Assumes about 0.45 W in use and about 0.12 W asleep.

## 12. Known limits

- **Pounds are measured at the back legs only.** If the app shows 120 lb, the total on the walker is higher. Goals should be set from this walker's own past readings. They must not be used to follow a clinician's weight limit in pounds. That needs four load cells, one per leg.
- The weight display factor can scale readings toward an estimated total, using a test with bathroom scales under the front and back legs. Leave it at 1.0 unless the owner supplies a value, and label scaled numbers "estimated".
- Pushing forward moves load from the back legs to the front, so walking reads lower than standing. This is why only walking is compared with walking.
- A very light, steady hand on the grips could be zeroed out by mistake. The event log makes this visible.
- Someone leaning without moving can take up to 5 seconds to register after sleep.
- The ESP32 needs 2.4 GHz Wi-Fi. Campus logins such as eduroam are harder, so use a hotspot there.
- Slotting the legs may weaken them. This is the owner's hardware risk to test, not something software can check.

## 13. Questions for the owner

Ask these when they become relevant. None block milestones 1 to 4.

1. Which walker model, and what is the inside diameter of the back frame leg? A 20 mm cell needs about 22 mm.
2. Which parts have been bought, and is the ESP32 a WROOM?
3. Will it stay as bench testing, or will someone take it home? If so, who gets a login?
4. Public repository, private repository on GitHub Pro, or another host such as Cloudflare Pages?
5. Are the **[assumed]** values acceptable, especially keeping per-second data for 90 days?
6. Will goals come from the user, or from a therapist giving a real number in pounds? If from a therapist, plan for four load cells.
