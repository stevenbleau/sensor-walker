# Figma style spec for the sensor walker web app

Read by the director from Steven's Figma file "Telotherapy-App", page "Hi-fi – App", on 2026-12-28,
through the Figma connector (variables of TR-01 Trends, TR-02 Weight On Walker and GL-01 Goals; full
layout of TR-05 Distance Challenge Week; node sizes of TR-01 Trends). These are the file's own values.
Where this spec and `dev/telo-app/design/tokens.css` or the BRIEF disagree, **this spec wins** (for
example cards are radius 28, not 20). Where the look and the plan's wording or behaviour disagree, the
plan still wins. The PNG exports in `dev/telo-app/qa/report/hf-*.png` show the same screens.

## Variables

| Group | Name | Value |
| --- | --- | --- |
| Color | bg | `#F5F5F5` |
| | surface | `#FFFFFF` |
| | text | `#2B2B2B` |
| | text-muted | `#5F5F5F` |
| | neutral-100 | `#E9E9E9` |
| | neutral-200 | `#E1E1E1` |
| | neutral-400 | `#969696` |
| | divider | `#2B2B2B1A` |
| | ring-track | `#2B2B2B1F` |
| | accent | `#009AA6` |
| | accent-strong | `#008C99` |
| | accent-mist | `#C5DDE1` |
| | accent-tint | `#D9F9FB` |
| | on-dark / on-dark-muted / on-dark-faint | `#FFFFFF` / `#FFFFFFB8` / `#FFFFFF38` |
| Space | 0-5, 1, 1-5, 2, 2-5, 3, 3-5, 4, 5, 6, 14 | 2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 56 px |
| Radius | r6, r24, r28, r32, full | 6, 24, 28, 32, 999 px |
| Shadow | Elevation/Nav | `0 0 0 1px #2B2B2B0D, 0 2px 6px 0 #2B2B2B0D, 0 10px 24px -6px #2B2B2B29` |

## Type styles (all Plus Jakarta Sans)

| Style | Weight | Size / line | Tracking | Used for |
| --- | --- | --- | --- | --- |
| Title/Page | 500 | 34 / 40 | -0.68 px | Page title ("Trends") |
| Title/Card | 500 | 22 / 28 | -0.22 px | Sub-page title ("Distance"), card titles |
| Metric/LG | 700 | 48 / 48 | -1.44 px | The one headline number on a screen |
| Metric/MD | 500 | 32 / 40 | -0.64 px | A card's number when it is not the headline |
| Stat/Value | 500 | 20 / 32 | -0.40 px | Numbers in a row of stats |
| Label/LG | 500 | 17 / 24 | 0 | List row titles, the large button |
| Body/LG | 400 | 17 / 24 | 0 | The unit beside a Metric/LG or Metric/MD |
| Label/Base | 500 | 15 / 24 | 0 | Segment labels, row labels |
| Body/Base | 400 | 15 / 24 | 0 | The sentence under a number, row values |
| Label/Compact, Body/Compact | 500, 400 | 15 / 16 | 0 | Tight two-line rows (Goals) |
| Label/Small | 500 | 13 / 16 | 0 | Chips, emphasised small text |
| Body/Small | 400 | 13 / 16 | 0 | Notes, axis labels, legends |
| Overline | 400 | 13 / 16 | +0.78 px, uppercase | Card kickers |

Bold (700) appears only in Metric/LG. Nothing is smaller than 13 px.

## Page (phone, 390 wide)

- Background `bg`. Padding: 56 top, 16 left and right, 24 bottom.
- Header row 48 high; the page title sits 8 px in from the content edge.
- 16 px below the header: the segmented control. 16 px below that: the cards.
- Cards stack with an 8 px gap.
- Sub-page header (TR-05): 48 high, a 48 px round back button with a 24 px arrow, 12 px gap, title in Title/Card.

## Components

**Segmented control (period switch).** Height 44, padding 2, radius full, fill `neutral-100`. Segments
share the width equally. Label/Base, `text-muted`. The active segment is a full-height pill, fill `text`,
label `on-dark`.

**Card.** Fill `surface`, radius 28, padding 20, no border, no shadow.
- Card head: Overline on the left in `text-muted`; optional Body/Small meta on the right in `text-muted`
  ("vs last week", "1 dot = 0.1 mi"); 12 px gap between them.
- Headline card (no inner gap): head, then a value block with 8 px top padding and a 4 px gap between its
  lines: the value row (Metric/LG number and Body/LG unit, 8 px apart, baselines aligned at the bottom),
  the Body/Base sentence in `text`, then a Body/Small line in `text-muted`.
- Chart and list cards use a 12 px gap between their parts.

**Metric head (a card that is not the headline, TR-01 Speed card).** Left: Overline, then a Body/Small
line 4 px below, both `text-muted`. Right: the number in Metric/MD with its unit in Body/LG 4 px after it.
The head is 40 high; the chart starts 12 px below it.

**Dot matrix by day (TR-01 Distance card).** Seven columns spread across the card's inner width. Each
column is 24 wide; its dots are 10 px circles, 2 px apart, 8 dots tall, centred in the column. Day
letter in Body/Small, 6 px under the dots. Colors: this period `accent`; the previous period, where it
was higher, `neutral-400`; empty `neutral-100`; today's top dot `text`. 12 px above the dots, 12 px below
them to the legend. Legend: 10 px dot, 8 px gap, Body/Small label in `text-muted`, 16 px between entries.

**Line chart (TR-05 "Total so far", TR-01 Speed card).** Scale column 36 wide, Body/Small `text-muted`,
right aligned, top, middle and zero labels. Plot 160 high, 8 px from the scale. This period: `accent`
line with small filled points (7 px) and a 10 px `text` dot for now. Previous period: `neutral-400`
dashed line with open points. Goal line: 1 px dashed in `text`. Under the plot, one column per day with
two centred lines, 2 px apart: weekday in Label/Small `text`, day number in Body/Small `text-muted`.
Legend: this period a 16 by 3 px rounded `accent` bar; previous period three 4 by 3 px `neutral-400`
dashes 2 px apart; label Body/Small `text-muted`, 8 px after the swatch, 16 px between entries.

**Chip.** Fill `accent-tint`, radius full, padding 6 by 12, Label/Small in `text`.

**Rule.** 1 px, `divider`, full width of the card's content.

**Day-by-day row (TR-05).** Padding 12 top and bottom, 12 px gaps, a `divider` rule under every row but
the last. Left: the day in Label/Base, 64 wide. Middle: the value in Body/Base `text`, then 2 px below it
the previous period's value in Body/Small `text-muted`. Right: the difference, 96 wide, right aligned,
13 / 16. A day without walking: both middle lines `text-muted`, and on the right a 12 by 3 px rounded
`neutral-200` bar, 8 px, then the words in Body/Small `text-muted`.
(Figma sets "more" in Label/Small `text` and "less" in Body/Small `text-muted`. The plan allows no better
or worse, so the web app uses one style for both: Body/Small, `text`.)

**Stats row (TR-01 Walks card).** Three equal stats across (106 by 64 each): Body/Small label in
`text-muted`, the number in Stat/Value, a Body/Small line in `text-muted`; centred; thin `divider` rules
between them. Card head above, 12 px gap, one Body/Small `text-muted` line below.

**List row card (TR-05 last card).** Fill `surface`, radius 24, padding 0 by 12; content padding 12 top
and bottom; title Label/LG, 2 px below it Body/Small `text-muted`; a 16 px chevron on the right.

**Bottom nav (phone).** Fill `surface`, height 64, radius 32, padding 0 by 8, shadow Elevation/Nav. Items
are 48 px circles holding a 22 to 24 px icon; the active item is a `text` circle with an `on-dark` icon.
The dark button beside it in Figma (64 high, radius 32, padding 0 by 24, Label/LG in `on-dark`, 12 px
after a 24 px icon) is the pattern for any large dark button; the web app has no Session button.

## Not from Figma

The desktop layout, forms, the date picker, tables, and the empty, loading and error states have no
hi-fi screen with this content. Build them from the same variables, type styles and card rules, so they
read as the same product.
