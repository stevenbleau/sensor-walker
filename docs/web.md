# Web app (milestone 3)

The web app from plan section 8, running against the local Supabase stack and the simulator's year
of data. Vite, React, TypeScript and `@supabase/supabase-js`. Nothing is deployed.

## Run it locally

```
npm install
npm run db:start      # the local Supabase stack (Docker must be running)
npm run sim:year      # the simulated year and the local login (skip if check:m3 has just run)
npm run web:dev       # writes the local settings file, then serves http://localhost:5173
```

Sign in with the local user, `simulated-user@example.test`. Its generated password is in
`simulator/.local/login.json` (git-ignored, written by `npm run sim:year`). The login is stable:
while that file exists, a database reset, `npm run sim:year` and `npm run check:m3` all bring the
user back with the same email and password, so the same sign-in works in every session. Only
`npm run sim:delete` (which `npm run check:m2` ends with) or deleting the file makes the next load
generate a new password (`docs/simulator.md`). After a reset the browser has to sign in again once,
because the old session belonged to the user that was wiped. There is no sign-up page: logins are
made by the owner.

`npm run web:dev` first runs `npm run web:env`, which asks the running stack for its address and its
public key and writes them to the git-ignored local settings file in `web/`. `web/.env.example` shows
the two names with placeholders. Only the public key ever goes there (plan section 9).

`npm run web:build` type-checks and builds to `web/dist/`. The build uses relative paths and hash
routes (`#/week/2026-12-21`), so it works under any subpath, such as a GitHub Pages project site, and
a reload keeps the page. The browser tests serve the build under `/sensor-walker/` to prove it.

When finished: `npm run db:stop`.

## What is where

| Path | What |
| --- | --- |
| `web/src/lib/aggregate.ts` | The one aggregation module every view uses. It adds sums and walking seconds first and divides last (plan section 5). Also goal progress. |
| `web/src/lib/tz.ts`, `periods.ts` | Days, weeks, months and hours in the walker's time zone (23 and 25 hour days), like-with-like comparison periods |
| `web/src/lib/format.ts` | Every number and date as text |
| `web/src/config.ts` | Display choices and [assumed] values: decimals, week start, recent-average days, stale-after hours |
| `web/src/data/` | The Supabase client and every query (named columns only; `token_hash` is never asked for) |
| `web/src/components/Chart.tsx` | The SVG chart: teal line, dark latest dot, grey comparison, dashed goal line, gaps left open; bars from zero for totals; the running total with its no-data hatch |
| `web/src/components/DotMatrix.tsx` | Distance by bucket as columns of dots |
| `web/src/views/` | Trends (Latest, Day, Week, Month, Year, Custom), Goals, Walker |
| `web/src/styles/app.css` | The Figma file's tokens and type styles (`docs/design-spec.md`) and every rule built on them; phone first, growing in steps to the desktop layout (see below) |
| `web/tests/` | Unit, database and browser tests, and the screenshot run (`docs/checks.md`) |

Which table feeds which view: Day by hour and goal progress from `minute_summaries`; Week, Month,
Year and Custom from `daily_summaries`; the list of walks from `walks`; `samples` on Latest only.

## What leads each view: Distance, Speed or Weight

**Steven's decision of 2026-12-28: distance is the main number on every view by default, in the
style of the Telo distance screens.** He said, watching the live build: "make distance the main
number displayed by default in the same style as the figma app mockups". This overrides plan section
8's "Lead with pounds" for the default view only. Everything else in the plan still holds, including
its wording rules (no better or worse, neutral colors, gaps are gaps).

The switch at the top of the chart card (Distance, Speed, Weight, in that order) chooses what the
headline card and the chart show. The other numbers stay beside the headline as tiles.

- **In the URL.** `#/week/2026-12-21` is Distance; `?m=speed` and `?m=weight` name the other two.
  The choices are links, so a reload keeps the choice, the back button undoes it, and it follows you
  across the view switch, the date arrows and the custom range fields. Anything else in `m` means
  Distance. The default is `defaultMetric` in `web/src/config.ts`.
- **The headline card** is the same pattern for all three: a small uppercase kicker ("Distance this
  week"), one big number with a light unit, one plain sentence, the dates on the right.
  - Distance: the total, in feet under 1,000 ft and in miles from there. Then the previous period
    over the same days, in the headline's unit ("Same days last week (Mon to Wed): 0.78 mi"). Then
    the difference as small grey text ("0.32 mi more than the same days last week."). The words are
    only "more", "less" and "the same". Telo's "You passed last week", "ahead" and "lead" are not
    used, and nothing is colored or made bold by direction.
  - Speed: the same card with the average speed in mph (distance / walking seconds, sums first).
  - Weight: exactly the card from before this change: pounds lead, a percentage only as small
    secondary text, and the note "Measured at the back legs. Compare it with your own past numbers."
  - The headline number is the same size on all three and at every window width: Metric/LG, 48 / 48
    bold, with its unit in Body/LG (see "The look" below).
- **The tiles.** With Distance leading: average weight, peak weight, average speed, active time.
  With Speed leading: average weight, peak weight, distance, active time. The "Measured at the back
  legs…" note sits under the tiles, by the weight, and so does the "based on only 4 minutes of
  walking" note and the "estimated" label when they apply. With Weight leading the tiles are what
  they were: peak weight, average speed, distance, active time.
- **Latest.** The headline is the most recent walk's distance, with average weight, peak weight,
  average speed and walking time beside it.
- **Goals stay weight-only.** The goal line, the baseline line and height-change marks are drawn on
  the Weight chart only. The goal card beside the chart stays whatever leads. The Goals page is unchanged.

### The distance visuals, and which view uses which

Three pieces, all from the Telo screens (`hf-tr-01-trends`, `hf-tr-05-distance-challenge-week`):

1. **Dots by bucket** (the Trends card): one column of dots for each day or month. Teal for this
   period, grey for the previous period's same bucket where it was higher, a dark dot on top of
   today's column, a faint track behind. A "1 dot = …" note says what a dot stands for. The dot size
   is picked so the tallest column is 8 to 12 dots (round steps: 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 times
   a power of ten; `dotMatrixMaxDots`). Any distance at all shows at least one dot.
2. **Total so far** (the Distance screen): the running total across the period as a teal line with
   a dark "now" dot, and the previous period's running total as a grey dashed line with open dots.
   The headline's comparison is like with like (the same days); the grey line is drawn for the whole
   previous period, as the grey series always has been, so the point under "now" is the like-with-like one.
3. **The list** ("Day by day", "Hour by hour" on Day, "Month by month" on Year), newest first: the
   bucket, its distance, the previous period's same bucket in small text, and the difference in the
   same neutral words. A bucket with no data says "No data"; one where the walker was used but did
   not roll says "No walking". Tapping a day lists its walks, as tapping a dot column or a chart
   point does (on a phone the walks card is scrolled into view; from 1280 wide it stays beside the list).

| View | Buckets | What is drawn |
| --- | --- | --- |
| Latest | minutes of the walk | Bars, one for each minute (unchanged) |
| Day | 23 to 25 hours | Total so far; the list shows only the hours with data |
| Week | 7 days | Dots; from a card 520 px wide inside (windows of 768 and up) the total so far beside them |
| Month | 28 to 31 days | Total so far |
| Year | 12 months | Dots; from 768 the total so far beside them |
| Custom range | up to 12 days or months | As Week |
| Custom range | 13 or more days or months | Total so far |

Why: dots read well up to about 12 columns (`dotMatrixMaxBuckets`); with 31 they become a grey
field on a phone, so longer periods get the running total alone. On a phone, a week shows the dots
only, as the Telo Trends card does; putting both charts in one card made the card taller than the
screen. From 768 wide there is room for both side by side, so both are shown.

**Gaps stay gaps.** A bucket with no data from the walker adds nothing to the running total: the
line stays level across it, there is no dot on it, and it is shaded with a hatch (legend: "No
data"). In the dots it has no track and the same hatch. It is never drawn or listed as zero. Buckets
that have not started (later this week, a later hour today) have no total at all: the line stops at
"now". On Day, idle hours are the rule, so they are not shaded there; the line just stays level,
and the footnote says so.

**The Table alternative** is there for every chart. For Distance its columns are the bucket, its
distance, the previous period's, and "So far" (the running total); walking time, weight, peak and
speed appear when the card is at least 620 px wide. For Speed and Weight it is what it was.

### Speed and Weight charts (unchanged)

- **Speed** is a line in mph: each bucket's distance divided by its walking seconds, both summed over
  the bucket first (never the mean of smaller averages). No walking means no point: a gap.
- **Weight** is the line from milestone 3, with the goal, baseline and height marks, and the
  sentence under it ("This week: 106.5 lb average. …").
- **The previous period** draws alongside in grey, like with like on a period in progress. Day and
  Latest have none.
- **Latest.** Weight is every second. Speed is a rolling average over 5 seconds centered on each
  second (distance in the window divided by walking seconds in the window), not the plain per-second
  speed. Why: one wheel count is about 50 mm, so a second holds 11 to 13 counts and the plain speed
  jumps in steps of about 0.1 mph from one second to the next; the line was a comb that hid real
  slowing down. Five seconds is short enough to show a pause. It is `latestSpeedWindowSeconds` in
  `web/src/config.ts`; 1 gives the plain per-second speed. Distance on Latest is one bar for each minute
  of the walk (the same rows as its table), because a per-second total is just the speed again.

## The look: Steven's Figma file

**Decision (Steven, 2026-12-28): the web app's styling matches his Figma file "Telotherapy-App", page
"Hi-fi – App", as closely as possible.** The director read the file through the Figma connector and
wrote down its variables, type styles and component measurements. That spec is the source of truth
for the look:

- the director's copy: `dev/agents/state/telotherapy-prototype/figma-style-spec.md`
- this repository's copy: `docs/design-spec.md`

Where the spec disagrees with `dev/telo-app/design/tokens.css` or the BRIEF (for example cards are
radius 28, not 20), the spec wins. The plan still wins on wording and behaviour.

How it is applied:

- `web/src/styles/app.css` names every variable of the spec in `:root` (colors, the space scale,
  radii, the nav shadow, one `--type-…` for each type style with its `--track-…`). Rules use only
  those: outside `:root` there is no literal font size, line height, weight, letter spacing, radius,
  gap, padding or margin. `web/tests/unit/tokens.test.ts` fails if one is added.
- The chart and dot matrix sizes (160 px plot, 36 px scale column, 7 and 10 px points, 10 px dots
  2 px apart, two-line day labels) are constants at the top of `Chart.tsx` and `DotMatrix.tsx`.
- `web/tests/e2e/11-figma-style.spec.ts` reads computed styles on the Week view at 390 wide and
  checks them against the spec, and checks that every text on every view is one of the 14 type styles.

Where the app differs from Figma, and why:

| Difference | Why |
| --- | --- |
| "more" and "less" in one style (Body/Small, `text`) | Written in the spec: the plan allows no better or worse |
| Day labels are "Mon", not "M"; list rows say "Mon" over "Dec 21", not "Sat 14" | The plan's wording is kept. The list's two lines are the same text, "Mon, Dec 21" |
| The view switch has six choices; on a phone its segments are as wide as their labels plus an equal share, not equal | Six equal segments leave "Custom" touching the ends of its pill. The metric switch and Chart / Table are equal-width |
| A date row (arrows, date field) between the view switch and the cards | Plan section 8: a date picker on every chart. 8 px under the switch, then 16 px to the cards |
| Four stats, two by two on a phone, each unit beside its number | The app has four numbers with two-word labels; "2 h 39" over "min" reads badly stacked |
| The dot matrix can be 9 to 12 dots tall | The dot size is picked so the tallest column is 8 to 12 dots (`dotMatrixMaxDots`); it is never under 8 |
| The bottom nav is centred, with three items | The app has no Session button beside it |
| The walker's name and the "Simulated data" chip sit at the right of the header | The plan needs both; the header stays 48 high |
| Latest: "Same day" is a heading for screen readers only | That card became the Figma list row (title, small line, chevron), which has no overline |
| A day with nothing to compare shows the 12 by 3 px bar alone on the right | Figma repeats "Rest day" there; the app says "No data" once, in the middle |

Not in Figma, built from the same tokens, type styles and card rules: the desktop layout and
sidebar, sign-in, forms and inputs (white, radius full, a 1 px `text-muted` edge so the field is
visible at 3 to 1), the date picker, tables, the Goals and Walker pages, bars on Latest, the hatch for
no data, and the empty, loading, error and offline states. Insets inside a card (messages, the recent
average) use radius 6, the one small radius in the file.

Accessibility: `text-muted` is 5.3 to 1 on `neutral-100`, 5.9 to 1 on `bg` and 6.4 to 1 on white.
Every control is at least 44 px high to tap (a segment is 44 high; the pill drawn inside is 40). The
nav's icon links carry their names (`aria-label`) and a `title`. Focus rings are unchanged.

## How the layout grows with the window

| Window | Layout |
| --- | --- |
| under 600 | Phone: one column, floating icon nav, stats two by two |
| 600 to 767 | The same column, wider (up to 880) |
| 768 to 1023 | Stats in one row of four; goal and walks cards side by side; Goals and Walker in two columns |
| 1024 to 1279 | The sidebar replaces the tab bar; the content keeps the 768 arrangement |
| 1280 and up | The chart and the list with the goal and walks cards beside them (they stay in view while the list scrolls); stats beside the headline card |

Charts are drawn to the width of their card and redraw when it changes. Before this, the side-by-side
arrangement started at 1024, which left the chart narrower than on a phone.

## Choices made here that Steven may want to change

All are in `web/src/config.ts`.

- Distance leads every view (`defaultMetric`). Dots up to 12 buckets, at most 12 dots tall.
- Pounds are shown with one decimal; speed in mph with one decimal; distance in feet under 1,000 ft, then miles.
- The Latest speed chart averages over 5 seconds (see above).
- Weeks run Monday to Sunday.
- The "recent average" beside the goal input is the last 14 days.
- A goal's result is worked out by the database once, the first time someone opens the app after the
  goal's last day, and then kept (see `docs/database.md`). Data that uploads later does not change it.
- When `weight_display_factor` is not 1.0, goal targets are compared with the multiplied (estimated) pounds.

## Not built yet

- The "normal variation" note (plan section 5): its size comes from the repeatability test in
  milestone 7. `normalVariationLb` in the config is empty and nothing is shown.
- Sign-up, password reset, and linking a login to a walker: the owner does these by hand (plan section 9).
- Changing the walker's settings (label, time zone, height setting) from the app.
- Height-change markers on charts are coded but the simulated year has no height change, so they are
  not covered by a browser test.
- Left and right load are stored but not shown (plan section 8).
- Deployment to GitHub Pages (milestone 8). No analytics, no third-party requests: the font is bundled.
- Per-second detail exists only for the last 90 days (retention), so Latest is the only per-second view.
