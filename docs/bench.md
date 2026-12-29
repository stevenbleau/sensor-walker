# Bench day: from parts to data in the web app

The firmware's logic is tested on a laptop. **None of it has run on a real board.** Everything below
that touches hardware is untested until you do it; `docs/firmware.md` lists what could not be tested.
Lines marked **[assumed]** are guesses. Write what you see in the results sheet at the end.

Order: install, flash `bench` with nothing wired, wire, `bench` again, `calibrate`, `powerbank_test`,
then `production` with a hosted project.

## 1. Install

- **PlatformIO Core** (the `pio` command). It is already on this Mac. On another computer:
  `pipx install platformio`, or the PlatformIO extension for VS Code.
- **USB driver.** Most ESP32 boards use a CP2102 or CH340 USB chip **[assumed]**. Recent macOS has
  both drivers. If the board does not show up in step 2, install the driver named on the chip
  beside the USB socket.
- A USB cable that carries **data**. Many power bank cables only carry power.

All commands run from the repository root. The first build downloads the ESP32 tools (a few minutes).

## 2. Plug in

Plug the bare ESP32 into the computer, nothing wired to it yet.

```
pio device list
```

It should list a port such as `/dev/cu.usbserial-0001` or `/dev/cu.wchusbserial10`. If not: try
another cable, then the driver.

## 3. Flash `bench` and read it

```
pio run -d firmware -e bench -t upload
pio device monitor -d firmware
```

If the upload stops at `Connecting....`, hold the board's **BOOT** button until the upload starts
**[assumed: some boards need this]**. Leave the monitor with Ctrl+C.

`bench` prints every sensor once a second. It never sleeps and never uses Wi-Fi. Expected output,
with nothing wired:

```
Sensor walker 0.4.0, bench mode. Prints all sensors once a second. No sleep, no Wi-Fi.
Wheel sensors configured: 1 (left, GPIO 25). Keys: z = zero, c = clear wheel totals.
Load cell left: NOT calibrated. Pounds below use a rough default (5700 counts per lb) until you run calibrate.
Load cell right: NOT calibrated. Pounds below use a rough default (5700 counts per lb) until you run calibrate.
   time | left leg: raw        lb  n/s | right leg: raw       lb  n/s | wheel L +n total pin | wheel R +n total pin | moving in use
     3s |    NO READING (check wiring)   |    NO READING (check wiring)   |         0     0 HIGH |      (no sensor)     |     no     no
```

With nothing wired, the load cell columns may instead show meaningless numbers: an unconnected pin
picks up noise **[assumed]**. That is fine at this stage.

Now unplug, wire everything (`docs/wiring.md`), plug in and open the monitor again. Expected:

```
    12s |         183422     0.03   10 |        -90210    -0.01   10 |         0     0 HIGH |      (no sensor)     |     no     no
    13s |         183398     0.02   10 |        -90188    -0.01   10 |         3     3  LOW |      (no sensor)     |    yes    yes
```

| Column | Should be |
| --- | --- |
| `raw` | A large number that moves a little. It changes clearly when you press on that load cell |
| `lb` | Near 0 after the automatic zero at start. Rough until you calibrate |
| `n/s` | About 10 readings a second (80 if your HX711 board is set to its fast rate) |
| `wheel L +n` | Counts in that second. One per magnet passing the sensor |
| `total` | Counts since start, or since you pressed `c` |
| `pin` | `LOW` while a magnet is in front of the sensor **[assumed]**, otherwise `HIGH` |
| `moving` | `yes` within 2 seconds of a count |
| `in use` | `yes` with more than 4 lb on a leg, or a count in the last 10 seconds |

Type `z` to zero both load cells, `c` to clear the wheel totals.

**Wheel check (milestone 6):** press `c`, turn the wheel exactly 10 turns in one direction, read
`total`. It must be exactly 80.

**Load cell check (milestone 6):** do it after calibrating (step 4), in `bench` mode: put a weight
between 45 and 110 lb on one cell for 10 minutes, watch `lb` stay steady, take it off, and see `lb`
return close to 0.

## 4. `calibrate`

```
pio run -d firmware -e calibrate -t upload
pio device monitor -d firmware
```

It shows a menu. Type a number and press Enter. (If you see nothing, press Enter once.)

```
  1  Calibrate the LEFT load cell
  2  Calibrate the RIGHT load cell
  3  Measure distance per count (10 m walk)
  4  Live pounds (reference check)
  5  Forget both load cell factors
```

**Each load cell (1, then 2):**

1. Take all weight off the cell. Press Enter. It reads for 3 seconds.
2. Put a known weight directly on the cell, centered and still. A heavier weight gives a better
   result: 25 lb or more. Type the weight in pounds, press Enter. It reads for 3 seconds.
3. It prints the result, for example `Result: 5832.41 counts per lb.` Type `y` and Enter to save.
4. It then shows live pounds for 10 seconds with the weight still on. They should read close to the
   known weight.

The factor is saved in the ESP32's flash and stays there when you flash another mode. A negative
factor only means the cell's two signal wires are swapped; that is handled.

**Distance per count (3):** needs the wheel on a floor, so this waits until the sensors are on the
walker (milestone 7). It uses the configured wheel sensor only. Mark two lines exactly 10 m apart,
front wheels on the first, Enter, walk straight to the second, Enter. It prints the millimeters per
count and the line to run in the database. On the bench, leave the default of 50.

**Live pounds (4):** zeroes, then prints both legs once a second, for the reference check
(plan section 6).

## 5. `powerbank_test` (milestone 5)

ESP32 only: no sensors needed. It tells you whether your power bank stays on with a very small load.

```
pio run -d firmware -e powerbank_test -t upload
pio device monitor -d firmware
```

Expected:

```
Sensor walker 0.4.0, powerbank_test mode. Wakes every 10 minutes and counts the wakes.
No earlier runs saved.
Starting run 1 now. Move the board to the power bank and leave it.
```

1. Unplug from the computer and plug the board into the power bank.
2. Leave it at least 4 hours, ideally overnight. Do not press anything on the bank.
3. Plug the board back into the computer and open the monitor. It lists the earlier runs:

```
Earlier runs (a run ends when power is lost or the board restarts):
  1 run ago:     52 wakes = at least 8 h 40 min powered
```

One wake is counted every 10 minutes. If the bank stayed on, the wakes match the hours you left it
(6 per hour). If the number is much smaller, the bank shut off: it needs a different bank, one with
an always-on or low-current mode.

## 6. Make the secrets file

First set up the hosted project and add the walker (`docs/hosted.md`). Then:

1. Copy `firmware/include/secrets.example.h` to `firmware/include/secrets.h` (same folder). Git
   ignores `secrets.h`; never commit it.
2. Set `WIFI_SSID` and `WIFI_PASSWORD`. The network must be 2.4 GHz. A phone hotspot works.
3. Replace the `SUPABASE_URL` and `WALKER_TOKEN` lines with the two lines `npm run walker:add` printed.

`npm run firmware:secrets` checks that no tracked file holds a Wi-Fi password, token or secret key.

## 7. Flash `production`

Check `WHEEL_SENSORS` in `firmware/include/config.h` (1 as delivered). Then:

```
pio run -d firmware -e production -t upload
pio device monitor -d firmware
```

Keep all weight off the load cells while it starts: it zeroes at boot. Expected:

```
Sensor walker 0.5.0, production mode. 1 wheel sensor(s).
Live uploads: every 1 s while awake, Wi-Fi kept on.
event boot {"firmware":"0.5.0","boot":1,"wheel_sensors":1,"calibrated":[true,true]}
event zero {"source":"boot",...}
upload accepted: 0 samples, 2 events, 0 commands
Boot 1 done. Clock set. Zero raw: left 183422, right -90210.
```

Then, as you use it:

| You do | Serial shows |
| --- | --- |
| Press on a load cell or turn the wheel | Uploads once a second (live uploads, the default). With `UPLOAD_INTERVAL_S 300`: `upload accepted: 300 samples, ...` every 5 minutes |
| Leave it alone for 2 minutes | `upload accepted: ...`, then `event sleep {}` |
| Turn the wheel while it sleeps | `event wake {"source":"wheel"}` |
| Put more than 4 lb on a load cell while it sleeps | `event wake {"source":"load"}` within about 5 seconds |
| Leave it asleep | `event check_in {}` once an hour |

If it prints `STOPPED: ...`, the line says what is missing.

## 8. See the data in the web app

```
npm run web:hosted
```

Open http://localhost:5174 and sign in with the user you made in `docs/hosted.md`. The walker appears
under the label you gave it, and the app opens on **Live**.

**Watch the Live page.** This is how the bench day ends:

| You do | The Live page shows, within a second or two |
| --- | --- |
| Nothing, board just started | "Awake, not in use", about 0 lb |
| Press on the left load cell | "Live"; the weight and the Left number rise, Right stays near 0 |
| Press on the right one | The Right number rises |
| Turn the wheel while pressing | Speed above 0, "This walk" and the walking time counting up, the chart's lines moving left |
| Let go and wait 10 seconds | "Awake, not in use" |
| Wait 2 more minutes | "Asleep since" and the time; the numbers marked "Last known reading" |
| Turn the wheel | "Live" again within a few seconds |
| Unplug the board | "No update for N seconds", counting up; the numbers marked "Last known reading" |

Write down what you see against each row: none of this has been seen with a real board
(`docs/firmware.md`). If the page says "Live" but the numbers change only every few seconds, uploads
are slower than one a second: note roughly how often.

The other pages fill from the same uploads. With `UPLOAD_INTERVAL_S 300` data shows up to
5 minutes after you start, or sooner if you stop and it uploads before sleeping. Walks need wheel
counts: weight with no wheel turning is "in use" but not "walking", so it adds no walking time.

**Router test (milestone 6):** note the time. Unplug the router (or turn off the hotspot). Keep using
the bench model for 30 minutes: press on a cell, turn the wheel now and then. Serial shows
upload failures (every 5 minutes at interval 300; with live uploads the Live page says "No update
for ..." for the whole 30 minutes). Plug the router back in. Within 5 minutes the stored blocks are
sent: several `upload accepted: 300 samples` lines. To count what arrived, in the Supabase
dashboard's SQL editor:

```sql
select count(*), min(t), max(t) from public.samples
where walker_id = '<walker id>' and t >= '<start, e.g. 2027-01-05 15:00:00+00>' and t < '<end>';
```

There is one sample for every second the walker was in use. With live uploads no second is expected
to be absent, if the upload task works as designed: a missing second here is worth reporting. At
interval 300, weight is not sampled during each upload (a few seconds every 5 minutes), so a few
seconds per upload are expected to be absent; wheel counts from those seconds are kept in the next second.

## Troubleshooting

| What you see | Try |
| --- | --- |
| No port in `pio device list` | Another cable (data, not power only). Then the USB driver |
| Upload stops at `Connecting....` | Hold BOOT while it connects. Close any open serial monitor |
| Garbled text in the monitor | The speed must be 115200: `pio device monitor -d firmware -b 115200` |
| `NO READING (check wiring)` | That HX711's VCC, GND, DT and SCK. DT and SCK swapped is the usual cause |
| `raw` does not change when you press | The load cell's four wires on E+, E−, A−, A+ (`docs/wiring.md`). Check your cell's data sheet |
| `raw` jumps wildly | A loose wire, or the cell wires running beside the USB cable |
| `lb` goes down when weight goes on | Signal wires swapped. Run `calibrate`: it handles the direction |
| Wheel never counts | The sensor's small screw: turn it until the second light on the board blinks as a magnet passes. Gap of 1 to 3 mm **[assumed]**. All magnets must face the same way |
| Wheel counts 2 per magnet, or misses | Adjust the screw to the middle of the range where the light blinks. Then the 10-turn test again |
| `pin` reads `LOW` with no magnet | The screw is past its switching point. Turn it back |
| `STOPPED: firmware/include/secrets.h is missing...` | Step 6 |
| `upload failed (wifi, status 0)` | Wi-Fi name or password, or a 5 GHz-only network |
| `upload failed (time, status 0)` | The network blocks time servers (NTP, UDP port 123). Try a phone hotspot |
| `upload failed (http, status -1)` or another negative number | No HTTPS connection. Most likely the certificate: `docs/hosted.md`, "Checking the certificate" |
| `upload failed (http, status 401)` | The token in `secrets.h` is not this project's walker token. Run `walker:add` again |
| `upload failed (http, status 404)` | `ingest` is not deployed, or the URL is wrong |
| `event fault {"flag":"upload_rejected",...}` | The server refused a batch. Send the engineer the serial log |
| Data accepted but nothing in the app | Signed in as the user given to `walker:add`? Is there wheel movement (walking), not only weight? |
| Board restarts over and over | Power: a weak cable or port. Send the engineer the serial log |

## Results sheet

Only Steven fills this in. Leave a row empty until you have run it.

### Milestone 5: power bank test (ESP32 only)

| Check (plan section 10) | How | Result | Date |
| --- | --- | --- | --- |
| `powerbank_test` runs at least 4 hours without the bank shutting off, ideally overnight | Step 5. Write the wakes and hours printed | | |

### Milestone 6: bench test (all sensors)

| Check (plan section 10) | How | Result | Date |
| --- | --- | --- | --- |
| LEFT load cell stays steady under 45 to 110 lb for 10 minutes and returns close to zero | Step 3, after step 4. Write the weight, the lowest and highest `lb`, and the `lb` after removing it | | |
| RIGHT load cell stays steady under 45 to 110 lb for 10 minutes and returns close to zero | Same | | |
| Each wheel sensor gives one count per magnet: 10 turns gives exactly 80 | Step 3. One sensor is fitted (LEFT). Write the total | | |
| Data reaches Supabase and appears in the app | Steps 7 and 8 | | |
| It sleeps after 2 minutes | Step 7. Write the time from last use to `event sleep` | | |
| It wakes from a wheel | Step 7 | | |
| It wakes from a load | Step 7. Write the seconds it took | | |
| It keeps its zero after sleeping | After a wake with nothing on the cells, the app or `bench` shows about 0 lb, and no new `zero` event with `"source":"boot"` appeared | | |
| Unplugging the router for 30 minutes loses no samples | Step 8, router test. Write the count from the query and the seconds expected | | |

### Also worth writing down

| Question | Result | Date |
| --- | --- | --- |
| Board: WROOM or WROVER? Names printed beside the pins used | | |
| Counts per lb saved for LEFT and RIGHT | | |
| HX711 readings per second (`n/s`) | | |
| Does `pin` read `LOW` or `HIGH` in front of a magnet? | | |
| Which root certificate the hosted project presents (`docs/hosted.md`) | | |
| Anything in this guide that did not match what happened | | |
