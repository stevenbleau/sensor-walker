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
user back with the same email and password, so the same sign-in works in every session. `npm run sim:delete` and `npm run check:m2` keep the saved password too (milestone 4). Only
`npm run sim:delete -- --forget-login` or deleting the file makes the next load generate a new
password (`docs/simulator.md`). After a reset the browser has to sign in again once,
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
| `web/src/lib/activity.ts`, `web/src/views/Activity.tsx` | Activity, the fourth measurement: its definitions and figures (pure), and its views (see "Activity" below) |
| `web/src/lib/tz.ts`, `periods.ts` | Days, weeks, months and hours in the walker's time zone (23 and 25 hour days), like-with-like comparison periods |
| `web/src/lib/format.ts` | Every number and date as text |
| `web/src/config.ts` | Display choices and [assumed] values: decimals, week start, recent-average days, stale-after hours |
| `web/src/data/` | The Supabase client and every query (named columns only; `token_hash` is never asked for) |
| `web/src/components/Chart.tsx` | The SVG chart: teal line, dark latest dot, grey comparison, dashed goal line, gaps left open; bars from zero for totals; the running total with its no-data hatch |
| `web/src/components/DotMatrix.tsx` | Distance by bucket as columns of dots |
| `web/src/views/` | Live, Trends (Latest, Day, Week, Month, Year, Custom), Goals, Walker |
| `web/src/lib/live.ts`, `web/src/components/LiveChart.tsx` | The Live page's rules (state of the feed, speed looking back, the walk in progress) and its rolling chart |
| `web/src/styles/app.css` | The Figma file's tokens and type styles (`docs/design-spec.md`) and every rule built on them; phone first, growing in steps to the desktop layout (see below) |
| `web/tests/` | Unit, database and browser tests, and the screenshot run (`docs/checks.md`) |

Which table feeds which view: Day by hour and goal progress from `minute_summaries`; Week, Month,
Year and Custom from `daily_summaries`; the list of walks from `walks`; `samples` on Latest and Live.
Live reads everything it shows in one call, `live_feed` (below). Activity reads `walks` for the whole
period and `daily_summaries` for the time in use.

## What leads each view: Distance, Speed or Weight

**Steven's decision of 2026-12-28: distance is the main number on every view by default, in the
style of the Telo distance screens.** He said, watching the live build: "make distance the main
number displayed by default in the same style as the figma app mockups". This overrides plan section
8's "Lead with pounds" for the default view only. Everything else in the plan still holds, including
its wording rules (no better or worse, neutral colors, gaps are gaps).

The switch (Distance, Speed, Weight, Activity, in that order) chooses what the headline card and the
chart show. Activity was added on 2026-12-29 and has its own section below; the rest of this section
is about the first three. It sits above the headline card it changes: directly under the period switch and the date row
(under the period switch on Latest, under the range fields on Custom), on every view and at every
width, also while a period is loading or has no data. The other numbers stay beside the headline as tiles.

- **In the URL.** `#/week/2026-12-21` is Distance; `?m=speed`, `?m=weight` and `?m=activity` name the others.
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
   today's column, a faint track behind. A "1 dot = …" note says what a dot stands for. One dot is
   always a round number in the list's unit: 1, 2, 2.5 or 5 times a power of ten ("0.1 mi",
   "0.25 mi", "50 ft"), never "0.08 mi". Of those, the one that puts the tallest column nearest to
   8 to 12 dots is used (`dotMatrixMinDots`, `dotMatrixMaxDots`); round numbers are up to a factor of
   two apart, so the tallest column is 7 to 13 dots. Any distance at all shows at least one dot.
   A day (or month) that has not happened yet shows empty dots only: the previous period's grey
   dots are drawn only on days that have started. The legend and the "1 dot" note stay. The line
   charts still draw the previous period in full.
2. **Total so far** (the Distance screen): the running total across the period as a teal line with
   a dark "now" dot, and the previous period's running total as a grey dashed line with open dots.
   The headline's comparison is like with like (the same days); the grey line is drawn for the whole
   previous period, as the grey series always has been, so the point under "now" is the like-with-like one.
3. **The list** ("Day by day", "Hour by hour" on Day, "Month by month" on Year), newest first: the
   bucket, its distance, the previous period's same bucket in small text, and the difference in the
   same neutral words. The whole list is in one unit (see "One unit" below). A bucket with no data says "No data"; one where the walker was used but did
   not roll says "No walking". Tapping a day lists its walks, as tapping a dot column or a chart
   point does (on a phone the walks card is scrolled into view; from 1280 wide it stays beside the list).

| View | Buckets | What is drawn |
| --- | --- | --- |
| Latest | minutes of the walk | Bars, one for each minute (unchanged) |
| Day | 23 to 25 hours | Total so far; the list shows only the hours with data |
| Week | 7 days | Dots; from a card 520 px wide inside the total so far as well: under the dots, or beside them from 640 px inside (see below) |
| Month | 28 to 31 days | Total so far |
| Year | 12 months | As Week |
| Custom range | up to 12 days or months | As Week |
| Custom range | 13 or more days or months | Total so far |

Why: dots read well up to about 12 columns (`dotMatrixMaxBuckets`); with 31 they become a grey
field on a phone, so longer periods get the running total alone. On a phone, a week shows the dots
only, as the Telo Trends card does; putting both charts in one card made the card taller than the
screen. From 768 wide both are shown. They sit side by side (the running total taking three fifths)
when the card is at least 640 px wide inside, which is the room both headings need to stay on one
line ("Total so far this week", "and the week before"): at 768, 1024 and 1440. At 1280 the card
shares the row with the goal and walks cards and is 576 px inside, so there the two charts are
stacked, each across the card.

**One unit for each list and each chart.** The list's unit is picked from its largest value, this
period and the previous one together: feet if that is under 1,000 ft, miles otherwise. Every value,
previous value and difference in the list uses it, and so do the dots, the "1 dot" note, the sentence
under the chart, and the table's Distance and Before columns. Feet are whole numbers; miles always
have two decimals ("0.07 mi", "12.40 mi"). The running total is a different and larger number, so
its chart and the table's "So far" column have one unit of their own, picked the same way from the
largest total. The walks table follows the same rule within itself, from its longest walk. The
headline card is not a list: it keeps its own rule (feet under 1,000 ft, then miles).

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
  - The goal line is the spec's 1 px dashed line in `text`. The baseline is a row of round
    `neutral-400` dots, 2.5 px (plan section 8: "a separate labeled line"). The legend's swatches
    are drawn with the same rules as the lines.
  - Each line is labeled on the chart, at its end, in Body/Small: "Goal 108 lb or under",
    "Baseline 122.5 lb". The label sits 4 px above its line, or below it, and keeps 3 px clear of
    every point, every line between points, the other lines, the other labels and the axis. If the
    end of the line is taken it steps back along the line. If the full goal label fits nowhere, the
    short one is used ("Goal 108 lb"). If nothing fits (a goal line that runs through a week of
    points on a phone), or the line is under half as long as its label (a week's goal on a year by
    month), there is no label: the legend and the Table still name the line. Never over the data.
- **The previous period** draws alongside in grey, like with like on a period in progress. Day and
  Latest have none.
- **Latest.** Weight is every second. Speed is a rolling average over 5 seconds centered on each
  second (distance in the window divided by walking seconds in the window), not the plain per-second
  speed. Why: one wheel count is about 50 mm, so a second holds 11 to 13 counts and the plain speed
  jumps in steps of about 0.1 mph from one second to the next; the line was a comb that hid real
  slowing down. Five seconds is short enough to show a pause. It is `latestSpeedWindowSeconds` in
  `web/src/config.ts`; 1 gives the plain per-second speed. Distance on Latest is one bar for each minute
  of the walk (the same rows as its table), because a per-second total is just the speed again.

## Activity: the fourth measurement (Steven, 2026-12-29)

Steven asked: "can you add another 4th main measurement which is activity? so just time of activity,
number of sessions, and data on each session". Activity is the fourth choice of the metric switch,
on every period the others have, with the same URL scheme (`?m=activity`), cards, tiles, chart and
table. Distance is still the default. There is no migration: it reads tables that were already there.

### The definitions (each kept in one place, so it can change in one place)

| Term | What it is | Where it lives |
| --- | --- | --- |
| Session | One stored walk: a row of `public.walks`. The database builds it under the plan's rules: walking with gaps under 60 seconds is one walk, a gap of 60 seconds or more starts a new one, and under 10 seconds of walking is not a walk (`walk_gap_seconds`, `min_walk_seconds` in `app_config`, `docs/database.md`). The web app has no second rule | The database. The word on screen is `sessionWord` in `web/src/config.ts`: change "session" there and every Activity view follows |
| Time of activity | The walking time: the sum of the sessions' walking seconds. So the headline of a day is exactly what its list of sessions adds up to | `web/src/lib/activity.ts` |
| Time in use | `active_seconds` of the summaries: every second the walker was in use, standing included. A second, smaller line under the headline, named "Time in use, standing included", so it is not taken for the headline | the same file |
| Number of sessions | The count of walks that started in the period | the same file |
| Which day | The walker's local day on which the session started (its time zone, 23 and 25 hour days included). A session that runs past midnight is counted whole on the day it started, as the walks list of a day has always done | the same file, `toSession` |
| Average session | Total walking seconds divided by the number of sessions (sums first, never a mean of daily averages) | the same file |

The walking time on Activity can be a little under the "walking" figure of the other three
measurements for the same period: those add every walking second of the summaries, and a few
walking seconds belong to no walk (a burst under 10 seconds). Activity counts sessions only, so its
headline always equals its list. The Live page's "This session" is the same thing since 2026-12-29
(Steven: "Yes, same rule"): the walker's current or latest stored walk ("This session" under Live).

### How times are written

A period's time of activity is hours and minutes: "1 h 12 min", "8 min", "2 h"; under a minute it is
"under 1 min" (`fmtActivityTime` in `web/src/lib/format.ts`). The headline, the tiles and the charts
stay in hours and minutes. The average and longest session use the walks list's formatting, which
keeps seconds for short ones ("45 s", "12 min").

**Each row of a day's sessions gives its length to the second**: "3 min 40 s", under a minute
"40 s", a whole minute "3 min" (`lengthText`, the same file). Rows rounded to minutes did not add up
to the headline (18 min of rows under a 20 min headline, Steven, 2026-12-29); to the second they do,
and the headline is that sum in hours and minutes.

### What each period shows

| View | Headline card | Chart | Tiles | Under them |
| --- | --- | --- | --- | --- |
| Day | Walking time, "Walking time in 5 sessions.", then "Time in use, standing included: …" | None: a day is its list | Sessions, Average session, Longest session, Distance | The day's sessions, earliest first |
| Week, Month | The same | Walking time by day, as bars from zero | Sessions, Average session, Longest session, Days with a session ("5 of 7": out of the days so far) | The sessions of the chosen day (to begin with, the latest day that has one) |
| Year | The same | Walking time by month | The same | Choosing a month opens that month, still on Activity |
| Custom range | The same; with a second range, the two times and counts side by side and nothing said about the difference | By day, or by month over about 3 months | The same | As Week or Year |
| Latest | The most recent session's length | Walking seconds in each minute of it | Distance, Average speed, Average weight, Peak weight | The upload card and "Open the day" |

**Each session** is a row with its start time (the walker's time zone), length, distance, average
speed and average weight on the walker: the figures of the walks list, with the speed added. In a
narrow card a row is two lines (the day-by-day row's pattern: the time on the left, the length, and
the other three figures in small grey text under it, with one line below saying which is which).
From a card 520 px wide inside, a row is one line under column headings. The distances of one list
share one unit, as everywhere.

**The chart** uses the app's bars. Its unit is minutes until the largest bar reaches two hours, then
hours (`activityHoursFromMinutes`). A day or month with no data from the walker has no bar and is
never a zero; one that has not started has none either; one where the walker was in use with no
session is a stub at zero. The Table button shows the same numbers: walking time, sessions, and on
a wide card the longest session and the time in use.

**Nothing recorded.** A period with no session shows one card, "No sessions recorded this week"
(or "on Mon, Dec 21", "in March 2026"), and no number at all: no time, no count, no chart. Under it,
"The walker sent no data in this period. That is a gap, not a zero.", or, when the walker was in use
with no walk long enough to count, the time it was in use.

**What is left out on purpose.** No Activity goal and no baseline; the goal card of the other
measurements is not shown on Activity. No comparison with the period before and no "more" or
"less". No "enough data" note: that is about averages of pounds, not about counts and times. No
advice and no word about whether an amount is a lot or a little (plan section 8). Only the app's
neutral colors and its one teal. Simulated data carries the same "Simulated data" chip as every page.

**Cost.** A year of Activity reads every walk of the year, a thousand rows a request (about two
requests for the simulated year). If a real walker makes that slow, a small read-only view that
counts by day is the change to make; it would need a migration.

## Sign-in messages

| Supabase answers | The page says |
| --- | --- |
| 400, code `invalid_credentials` (or 400 with no code) | "That email and password do not match an account." |
| 400, code `email_not_confirmed` | "This account's email is not confirmed yet. The walker's owner can confirm it in Supabase." |
| Anything else, or no answer | "Sign-in did not work. Check the connection and try again." |

The codes are the ones in the installed `@supabase/auth-js` (2.109). The rule is `signInMessage` in
`web/src/lib/signin.ts`.

## Published on GitHub Pages (milestone 8)

The site's address is `https://stevenbleau.github.io/sensor-walker/`: a subpath, not the root of a
domain. The build uses relative paths (`base: "./"` in `web/vite.config.ts`) and hash routes, and the
page names its own icon (`web/public/icon.svg`) so no browser asks for `/favicon.ico` at the root of
`github.io`. `web/tests/pages/01-subpath.spec.ts` serves the build under `/sensor-walker/` and reads
the server's own list of requests: every file and font found, nothing asked outside the subpath,
every hash route still there after a reload. How it is published: `README.md`.

## The Live page (Steven, 2026-12-29)

`#/live` is the main page: sign-in lands there, any address the app does not know goes there, and it
is the first item in the nav (Live, Trends, Goals, Walker) on a phone and on a desktop. It shows what
the walker is reading now and changes every second without a reload.

| On the page | Where it comes from |
| --- | --- |
| Status card, the first card | The newest reading (`walker_live`) and its age on the database's clock |
| Weight now, with left and right | The newest reading's `l` and `r`, each no lower than 0, times the display factor |
| Speed | Distance over the last 5 seconds up to the newest reading, divided by the walking seconds in them. In use and not walking: 0.0. Not in use: a dash |
| This session (always feet) | `live_feed`'s `session`: the walker's current or latest session, which is a stored walk, the same thing Activity lists (below) |
| This walk, walking time | The latest row of `walks`, while the walker is in use and that walk had walking within the walk gap (60 s) |
| Last two minutes: three charts, Distance, Speed, Weight (the order of the metric switch on Trends) | The stored samples of the last 120 seconds. Distance: the distance covered within the window. Speed: its own chart. Weight: total, left and right on one scale from zero |
| Today so far | Today's minute sums in the walker's time zone: distance, walking seconds, weight sum divided by walking seconds. A link opens Day |

The states, and what each shows:

| State | Status card: title, then sentence | Numbers |
| --- | --- | --- |
| Reading at most 5 s old, in use | "Live". "Updated just now. The walker sends a reading every second while it is awake." | Current |
| Reading at most 5 s old, not in use | "Awake, not in use". "Updated just now. Nothing is recorded until the walker is in use." | Current (a pound or less, no speed, no walk) |
| The walker said it was going to sleep | "Asleep since 2:14:05 pm". "The walker sleeps when it has not been used for a while and wakes when it is used." | Marked "Last known reading" with its time |
| Reading older than 5 s, no word of sleep | "No update for 42 seconds" (then minutes, hours). "The walker may be out of Wi-Fi range or out of power. …" | Marked "Last known reading" with its time |
| No reading ever | "Never heard from this walker", or "No live reading yet" with the last check-in when it has uploaded before | Dashes |
| The page itself cannot reach the database for over 5 s | "This page is not getting updates". "It has not reached the database for 12 seconds. It tries again every second." | Marked "Last known reading" |

**The status card (Steven, 2026-12-29: "actually keep the live card").** The status is the first
card on the page: a dot (teal while the reading is current, an open grey ring when it is not), the
title and one sentence, as in the table. It is shown once; the page header carries no status. (For a
few hours on 2026-12-29 the status was a line in the header instead; that was taken out again.)

**Nothing in the card moves from one second to the next (Steven: "the live card jitters every
second").** The cause, seen in a browser with `npm run sim:live` running: the sentence used to count
the reading's age ("Updated 0 seconds ago"). The page moves its clock on at the start of each read,
before the answer is back, so for about 50 ms in most seconds the reading on screen was one second
old and the sentence became "Updated 1 second ago", then went back. "second" and "seconds" differ
in length, so everything after the number moved each time. Now:

- While a reading is fresh (at most `liveFreshSeconds`, 5) its age is not counted: "Updated just now."
  Seconds are counted only once it is past the limit, where the count is the message ("No update for
  12 seconds").
- Every element on the Live page uses figures of one width (`font-variant-numeric: tabular-nums`, set
  on each element because the `font` shorthand resets it), so a number that changes keeps its width.
- A number stays on screen while a read is on its way: the page replaces what it holds only when an
  answer arrives, and never clears it in between.

An old number is never shown as current: the weight card's heading drops the word "now" and both the
weight card and the stats row carry "Last known reading" and the time. The charts' time axis always ends at now, so old readings slide off it; after two minutes
the card says nothing was recorded.

**This session (Steven, 2026-12-29: "also have it show distance in feet of the current session";
then, asked whether it should use the same session rule as Activity, "Yes, same rule").**

There is one meaning of "session" in the app. **A session is one stored walk**: walking with
pauses under 60 seconds is one session, a pause of 60 seconds or more ends it, and under 10 seconds
of walking is not a session (`walk_gap_seconds` and `min_walk_seconds` in `app_config`; the rule is
in the database, `docs/database.md`). Being awake, waking and going to sleep do not start or end
one. Until 2026-12-29 the Live page's session was one stretch of the walker being awake, which could
hold several walks; that meaning is gone.

The database gives the Live page the current or latest session (`live_feed`, migration
`20261229000011_live_session_rule.sql`); the page only formats it.

| When | Label | Number | Words under it |
| --- | --- | --- | --- |
| Walking, or paused for less than the walk gap since the last walking second | This session | Its distance so far, counting up each second | "since 7:11 pm" |
| The first seconds of a walk, under the minimum length | This session | That walk's own distance from its first second | "under 10 s so far" |
| The gap has passed | Last session | Its final distance | Its start and its length to the second: "7:11 pm, 3 min 40 s". When it began before today, the day and the start, without the length: "yesterday 11:55 pm" (2026-12-30: with both, the note took two lines of the tile just after midnight). The length is then in the note's full text (its `title`) and on Activity |
| Nothing recorded yet | This session | A dash | One line under the stats: "A session is 10 s or more of walking, with pauses under 60 s." |

- **Last session equals Activity.** It is the same stored walk that the Activity day list shows as
  its last row: the same start, the same distance, the same length, in the same words.
- **The first ten seconds.** A walk is not stored until it has 10 walking seconds, so strictly it
  is not a session yet. Showing nothing, or leaving the previous session's number up while someone
  walks, would be wrong on a live page. So the walk is counted from its first second and marked
  "under 10 s so far". At 10 seconds it is the stored walk, with the same start and the same
  distance, so the number never steps back. If the walking stops before 10 seconds and the gap
  passes, it was not a session, and the page goes back to "Last session" and that session's number.
- **A walker that goes quiet** (out of Wi-Fi, or asleep) is shown as "Last session" with "Last known
  reading" under the stats, as every number is. Readings that arrive late join the session they
  belong to, so a session can still grow or two can become one.
- **This session and This walk are now the same walk.** "This walk" and "Walking time" stay as they
  were (the latest stored walk while the walker is in use), so in the first 10 seconds of a walk
  they are still a dash while "This session" already counts. Whether to keep both is Steven's call.
- It is always whole feet with a thousands separator ("1,094 ft") and never becomes miles
  (`feetText` in `web/src/lib/live.ts`).
- The stats are Speed, This session, This walk, Walking time: two by two on a phone, one row when wide.
- While the numbers are old, one short line under the four stats says "Last known reading,
  7:11:43 pm." While they are current there is no line under the stats.
- **The site and the database are published separately.** The page reads the two values the new
  function adds (`walking_seconds`, `counted`). Against a database that does not have the migration
  yet, `session` still means the time awake and has no length: the page does not show it, and
  applies the same rule to the latest stored walk, which the older answer also carries
  (`sessionOf` in `web/src/lib/live.ts`). Only the first 10 seconds of a walk differ: the number
  stays on the last session until the walk is stored. An older page against the new function keeps
  working: the keys it reads are unchanged.
- The Distance chart's own number says what it covers and carries a plus sign, "+28 ft in the last
  two minutes": what these two minutes added, not the session's total. (The chart has no mark for
  the session; this number is the only place the two could be confused.) On a short walk the two numbers
  are the same feet, and without the sign they read alike (QA note, 2026-12-29). At zero there is no sign.

**The three charts (Steven, 2026-12-29: "show the three main graphs in realtime").** One card, "Last
two minutes", holds Distance, Speed and Weight in that order, each with the same axis from two
minutes ago to now, redrawn every second.

- **Distance** is the distance covered within the window: 0 at the left edge, then each recorded
  second adds its own distance. The line climbs while the walker is walking and stays level while it
  is in use and not rolling. A second's distance is the one used everywhere else (`secondPoints` in
  `web/src/lib/aggregate.ts`: the two wheels' counts added, divided by the walker's `wheel_sensors`,
  times its distance per count); the sum is `windowDistanceMm` in `web/src/lib/live.ts`. The number
  at "now" is written at the top right of the chart ("+107 ft in the last two minutes"), so it can be read without touching.
  As the window moves on, walking that is now more than two minutes old leaves the sum, so the whole
  line steps down by that much: the chart always says "in these two minutes". It is in feet; the
  unit comes from the app's usual rule (miles from 1,000 ft), which two minutes of walking does not
  reach (1,000 ft in 120 s is 5.7 mph). The axis top is never under 30 ft (`liveChartMinFt`).
- **Speed** and **Weight** are as before: speed for walking seconds only; total, left and right
  weight on one scale from zero, with the legend.

Every chart leaves a second open when there is no sample for it (the walker was not in use, or the
upload has not arrived). Lines are never joined across a gap and nothing is drawn as zero: after a
gap the distance line picks up at the level it had reached, with nothing drawn in between. Touching
or pointing at a chart reads out that second.

| Window | The three charts |
| --- | --- |
| under 768 | Stacked, each the width of the card (318 px at 390) |
| 768 to 1279 | Distance and Speed side by side (336 px each at 768), Weight across the card under them |
| 1280 and up | Three across (293 px each at 1280, 346 at 1440) |

Three across is not used under 1280 because each chart would be about 216 px wide at 768 and 1024,
which crowds the three time labels.

Wording: the page states readings and times. It gives no advice and does not say whether a number
is more or less than it ought to be. A simulated walker carries the "Simulated data" chip as on
every page, and the "A tracking prototype. Not a medical device." line is at the foot.

### How the page gets its updates, and why

**It asks once a second.** While the tab is in view the page calls one database function,
`live_feed`, every second (`web/src/views/Live.tsx`). The other choice was Supabase Realtime, which
pushes row changes to the browser over a WebSocket. Asking was chosen because:

- **It needs nothing extra to be running.** The local stack is started without the Realtime
  container (`npm run db:start`), and a hosted project needs no publication, no replication setting
  and no Realtime quota. One function that already obeys Row Level Security is all there is.
- **One answer holds everything, at one instant.** The reading, the samples, the walk, today's sums
  and the database's clock come from one snapshot. With Realtime the page would get the reading
  pushed and still have to ask for the rest.
- **Age is measured on the database's clock.** Every answer carries `server_now`. "No update for
  42 seconds" is that clock minus the time the database took the reading, so a phone with a wrong
  clock still shows the right age. Between answers the page only adds the time that has passed.
- **Stopping and starting is trivial.** When the tab is hidden the timer is cleared and nothing is
  asked. When it is shown again the page reads the whole two-minute window at once. There is no
  connection to rebuild and no missed message to recover.
- **A walker sends a reading every second anyway**, so a push would arrive once a second too. Asking
  costs at most one second of extra delay.

What it costs: 3,600 small requests an hour for each open tab (see "Live uploads: what they cost"
in `docs/firmware.md`). Each read asks only for samples newer than the last one it holds; every
15 seconds, and whenever the tab comes back, it reads the full window again so samples that arrived
late are picked up. One read runs at a time: a slow answer is never overtaken.

If many people were to watch at once, or the free-tier request numbers matter, Realtime is the
change to make. Nothing else on the page would need to change.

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
| The dot matrix can be up to 13 dots tall | One dot is a round number, so the tallest column is 7 to 13 dots; the drawing is never under 8 rows |
| The baseline line (round `neutral-400` dots) and the labels on the goal and baseline lines | Figma has a goal line only; the plan wants the baseline as a separate labeled line |
| The metric switch is a second segmented control under the date row | Steven, 2026-12-28: above the headline card it changes |
| The bottom nav is centred, with four items | The app has no Session button beside it |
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
| 1024 to 1279 | The sidebar replaces the tab bar. The headline and the four stats are one card across the page: the headline on the left half, the stats two by two on the right half, a rule between them |
| 1280 and up | That card with the four stats in one row. Under it the chart and the list, with the goal and walks cards beside them (they stay in view while the list scrolls) |

Why one card: as two cards, the headline card was stretched to the height of the stats card and was
mostly empty. As halves of one card neither is stretched around a few lines of text. In the page
they are still two elements (on a phone the stats come after the chart); from 1024 they are drawn
touching, with the inner corners square.

Charts are drawn to the width of their card and redraw when it changes. Before this, the side-by-side
arrangement started at 1024, which left the chart narrower than on a phone.

## Choices made here that Steven may want to change

All are in `web/src/config.ts`.

- Live: one read a second, a reading is current for 5 seconds, the chart covers 2 minutes, speed looks
  back 5 seconds (`livePollSeconds`, `liveFreshSeconds`, `liveWindowSeconds`, `liveSpeedWindowSeconds`).

- Activity: the word "session" (`sessionWord`); that a session is one stored walk and the time of activity is walking time
  (`web/src/lib/activity.ts`); the chart turning from minutes to hours at two hours (`activityHoursFromMinutes`).
- Distance leads every view (`defaultMetric`). Dots up to 12 buckets, about 8 to 12 dots tall, one dot a round number.
- Pounds are shown with one decimal; speed in mph with one decimal; distance in feet under 1,000 ft, then miles;
  one unit down a list, with two decimals for miles.
- The Goals page counts past goals as "5 goals" (it said "5 kept", which read as "5 met").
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
- Left and right load are shown on the Live page only. The other pages show the total (plan section 8).
- No analytics, no third-party requests: the font is bundled.
- Per-second detail exists only for the last 90 days (retention), so Latest is the only per-second view.
