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

Sign in with the local user. Its email and generated password are in `simulator/.local/login.json`
(git-ignored, written by `npm run sim:year`). There is no sign-up page: logins are made by the owner.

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
| `web/src/components/Chart.tsx` | The SVG chart: teal line, dark latest dot, grey comparison, dashed goal line, gaps left open; bars from zero for totals |
| `web/src/views/` | Trends (Latest, Day, Week, Month, Year, Custom), Goals, Walker |
| `web/src/styles/app.css` | Telo app tokens and styles; phone first, growing in steps to the desktop layout (see below) |
| `web/tests/` | Unit, database and browser tests, and the screenshot run (`docs/checks.md`) |

Which table feeds which view: Day by hour and goal progress from `minute_summaries`; Week, Month,
Year and Custom from `daily_summaries`; the list of walks from `walks`; `samples` on Latest only.

## The chart's metric switch: Weight, Speed, Distance

Added after milestone 3 at Steven's request. The plan lists speed and distance as numbers only; the
chart of every view (Latest, Day, Week, Month, Year, Custom range and the two-range comparison) can
now plot them too. One chart per view; the switch at the top of the chart card changes what it plots.
Weight is the default and stays the headline card whatever the chart shows.

- **In the URL.** `#/week/2026-12-21?m=speed` or `?m=distance`; weight is left out. The three choices
  are links, so a reload keeps the choice, the back button undoes it, and it follows you across the
  view switch, the date arrows and the custom range fields. Anything else in `m` means weight.
- **Speed** is a line in mph: each bucket's distance divided by its walking seconds, both summed over
  the bucket first (never the mean of smaller averages). No walking means no point: a gap.
- **Distance** is bars from zero: the total of each bucket. The whole chart uses one unit, picked by the
  app's existing rule from its largest bar (feet under 1,000 ft, miles from there). A bucket where the
  walker was used but did not roll is 0, drawn as a short stub. A bucket with no data at all has no bar.
- **The previous period** draws alongside in the same unit (grey line, or grey bars beside the teal
  ones), like with like on a period in progress, exactly as for weight. Day and Latest have none, as
  for weight.
- **The sentence under the chart** gives this period's figure and the previous period's, for example
  "This week: 1.6 mph average speed. Same days last week (Mon to Wed): 1.5 mph." For distance the two
  figures share one unit, picked from the larger of them, so it can be miles under a chart of hours in
  feet. It says nothing about more or less, and nothing is colored by direction.
- **The goal line, the baseline line and height-change marks** are about pounds. They are drawn on
  Weight only. The goal card beside the chart stays.
- **The Table alternative** follows the switch: the chosen metric is the first number column, and the
  other two (and the peak) appear when the card is at least 620 px wide.
- **Latest.** Weight is still every second. Speed is a rolling average over 5 seconds centered on each
  second (distance in the window divided by walking seconds in the window), not the plain per-second
  speed. Why: one wheel count is about 50 mm, so a second holds 11 to 13 counts and the plain speed
  jumps in steps of about 0.1 mph from one second to the next; the line was a comb that hid real
  slowing down. Five seconds is short enough to show a pause. It is `latestSpeedWindowSeconds` in
  `web/src/config.ts`; 1 gives the plain per-second speed. Distance on Latest is one bar for each minute
  of the walk (the same rows as its table), because a per-second total is just the speed again.

## How the layout grows with the window

| Window | Layout |
| --- | --- |
| under 600 | Phone: one column, floating tab bar, stats two by two |
| 600 to 767 | The same column, wider (up to 880) |
| 768 to 1023 | Stats in one row of four; goal and walks cards side by side; Goals and Walker in two columns |
| 1024 to 1279 | The sidebar replaces the tab bar; the content keeps the 768 arrangement |
| 1280 and up | The chart with the goal and walks cards beside it; stats beside the headline card |

Charts are drawn to the width of their card and redraw when it changes. Before this, the side-by-side
arrangement started at 1024, which left the chart narrower than on a phone.

## Choices made here that Steven may want to change

All are in `web/src/config.ts`.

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
