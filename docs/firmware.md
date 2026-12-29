# Firmware (milestone 4)

ESP32, Arduino framework, PlatformIO. The rules it follows are in plan sections 5 and 6; the upload
format is in `docs/database.md`. Wiring: `docs/wiring.md`. Bench day: `docs/bench.md`.

**No board existed when this was written.** The logic is tested on a laptop. The hardware layer only
compiles. See "What could not be tested without a board" below.

## Layout

| Path | What |
| --- | --- |
| `firmware/platformio.ini` | Five environments: `bench`, `calibrate`, `powerbank_test`, `production` (ESP32) and `native` (laptop tests) |
| `firmware/include/config.h` | **Every pin, timing and limit.** The number of wheel sensors is one line here. Values the plan does not fix are marked `[assumed]` |
| `firmware/include/secrets.example.h` | Placeholders. Copy to `secrets.h` (git-ignored) and fill in |
| `firmware/lib/walker_logic/` | The logic. Plain C++11, no Arduino includes, so it builds and runs on a laptop |
| `firmware/test/test_logic/` | 54 unit tests of the logic, with fake hardware, network and storage (`fakes.h`) |
| `firmware/src/hal/` | The thin hardware layer: HX711, wheel interrupts, light sleep, flash storage, saved settings, Wi-Fi, time, HTTPS |
| `firmware/src/bench/`, `calibrate/`, `powerbank_test/`, `production/` | One small `main.cpp` per mode |
| `firmware/src/native_cli/` | A laptop program that runs the real logic and prints the uploads it would send. Used by the contract test |
| `firmware/contract/contract.test.mjs` | Posts those uploads to the local `ingest` |
| `firmware/scripts/native_toolchain.py` | Makes the laptop build work on this Mac (below) |

Inside the logic library:

| File | Holds |
| --- | --- |
| `wl_config.h` | The `Config` struct that `config.h` fills in |
| `wl_core.h` | Pulse counting with the 10 ms ignore time, one-second averages, moving and in use, the clock (time correction), sleep and connection timing |
| `wl_store.h/.cpp` | Samples in flash blocks with a checksum, the event list, the list of commands already run |
| `wl_json.h/.cpp` | Builds the upload body, reads the reply |
| `wl_zero.h/.cpp` | Zeroing rules (boot, automatic, app command), fault checks, calibration arithmetic |
| `wl_app.h/.cpp` | The controller: `begin()` once, `step()` forever. Talks to hardware only through the `Hal`, `Net`, `BlockStore` and `KeyValue` interfaces |

## Build modes

| Mode | What it does | Flash it |
| --- | --- | --- |
| `bench` | Prints all sensors once a second. No sleep, no Wi-Fi | `pio run -d firmware -e bench -t upload` |
| `calibrate` | Menu: each load cell, distance per count, live pounds | `-e calibrate` |
| `powerbank_test` | ESP32 only. Wakes every 10 minutes and counts the wakes | `-e powerbank_test` |
| `production` | Normal use, with sleep and uploads | `-e production` |

`FIRMWARE_VERSION` in `config.h` is sent as `firmware` in every upload and shown in the database as
`walkers.firmware_version`.

## Wheel sensors: 1 or 2

`#define WHEEL_SENSORS 1` in `config.h`. `WHEEL_SINGLE_SIDE` says which wheel has it (left, GPIO 25).

| | 1 sensor | 2 sensors |
| --- | --- | --- |
| Pins that count and wake | Only the configured one | Both |
| The other side's count in uploads | Always 0 | Its count |
| Fault "one wheel counting while the other does not" | Never raised | Raised after 100 counts on one side and none on the other `[assumed]` |
| Database | `walkers.wheel_sensors = 1` | `= 2` |

The firmware setting and the database setting must agree, or distance is off by a factor of 2.
`npm run walker:add` sets the database side.

## Live uploads (Steven, 2026-12-29): a change to plan section 6

The plan uploads every 5 minutes and keeps Wi-Fi off in between. Steven asked for a live page, so
by default the walker now uploads **once a second while awake** and keeps Wi-Fi on. One setting
chooses, in `firmware/include/config.h`:

| `UPLOAD_INTERVAL_S` | Behavior |
| --- | --- |
| `1` (default) | Live. Wi-Fi stays on while awake. Every second: the samples not yet confirmed, plus a `now` reading |
| `300` | The plan's behavior, unchanged: a block every 5 minutes of use, Wi-Fi off between uploads |

Any value under `KEEP_WIFI_BELOW_S` (60 `[assumed]`) is live; 60 or more is the batch behavior with
that interval. To build once with the other value without editing the file:
`PLATFORMIO_BUILD_FLAGS="-DUPLOAD_INTERVAL_S=300" pio run -d firmware -e production`.

In live mode:

- **Every upload carries `now`**: the second's left and right pounds and wheel counts, and whether
  the walker is in use, moving, or about to sleep. It is sent in use or not, so the Live page can
  tell "awake and not in use" from "gone". It is not stored as a sample (`docs/database.md`).
- **Samples are still recorded only while in use**, as before. An upload carries those the server
  has not confirmed yet, oldest first, up to 300 at a time.
- **Nothing is deleted until the server confirms it.** A sample leaves the walker only after a 200
  whose `accepted` equals the number sent. A slow or failed upload changes nothing: the next one
  carries the same samples, and the server skips any it already has.
- **Wi-Fi down:** sampling and storing go on exactly as in the plan (sealed into flash blocks every
  5 minutes, 400 blocks, oldest dropped with a `samples_dropped` event). The upload task keeps trying
  to rejoin without blocking anything. When it is back the backlog drains oldest first, a block at a
  time, one upload a second. One `fault` event `upload_failed` with the count is sent at the next
  success, and only after `LIVE_OFFLINE_AFTER_S` (15 `[assumed]`) with no success, so the normal few
  seconds of joining Wi-Fi after a wake are not reported as a fault.
- **Sampling does not wait for uploads.** Uploads run in their own task on the ESP32's other core
  (`src/hal/uplink_task.cpp`), with Wi-Fi and one TLS connection kept open. The main loop hands the
  task a request body and picks up the answer later; it never waits on the network. One upload is in
  flight at a time: if the last one has not answered, this second's upload is skipped and its
  samples go with the next.
- **Sleep is unchanged.** After 2 minutes with no use the walker stops the upload task, sends what
  is left with a `now` that says `sleeping`, turns Wi-Fi off and light-sleeps. It still checks the
  load every 5 seconds and checks in once an hour; the check-in also carries a sleeping `now`.
  That last upload, the boot upload and the check-in run in the main loop, as in milestone 4.

At `UPLOAD_INTERVAL_S 300` each upload also carries `now` (one extra object every 5 minutes), so the
Live page shows the last reading and its age. Everything else is as in milestone 4.

## How it behaves (plan section 6)

- **Sampling.** The HX711 boards run at 10 readings a second; each second's readings are averaged
  into one sample. Wheel pulses are counted by interrupt; a pulse within 10 ms of the last is ignored.
- **In use.** Either leg over 4 lb, or a wheel count in the last 10 seconds. Only in-use seconds are
  stored.
- **Batching** (the plan's behavior; with live uploads this is what happens to samples the server has
  not confirmed, see above). Every 5 minutes of use the stored seconds are sealed into a block in flash and
  uploaded. A block is deleted only after the server answers 200 with `accepted` equal to the number
  sent.
- **Retry.** A failed upload keeps its block. The next try is 5 minutes later, awake or asleep
  `[assumed]`. Resent blocks carry the same times, so the server never counts them twice. When the
  storage is full (400 blocks `[assumed]`, about 33 hours of use), the oldest block is dropped and a
  `fault` event `samples_dropped` reports how many seconds were lost.
- **Time.** The clock is set from a time server at each connection. Seconds recorded before the first
  time fix are stamped once the clock is known. Blocks left from an earlier boot that never got the
  time cannot be dated and are dropped, with a `samples_dropped` event (`no_clock`).
- **Sleep.** After 2 minutes with no use: upload, then light sleep. A wheel pulse wakes it at once.
  Every 5 seconds it powers the load cells and checks for more than 4 lb. Once an hour it connects
  (`check_in`).
- **Zeroing.** At boot, automatically (60 seconds within 2 lb with no movement), and on the app's
  `zero` command. Each records a `zero` event with the old and new values. A boot zero more than
  5 lb away from the saved one is not applied (`zero_kept`).
- **Commands.** `zero` comes back in the upload reply. Its result goes out in the next upload. A
  command ID seen before is reported again, not run again.
- **Faults.** Load cell not responding, stuck, out of range; wheel mismatch (2 sensors only);
  failed uploads (one summary event at the next success); dropped or refused samples.

### Things worth knowing

- **Uploads pause sampling only outside live mode.** With live uploads (the default) the once-a-second
  upload runs in its own task and sampling does not wait for it. The boot upload, the upload before
  sleep and the hourly check-in still run in the main loop, and so does every upload at
  `UPLOAD_INTERVAL_S 300`: for those few seconds weight is not sampled. Wheel pulses are still
  counted and land in the next second.
- **A Zero command pauses sampling for about 2 seconds** while it averages the load cells, in both modes.
- **Events are kept in memory only** (up to 48). A power loss before the next upload loses the events
  not yet sent. Samples are in flash and survive.
- **TLS.** `production` verifies the server's certificate against six roots in `src/hal/roots.h`
  and refuses any address that is not `https://`. There is no insecure fallback.

## Tests

```
npm run test:m4:unit       # the 68 logic tests, on the laptop: 54 at interval 300, 14 for live uploads
npm run test:m4:build      # all four modes compile, with 1 and with 2 wheel sensors, live and at 300
npm run test:m4:contract   # the logic's uploads against the local ingest
npm run check:m4           # everything for milestone 4 (docs/checks.md)
```

The unit tests run the real `wl::App` against fakes: a fake clock that can jump hours, load cells and
wheels driven by a script, a network that can fail, refuse or lose replies, and storage that can fill
up or lose power. For live uploads there is a fake upload task that answers late, never, or with an
error, and never moves the clock: the tests prove one upload a second while awake, `now` in every
upload, nothing lost and the backlog drained after slow and failed uploads, the sleep rules, and
that interval 300 behaves exactly as milestone 4 (its 54 tests run unchanged at 300).

**The laptop build on this Mac.** PlatformIO's `native` platform uses the system compiler. Here
PlatformIO's Python runs under Rosetta, where `xcrun` fails, and the Command Line Tools' default
header search does not find the C++ headers. `firmware/scripts/native_toolchain.py` tries a
one-line compile first; only if that fails does it write small wrapper scripts into the build folder
that call the same Apple clang with the SDK paths spelled out. On a machine where the compiler works
it does nothing.

Build output goes to `~/.cache/sensor-walker/pio`, outside iCloud Drive.

**Versions pinned** in `platformio.ini`: platform `espressif32@3.4.0` (Arduino core 1.0.6)
`[assumed: fine for this board]`, `bogde/HX711@0.7.5`, `lorol/LittleFS_esp32@1.0.6`.

## What could not be tested without a board

Everything in `firmware/src/hal/` and the four `main.cpp` files compiles, and that is all that is
known about them. In particular, nobody has yet seen:

1. Any reading from an HX711, or the default of 5700 counts per lb being roughly right `[assumed]`.
2. A wheel pulse counted by the interrupt; the Hall board's polarity (counts on the falling edge
   `[assumed]`) and whether it needs the internal pull-up `[assumed]`.
3. Light sleep: that the board wakes from a wheel pulse and from the timer, that the waking pulse is
   counted exactly once, and that the interrupt works again afterwards.
4. That the millisecond clock keeps counting through light sleep `[assumed]`. Sample times depend
   on it.
5. That the HX711 boards stay powered down during sleep (their SCK pins held high).
6. Flash storage (LittleFS) on a real chip: formatting on first start, writing, listing and deleting
   blocks, and behavior when full.
7. Saved settings (zero, calibration, command list) surviving a restart and a new flash.
8. Wi-Fi joining, the time server answering, and the HTTPS upload to a hosted project, including
   which root certificate that project presents `[assumed: one of the six]`.
9. How long an upload really takes, and so how many seconds of weight each one skips.
10. Power draw awake and asleep, and battery life (plan section 11 is still an estimate, and with
    live uploads it no longer holds: see "Live uploads: what they cost").
11. The serial output shown in `docs/bench.md`: written from the code, not captured from a board.
12. Flash and memory headroom at run time. (`production` compiles to about 71% of the program space.)

Not testable by software at all: the load cells in the legs, magnet spacing, and the strength of
the modified legs (plan section 12).

### Live uploads: proved on the laptop, and not proved at all

**Proved by the unit tests, with the real logic and a fake upload task:** the main loop never waits
for an upload; a sample is kept until the server confirms it; a slow, failed or lost upload loses
nothing and is safe to repeat; the backlog drains; the rules for sleep, check-in and interval 300.

**Not proved: everything about the real upload task** (`src/hal/uplink_task.cpp`). It compiles for
the ESP32 and has never run. Until a board runs it, nobody knows:

13. That the task really runs on the other core without disturbing HX711 reads or the wheel
    interrupt. The claim "sampling does not pause during an upload" rests on the design, not on a
    measurement. The check: `bench` shows 10 readings in every second while `production` uploads.
14. That one TLS connection stays open between uploads (keep-alive) on Arduino core 1.0.6, and how
    long a first connection takes. If the server closes it every time, each upload costs a new TLS
    handshake (seconds, not milliseconds) and uploads will run slower than one a second. Nothing is
    lost in that case; the page just updates less often.
15. That 12 KB of stack is enough for the task with TLS (`LIVE_TASK_STACK_BYTES` `[assumed]`), and
    that there is enough free memory for TLS next to LittleFS and the main loop. Too little shows as
    a restart; the boot count in the `boot` event would climb.
16. How often an upload really completes in under a second on home Wi-Fi, and so how often a second
    is skipped and sent with the next.
17. Rejoining Wi-Fi after the router goes away and comes back, from inside the task.
18. Stopping the task cleanly before light sleep, and starting it again after a wake.
19. The power draw with Wi-Fi on (below).

## Live uploads: what they cost

**Every number here is calculated, not measured.** Limits marked `[assumed]` are Supabase's free-plan
limits as the engineer remembers them; they could not be checked from here (no web access). Check
the current numbers on Supabase's pricing page before relying on them.

**Uploads.** One a second while awake: 3,600 an hour. Asleep: one an hour. At
`UPLOAD_INTERVAL_S 300`: 12 an hour of use.

| Use a day | Uploads a day (live) | Uploads a 30-day month |
| --- | --- | --- |
| 1 hour awake | about 3,600 | about 108,000 |
| 3 hours awake (the plan's figure) | about 10,800 | about 324,000 |
| 5 hours awake | about 18,000 | about 540,000 |
| A fake device left running all day (`sim:live`, awake about 87% of its loop) | about 75,000 | about 2,250,000 |

**Against the free plan.** Each upload is one Edge Function call. The free plan allows 500,000 calls
a month `[assumed]`: about 139 hours awake in a month, or about 4.6 hours a day. One walker used
3 hours a day fits. Two walkers, or one used over 4.6 hours a day, do not. A `sim:live` left running
would use a month's calls in under 7 days. What happens past the limit on the free plan (refused
calls or a warning) is not known `[assumed: calls are refused]`; the walker would keep its samples
and send them later, as for any failed upload.

**The Live page.** One open tab asks once a second: 3,600 requests an hour, only while the tab is in
view. Database requests are not counted like function calls `[assumed]`, but the bytes are: about
1 KB an answer and about 7 KB every 15 seconds for the full window `[assumed sizes]`, so about
5 MB an hour for each open tab. The free plan's 5 GB a month of outgoing data `[assumed]` is about
900 tab-hours.

**The database.** Every upload with samples is one transaction that recomputes the minutes and walks
it touches. That is a few rows, once a second, for each awake walker: small, but constant. Stored
rows do not change: there is still one sample for each second of use (about 80 bytes each
`[assumed]`; 3 hours a day is about 10,800 rows, under 1 MB a day), and `walker_live` is one row a
walker. The free plan's 500 MB database `[assumed]` and the 90-day retention are unaffected.

**Battery.** Plan section 11 (about 12 days on 15,000 mAh at 3 hours a day) assumed about 0.45 W in
use with Wi-Fi off between uploads. **With live uploads that estimate no longer holds.** Wi-Fi is
on for every awake second, and the walker is also awake and connected for the 2 minutes before each
sleep. If the awake draw is about 0.7 W `[assumed: an ESP32 with Wi-Fi associated and sending once a
second; not measured]`, 3 hours a day is about 2.1 Wh awake plus about 2.5 Wh asleep, against the
plan's 1.35 Wh plus 2.5 Wh: roughly 10 days instead of 12 on 15,000 mAh, and about 20 days instead
of 3 weeks on 30,000 mAh. The real figure needs the power bank test with `production` running live
(milestone 5). `UPLOAD_INTERVAL_S 300` gives the plan's behavior and the plan's estimate back.
