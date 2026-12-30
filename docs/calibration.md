# Calibration

What to calibrate, when, and where each number is kept. The serial steps themselves are in
`docs/bench.md`, step 4.

**Nothing on this page has been done on hardware.** It is written from the plan (section 6) and the
`calibrate` firmware's code. Numbers marked `[assumed]` are guesses. Steven runs every step and
writes the results in the sheet at the end; nobody else reports a hardware result.

**Not a medical device.** Pounds here are measured at the two back legs only and are less than the
load on the whole walker (plan section 12). Compare them with this walker's own past numbers.

## What there is to calibrate

| What | When | How | Where the result is kept |
| --- | --- | --- | --- |
| Each load cell's factor (counts per lb) | Once, on the bench, before mounting. Again if a cell or its HX711 board is replaced | `calibrate`, menu 1 and 2 | The ESP32's flash. It stays when you flash another mode |
| Zero | By itself: at boot, and after 60 still seconds within 2 lb of empty. By hand: the Zero button in the app | Nothing to do. Keep weight off the walker while it starts | The ESP32's flash; every zero is an event with the old and new values |
| Reference check | After mounting, then monthly | `calibrate`, menu 4, with 20 lb hung on each grip | Written down by you (sheet below) |
| Distance per count | Once the sensor and magnets are on the walker | `calibrate`, menu 3, over a measured 10 m | The database: `walkers.distance_per_count_mm` |
| Weight display factor | Only if Steven supplies a value from a bathroom scale test | By hand in the database | `walkers.weight_display_factor`, 1.0 by default; other values show as "estimated" |

## 1. Load cells, on the bench

Flash `calibrate` and follow `docs/bench.md` step 4 for the left cell (menu 1), then the right (menu 2).

- Use a known weight of 25 lb or more `[assumed: heavier is better, up to what sits safely on a 20 mm button]`,
  placed directly on the cell, centered and still.
- Check the result the same day in `bench` mode: put a weight between 45 and 110 lb on the cell for
  10 minutes. It should stay steady and return close to 0 when removed (milestone 6).
- Before calibration the firmware uses a rough default of 5700 counts per lb `[assumed]` and `bench`
  says "NOT calibrated".
- Menu 5 forgets both factors, if a calibration went wrong.

## 2. Reference check, on the walker

**First: Steven load tests each modified leg well beyond normal use, before anyone leans on the
walker (milestone 7). Software cannot check that.**

1. Walker on a level floor, nothing touching it. `calibrate`, menu 4: it zeroes, then prints both
   legs once a second.
2. Hang 20 lb at a marked spot on the left grip. Wait for the number to settle. Write down the left
   and right back leg readings.
3. The same on the right grip.

**The back leg will read less than 20 lb.** The front leg carries a share. That is expected. The
first readings are this walker's reference.

Monthly: repeat at the same marked spots and compare with the recorded reference, not with 20. A
difference over about 1 lb is worth looking into: a loose plug, a cell that has shifted, a changed
height setting.

A change to the walker's height setting changes how load is shared between the legs, so earlier
pounds may not be comparable. Record it when it happens (`walkers.height_setting`; the database
logs the change as an event) and run the reference check again.

## 3. Distance per count

One count is about 50 mm with 8 magnets on a 5 inch wheel; the real value comes from a walk.

1. Mark two lines exactly 10 m apart on a hard, level floor.
2. `calibrate`, menu 3. Front wheels on the first line, Enter.
3. Walk straight to the second line without lifting the walker, Enter.
4. It prints the millimeters per count and a line of SQL. Run that line in the Supabase dashboard's
   SQL editor, with your walker's label:

```sql
update public.walkers set distance_per_count_mm = <the number printed> where label = '<your walker label>';
```

Do it two or three times; the numbers should agree within a few percent `[assumed]`. Distance
already recorded is not recalculated by this change `[assumed: summaries keep the distance they were
built with until their samples are rebuilt]`, so do it before the days that matter.

The wheel sensor cannot tell forward from backward, and distance is not counted while the walker is
lifted off its wheels (plan section 4).

## 4. Repeatability: the "normal variation" note

Same person, same route, three times (milestone 7). The average weights should be within about 10%
of each other. The spread goes into `normalVariationLb` in `web/src/config.ts`; until then the app
shows no such note.

## Results sheet

Only Steven fills this in.

| What | Result | Date |
| --- | --- | --- |
| LEFT counts per lb, and the weight used | | |
| RIGHT counts per lb, and the weight used | | |
| Reference: 20 lb on the LEFT grip, back legs read (left / right) | | |
| Reference: 20 lb on the RIGHT grip, back legs read (left / right) | | |
| Height setting at the time | | |
| 10 m walk: counts, and millimeters per count (each try) | | |
| `distance_per_count_mm` set in the database | | |
| Three repeat walks: average weight of each | | |

Monthly reference checks:

| Date | LEFT grip (left / right) | RIGHT grip (left / right) | Difference from the reference |
| --- | --- | --- | --- |
| | | | |
