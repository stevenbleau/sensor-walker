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
| `web/src/components/Chart.tsx` | The SVG chart: teal line, dark latest dot, grey comparison, dashed goal line, gaps left open |
| `web/src/views/` | Trends (Latest, Day, Week, Month, Year, Custom), Goals, Walker |
| `web/src/styles/app.css` | Telo app tokens and styles; phone first, a sidebar and columns from 1024 px |
| `web/tests/` | Unit, database and browser tests, and the screenshot run (`docs/checks.md`) |

Which table feeds which view: Day by hour and goal progress from `minute_summaries`; Week, Month,
Year and Custom from `daily_summaries`; the list of walks from `walks`; `samples` on Latest only.

## Choices made here that Steven may want to change

All are in `web/src/config.ts`.

- Pounds are shown with one decimal; speed in mph with one decimal; distance in feet under 1,000 ft, then miles.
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
