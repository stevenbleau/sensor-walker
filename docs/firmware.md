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

## How it behaves (plan section 6)

- **Sampling.** The HX711 boards run at 10 readings a second; each second's readings are averaged
  into one sample. Wheel pulses are counted by interrupt; a pulse within 10 ms of the last is ignored.
- **In use.** Either leg over 4 lb, or a wheel count in the last 10 seconds. Only in-use seconds are
  stored.
- **Batching.** Every 5 minutes of use the stored seconds are sealed into a block in flash and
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

- **Uploads pause sampling.** The upload runs in the main loop. For those few seconds, about every
  5 minutes during use, weight is not sampled. Wheel pulses are still counted and land in the next
  second. If this matters, the fix is a second task for uploads: a later change.
- **Events are kept in memory only** (up to 48). A power loss before the next upload loses the events
  not yet sent. Samples are in flash and survive.
- **TLS.** `production` verifies the server's certificate against six roots in `src/hal/roots.h`
  and refuses any address that is not `https://`. There is no insecure fallback.

## Tests

```
npm run test:m4:unit       # the 54 logic tests, on the laptop
npm run test:m4:build      # all four modes compile, with 1 and with 2 wheel sensors
npm run test:m4:contract   # the logic's uploads against the local ingest
npm run check:m4           # everything for milestone 4 (docs/checks.md)
```

The unit tests run the real `wl::App` against fakes: a fake clock that can jump hours, load cells and
wheels driven by a script, a network that can fail, refuse or lose replies, and storage that can fill
up or lose power.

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
10. Power draw awake and asleep, and battery life (plan section 11 is still an estimate).
11. The serial output shown in `docs/bench.md`: written from the code, not captured from a board.
12. Flash and memory headroom at run time. (`production` compiles to about 71% of the program space.)

Not testable by software at all: the load cells in the legs, magnet spacing, and the strength of
the modified legs (plan section 12).
