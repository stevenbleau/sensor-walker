# Wiring the bench model

![Bench wiring: ESP32 in the middle, two HX711 boards with load cells on the right, one Hall sensor board on the left, 3.3 V and GND rails, USB power bank](wiring.svg)

Nothing here has been tried on a real board. Lines marked **[assumed]** are guesses to check against
the parts in your hand. Wire with the USB cable unplugged.

## 3.3 V only

Power all four small boards from the ESP32 pin marked **3V3**. Never from **VIN** or **5V**.
A board powered from 5 V sends 5 V back on its signal wire, and that can damage the ESP32.

## Every wire

Go by the name printed beside each pin on your boards, not by the pin's position in the drawing.
The drawing uses the common 30-pin DOIT DevKit V1 layout **[assumed]**.

| From | Printed name | To | Printed name on the ESP32 | GPIO |
| --- | --- | --- | --- | --- |
| HX711, LEFT back leg | VCC | 3.3 V rail | 3V3 | |
| HX711, LEFT back leg | GND | GND rail | GND | |
| HX711, LEFT back leg | DT | ESP32 | RX2 | 16 |
| HX711, LEFT back leg | SCK | ESP32 | TX2 | 17 |
| HX711, RIGHT back leg | VCC | 3.3 V rail | 3V3 | |
| HX711, RIGHT back leg | GND | GND rail | GND | |
| HX711, RIGHT back leg | DT | ESP32 | D18 | 18 |
| HX711, RIGHT back leg | SCK | ESP32 | D19 | 19 |
| Hall sensor board, LEFT front wheel | VCC | 3.3 V rail | 3V3 | |
| Hall sensor board, LEFT front wheel | GND | GND rail | GND | |
| Hall sensor board, LEFT front wheel | DO | ESP32 | D25 | 25 |
| Hall sensor board, LEFT front wheel | AO | not connected | | |
| USB power bank | USB cable | ESP32 | USB socket | |

Some boards print `G16` or `IO16` instead of `RX2`, and `G17` or `IO17` instead of `TX2` **[assumed]**.
Some HX711 boards print `DOUT` for DT and `PD_SCK` or `CLK` for SCK. Some Hall boards print `D0` or
`OUT` for DO.

The rails are the two long strips of a breadboard, or two wire splices: one joins every 3.3 V wire to
the ESP32's 3V3 pin, the other joins every ground wire to an ESP32 GND pin.

## Load cells

Each load cell has four wires. They go to the four pads **E+**, **E−**, **A−** and **A+** on its own
HX711 board. The pads **B−** and **B+** stay empty.

**Wire colors vary between makers. Check your cell's data sheet.** The most common arrangement
**[assumed]** is:

| Load cell wire | HX711 pad | Data sheet name |
| --- | --- | --- |
| Red | E+ | Excitation + |
| Black | E− | Excitation − |
| White | A− | Signal − |
| Green | A+ | Signal + |

If the two signal wires are swapped, the reading goes down when weight goes on. The `calibrate` mode
measures the direction and handles it, so no rewiring is needed. If the excitation and signal pairs
are mixed up, the reading will not follow the weight at all: fix the wiring.

## The wheel sensor

One Hall sensor board (49E with LM393) sits beside the LEFT front wheel, with 8 magnets on the wheel.
The firmware counts each time DO goes from high to low **[assumed: the board pulls DO low in front of
a magnet]**. If your board works the other way, counting still works; only the exact moment differs.
Turn the small screw on the board until its second light blinks once per magnet (see `docs/bench.md`,
troubleshooting).

Use the LEFT wheel, or change `WHEEL_SINGLE_SIDE` in `firmware/include/config.h` to `wl::RIGHT` and
wire DO to D26 instead.

## Where a second Hall sensor would go

On the RIGHT front wheel, drawn dashed: VCC to the 3.3 V rail, GND to the GND rail, DO to **D26**
(GPIO 26). Then change two settings so the distance is right:

1. `#define WHEEL_SENSORS 2` in `firmware/include/config.h`, and flash again.
2. `update public.walkers set wheel_sensors = 2 where label = '<your walker label>';` in the database
   (`docs/database.md`).

## WROVER board instead of WROOM

On a WROVER module, GPIO 16 and 17 are used inside the module. Wire the LEFT back leg HX711 to
**D32** (DT) and **D33** (SCK) instead, and change two lines in `firmware/include/config.h`:

```c
#define HX_LEFT_DT_PIN 32
#define HX_LEFT_SCK_PIN 33
```

The metal can on the module is printed with its name: `ESP32-WROOM-32` or `ESP32-WROVER`.

## Changing a pin

Every pin is one line in `firmware/include/config.h`. Avoid GPIO 6 to 11 (flash memory), 34 to 39
for SCK (input only), and 0, 2, 12 and 15 (they affect start-up).
