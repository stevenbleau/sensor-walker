// The six views of plan section 8: Latest, Day, Week, Month, Year and Custom range.
// All numbers come from lib/aggregate.ts. This file fetches rows and lays the results out.
// Every view leads with one of three things, chosen with the metric switch and kept in the URL
// (?m=speed, ?m=weight; distance is the default, Steven 2026-12-28). The headline card and the
// chart follow the choice; the other numbers stay beside it as tiles. Weight chosen is the view
// plan section 8 describes: pounds lead, with its note, goal and baseline lines.

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Chart, Legend, type ChartLine, type ChartPoint, type Swatch } from "../components/Chart";
import { DotMatrix, type MatrixColumn } from "../components/DotMatrix";
import { GoalItem } from "../components/GoalItem";
import { Card, Chip, DataTable, EmptyState, ErrorState, Icon, Kicker, Loading, Metric, Pills, Stat, type Column, type Row } from "../components/ui";
import { config } from "../config";
import { useApp } from "../context";
import {
  fetchBaselines, fetchDaily, fetchGoals, fetchHeightChanges, fetchLatestWalk, fetchMinutes, fetchSamples, fetchWalks,
  type Baseline, type HeightChange,
} from "../data/queries";
import { navigate, useAsync, useStored, type Route } from "../hooks";
import {
  avgSpeedMmPerS, avgWeightLb, buildDayView, buildPeriodView, byWalkMinute, dateSegment, distanceMmOrGap, dotCount, dotStep, goalRange, hasData,
  neededRange, rangeTotals, rollingSpeedMmPerS, runningTotals, secondPoints, walkTotals,
  type Bucket, type DailyRow, type Goal, type PeriodView, type Totals, type WalkRow,
} from "../lib/aggregate";
import {
  bucketLabel, bucketLongLabel, differenceText, distanceDifference, distanceDifferenceIn, distanceIn, distanceListText, distanceTextIn, distanceUnitFor, durationText, fmtDate, fmtDay,
  fmtDistance, fmtDuration, fmtLb, fmtTarget, fmtMonthDay, fmtRange, fmtSpeed, fmtTime, fmtWeekday, fmtWhen, goalPhrase, minutesWords, mmPerSToMph, periodPhrase,
  periodTitle, previousLabel, previousPhrase, relativeName, speedDifference, type DistanceUnit,
} from "../lib/format";
import { inRange, overlaps, periodOf, shiftPeriod, type PeriodKind, type Range } from "../lib/periods";
import { addDays, isDate, localDate, maxDate, minDate, type DateStr } from "../lib/tz";
import { ActivityView, NO_SESSIONS } from "./Activity";

type ViewKind = "latest" | PeriodKind;
const KINDS: { value: ViewKind; label: string }[] = [
  { value: "latest", label: "Latest" }, { value: "day", label: "Day" }, { value: "week", label: "Week" },
  { value: "month", label: "Month" }, { value: "year", label: "Year" }, { value: "custom", label: "Custom" },
];
const NOTE = "Measured at the back legs. Compare it with your own past numbers.";

// ---------------------------------------------------------------- what leads the view

type Metric = "weight" | "speed" | "distance";
/** What the switch offers: the three above and Activity (?m=activity), which has its own views (views/Activity.tsx). */
type Choice = Metric | "activity";
const METRICS: { value: Choice; label: string }[] = [
  { value: "distance", label: "Distance" }, { value: "speed", label: "Speed" }, { value: "weight", label: "Weight" }, { value: "activity", label: "Activity" },
];
const DEFAULT_METRIC: Choice = config.defaultMetric;
const readMetric = (route: Route): Choice => METRICS.find((m) => m.value === route.query.get("m"))?.value ?? DEFAULT_METRIC;

/** The chosen metric, and how to keep it (and nothing else) in a link. */
interface MetricState { metric: Choice; path: string; query: string }
const MetricCtx = createContext<MetricState>({ metric: DEFAULT_METRIC, path: "/week", query: "" });
const useMetric = () => useContext(MetricCtx).metric;

/** A route with the metric carried along: "/week/2026-12-21?m=speed". Distance, the default, is left out. */
function withMetric(path: string, metric: Choice, extra = ""): string {
  const q = [extra, metric === DEFAULT_METRIC ? "" : `m=${metric}`].filter(Boolean).join("&");
  return q ? `${path}?${q}` : path;
}

const speedMph = (t: Totals): number | null => { const v = avgSpeedMmPerS(t); return v === null ? null : mmPerSToMph(v); };

/** One metric's numbers and words. Distances are plotted in one unit for the whole chart. */
interface MetricView {
  label: string;
  unit: string;
  /** The plotted number, or null for a gap. */
  value: (t: Totals) => number | null;
  /** The number as text with its unit. */
  text: (t: Totals) => string;
  /** The unrounded number behind the text (pounds, mph, millimeters). */
  raw: (t: Totals) => number | null;
  /** A plotted number as text with its unit. */
  say: (value: number) => string;
  /** What a gap is called. */
  empty: string;
  /** Follows the figure in the sentence under the chart. */
  tail: string;
  variant: "line" | "bars";
  minSpan: number;
  chartWords: string;
}

function metricView(metric: Metric, unit: DistanceUnit): MetricView {
  if (metric === "speed") {
    return {
      label: "Speed", unit: "mph", value: speedMph, raw: speedMph, text: (t) => `${fmtSpeed(avgSpeedMmPerS(t))} mph`,
      say: (v) => `${v.toFixed(config.speedDecimals)} mph`,
      empty: "no walking recorded", tail: " average speed", variant: "line", minSpan: 0.2, chartWords: "Line chart of average speed in miles per hour",
    };
  }
  if (metric === "distance") {
    return {
      label: "Distance", unit,
      value: (t) => { const mm = distanceMmOrGap(t); return mm === null ? null : distanceIn(mm, unit); },
      raw: distanceMmOrGap, text: (t) => distanceListText(t.distanceMm, unit),
      say: (v) => (unit === "ft" ? `${Math.round(v).toLocaleString("en-US")} ft` : `${v.toFixed(2)} mi`),
      empty: "no data recorded", tail: " in total", variant: "bars", minSpan: unit === "ft" ? 10 : 0.01,
      chartWords: `Bar chart of distance in ${unit === "ft" ? "feet" : "miles"}`,
    };
  }
  return {
    label: "Weight", unit: "lb", value: avgWeightLb, raw: avgWeightLb, text: (t) => `${fmtLb(avgWeightLb(t))} lb`,
    say: (v) => `${fmtLb(v)} lb`,
    empty: "no walking recorded", tail: " average", variant: "line", minSpan: 1, chartWords: "Line chart of average weight in pounds",
  };
}

/**
 * Distance, Speed, Weight, Activity: links, so the choice is in the URL and the back button undoes it.
 * It sits above the headline card it changes, directly under the period switch and the date row.
 */
function MetricSwitch() {
  const { metric, path, query } = useContext(MetricCtx);
  return (
    <Pills
      label="Headline and chart show" testId="metric-switch" value={metric}
      options={METRICS.map((m) => ({ ...m, href: "#" + withMetric(path, m.value, query) }))}
    />
  );
}

/** The sentence under the chart: this period's figure and, when there is one, the previous period's. Neutral: no more or less. */
function MetricLine({ name, mv, totals, previous }: { name: string; mv: MetricView; totals: Totals; previous?: { name: string; totals: Totals } | null }) {
  const figure = (t: Totals) => mv.text(t).replace(" ", "\u00a0");
  return (
    <p className="metric-line" data-testid="metric-line">
      {name}: <strong data-testid="metric-current" data-value={mv.raw(totals) ?? ""}>{figure(totals)}</strong>{mv.tail}.
      {previous && mv.raw(previous.totals) !== null && (
        <> {previous.name}: <strong data-testid="metric-previous" data-value={mv.raw(previous.totals) ?? ""}>{figure(previous.totals)}</strong>.</>
      )}
    </p>
  );
}

function DisplaySwitch({ display, onChange }: { display: string; onChange: (v: string) => void }) {
  return (
    <Pills
      label="Show as" size="sm" testId="display-switch" value={display === "table" ? "table" : "chart"} onChange={onChange}
      options={[{ value: "chart", label: "Chart" }, { value: "table", label: "Table" }]}
    />
  );
}

// ---------------------------------------------------------------- the headline when it is not pounds

/** Distance or speed as the one big number of a card, with the previous period's figure and the difference. */
interface Lead {
  /** Starts the kicker: "Distance this week". */
  title: string;
  figure: (t: Totals) => { value: string; unit: string };
  raw: (t: Totals) => number | null;
  has: (t: Totals) => boolean;
  /** The previous period's figure, in the unit of the headline. */
  before: (now: Totals, before: Totals) => string;
  /** Neutral: more, less or the same. Never a judgement. */
  difference: (now: Totals, before: Totals) => { text: string; same: boolean };
  testId: string;
  previousTestId: string;
}

const LEADS: Record<Exclude<Metric, "weight">, Lead> = {
  distance: {
    title: "Distance", testId: "stat-distance", previousTestId: "previous-distance",
    figure: (t) => fmtDistance(t.distanceMm), raw: distanceMmOrGap, has: hasData,
    before: (now, before) => distanceTextIn(before.distanceMm, fmtDistance(now.distanceMm).unit as DistanceUnit),
    difference: (now, before) => distanceDifference(now.distanceMm, before.distanceMm),
  },
  speed: {
    title: "Average speed", testId: "stat-speed", previousTestId: "previous-speed",
    figure: (t) => ({ value: fmtSpeed(avgSpeedMmPerS(t)), unit: "mph" }), raw: speedMph, has: (t) => t.walkingSeconds > 0,
    before: (_now, before) => `${fmtSpeed(avgSpeedMmPerS(before))} mph`,
    difference: (now, before) => speedDifference(avgSpeedMmPerS(now) ?? 0, avgSpeedMmPerS(before) ?? 0),
  },
};

/** The tiles beside the headline: the numbers of plan section 8 that are not the headline itself. */
function StatTiles({ metric, totals, enough, last }: { metric: Choice; totals: Totals; enough: boolean; last: "active" | "walking" }) {
  const { estimated, factor } = useApp();
  const avg = avgWeightLb(totals);
  const weight = (
    <Stat
      key="weight" label="Average weight" value={fmtLb(avg)} unit="lb" testId="avg-weight" raw={avg} tag={estimated ? "estimated" : undefined}
      note={!enough && totals.walkingSeconds > 0 ? `Based on only ${minutesWords(totals.walkingSeconds)} of walking` : undefined}
    />
  );
  const peak = <Stat key="peak" label="Peak weight" value={fmtLb(totals.peakLb)} unit="lb" testId="stat-peak" raw={totals.peakLb} />;
  const speed = <Stat key="speed" label="Average speed" value={fmtSpeed(avgSpeedMmPerS(totals))} unit="mph" testId="stat-speed" raw={speedMph(totals)} />;
  const distance = <Stat key="distance" label="Distance" {...fmtDistance(totals.distanceMm)} testId="stat-distance" raw={totals.distanceMm} />;
  const time = last === "active"
    ? <Stat key="time" label="Active time" {...fmtDuration(totals.activeSeconds)} testId="stat-active" raw={totals.activeSeconds} />
    : <Stat key="time" label="Walking time" {...fmtDuration(totals.walkingSeconds)} testId="stat-walking" raw={totals.walkingSeconds} />;
  const tiles = metric === "weight" ? (last === "active" ? [peak, speed, distance, time] : [speed, distance, peak, time])
    : metric === "distance" ? [weight, peak, speed, time]
    : metric === "speed" ? [weight, peak, distance, time]
    // Activity on Latest: the session's length is the headline, so the tiles are its other figures.
    : [distance, speed, weight, peak];
  return (
    <div className="stats" data-testid="stats">
      {tiles}
      {metric !== "weight" && (
        <p className="stats-note" data-testid="weight-note">
          {NOTE}{config.normalVariationLb !== null && ` Day-to-day changes of ${config.normalVariationLb} lb are normal.`}
          {estimated && <span data-testid="estimated-note"> Estimated: every weight here is the reading multiplied by this walker's display factor of {factor}.</span>}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- route

interface Target { kind: ViewKind; range: Range; compare: Range | null }

function parseRange(a: string | undefined, b: string | undefined): Range | null {
  if (!isDate(a) || !isDate(b)) return null;
  return a <= b ? { start: a, end: b } : { start: b, end: a };
}

function readRoute(route: Route, today: DateStr): Target {
  const kind = (KINDS.find((k) => k.value === route.path[0])?.value ?? "week") as ViewKind;
  if (kind === "latest") return { kind, range: periodOf("day", today), compare: null };
  if (kind === "custom") {
    const range = parseRange(route.path[1], route.path[2]) ?? { start: addDays(today, -29), end: today };
    const [b1, b2] = (route.query.get("b") ?? "").split("_");
    return { kind, range, compare: parseRange(b1, b2) };
  }
  return { kind, range: periodOf(kind, isDate(route.path[1]) ? route.path[1] : today), compare: null };
}

function hrefFor(kind: ViewKind, from: Target, today: DateStr, metric: Choice): string {
  if (kind === "latest") return "#" + withMetric("/latest", metric);
  const anchor = from.kind === "latest" || inRange(today, from.range) ? today : from.range.start;
  if (kind === "custom") {
    const r = from.kind === "latest" || from.kind === "day" ? { start: addDays(anchor, -29), end: anchor } : from.range;
    return "#" + withMetric(`/custom/${r.start}/${minDate(r.end, maxDate(today, r.start))}`, metric);
  }
  return "#" + withMetric(`/${kind}/${anchor}`, metric);
}

// ---------------------------------------------------------------- page

export function TrendsPage({ route }: { route: Route }) {
  const { walker, today } = useApp();
  const target = readRoute(route, today);
  const metric = readMetric(route);
  const others = new URLSearchParams(route.query);
  others.delete("m");
  const state: MetricState = { metric, path: "/" + route.path.join("/"), query: others.toString() };
  const goals = useAsync(() => fetchGoals(walker.id), [walker.id]);
  const baselines = useAsync(() => fetchBaselines(walker.id), [walker.id]);
  const baseline = baselines.data?.find((b) => b.is_active) ?? null;

  return (
    <MetricCtx.Provider value={state}>
    <div className="stack">
      <Pills
        label="View" testId="view-switch" value={target.kind}
        options={KINDS.map((k) => ({ ...k, href: hrefFor(k.value, target, today, metric) }))}
      />
      {target.kind === "latest" && <><MetricSwitch /><LatestView /></>}
      {target.kind !== "latest" && metric === "activity" && (
        <>
          {target.kind === "custom" ? <RangeFields range={target.range} compare={target.compare} /> : <DateNav kind={target.kind} range={target.range} />}
          <MetricSwitch />
          <ActivityView kind={target.kind} range={target.range} compareRange={target.compare} onOpenMonth={(date) => navigate(withMetric(`/month/${date}`, metric))} />
        </>
      )}
      {target.kind === "day" && metric !== "activity" && <DayView date={target.range.start} goals={goals.data ?? []} baseline={baseline} onGoalsChanged={goals.reload} />}
      {target.kind !== "latest" && target.kind !== "day" && metric !== "activity" && (
        <RangeView kind={target.kind} range={target.range} compareRange={target.compare} goals={goals.data ?? []} baseline={baseline} onGoalsChanged={goals.reload} />
      )}
    </div>
    </MetricCtx.Provider>
  );
}

// ---------------------------------------------------------------- date controls (a date picker on every chart)

function DateNav({ kind, range }: { kind: Exclude<PeriodKind, "custom">; range: Range }) {
  const { today } = useApp();
  const metric = useMetric();
  const to = (date: DateStr) => navigate(withMetric(`/${kind}/${date}`, metric));
  const go = (r: Range) => to(r.start);
  const isCurrent = inRange(today, range);
  const next = shiftPeriod(kind, range, 1);
  return (
    <div className="datenav" data-testid="date-nav">
      <button type="button" className="icon-button" aria-label={`Previous ${kind}`} onClick={() => go(shiftPeriod(kind, range, -1))}><Icon name="prev" /></button>
      <label className="datefield">
        <span className="sr-only">{kind === "day" ? "Go to date" : `Go to the ${kind} containing this date`}</span>
        <input
          type="date" data-testid="date-input" value={isCurrent ? today : range.start} max={today}
          onChange={(e) => { if (isDate(e.target.value)) to(e.target.value); }}
        />
      </label>
      <button type="button" className="icon-button" aria-label={`Next ${kind}`} disabled={next.start > today} onClick={() => go(next)}><Icon name="next" /></button>
      {!isCurrent && <button type="button" className="button button-quiet" onClick={() => to(today)}>{relativeName(kind, periodOf(kind, today), today)}</button>}
    </div>
  );
}

function RangeFields({ range, compare }: { range: Range; compare: Range | null }) {
  const { today } = useApp();
  const metric = useMetric();
  const go = (r: Range, b: Range | null) => navigate(withMetric(`/custom/${r.start}/${r.end}`, metric, b ? `b=${b.start}_${b.end}` : ""));
  const set = (which: "a" | "b", edge: "start" | "end", value: string) => {
    if (!isDate(value)) return;
    const base = which === "a" ? range : (compare as Range);
    let next = { ...base, [edge]: value };
    if (next.start > next.end) next = edge === "start" ? { start: value, end: value } : { start: value, end: value };
    if (which === "a") go(next, compare);
    else go(range, next);
  };
  const days = Math.round((Date.parse(range.end) - Date.parse(range.start)) / 86_400_000) + 1;
  const before = { start: addDays(range.start, -days), end: addDays(range.start, -1) };
  return (
    <div className="rangefields" data-testid="range-fields">
      <fieldset className="rangepair">
        <legend>Range</legend>
        <label>From<input type="date" data-testid="range-start" value={range.start} max={today} onChange={(e) => set("a", "start", e.target.value)} /></label>
        <label>To<input type="date" data-testid="range-end" value={range.end} max={today} onChange={(e) => set("a", "end", e.target.value)} /></label>
      </fieldset>
      {compare ? (
        <fieldset className="rangepair">
          <legend>Compared with</legend>
          <label>From<input type="date" data-testid="compare-start" value={compare.start} max={today} onChange={(e) => set("b", "start", e.target.value)} /></label>
          <label>To<input type="date" data-testid="compare-end" value={compare.end} max={today} onChange={(e) => set("b", "end", e.target.value)} /></label>
          <button type="button" className="button button-quiet" data-testid="compare-remove" onClick={() => go(range, null)}>Remove</button>
        </fieldset>
      ) : (
        <button type="button" className="button button-quiet" data-testid="compare-add" onClick={() => go(range, before)}>Compare with another range</button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- week, month, year, custom

interface Overlay { goals: Goal[]; baseline: Baseline | null; onGoalsChanged: () => void }

function useBaselineAverage(baseline: Baseline | null): number | null {
  const { walker, factor } = useApp();
  const rows = useAsync(
    () => (baseline ? fetchDaily(walker.id, { start: baseline.start_date, end: baseline.end_date }) : Promise.resolve([] as DailyRow[])),
    [walker.id, baseline?.id, baseline?.start_date, baseline?.end_date],
  );
  if (!baseline || !rows.data) return null;
  return avgWeightLb(rangeTotals(rows.data, { start: baseline.start_date, end: baseline.end_date }, factor));
}

function RangeView({ kind, range, compareRange, ...overlay }: { kind: "week" | "month" | "year" | "custom"; range: Range; compareRange: Range | null } & Overlay) {
  const { walker, today, enoughSeconds, factor, online } = useApp();
  const needed = neededRange(kind, range, compareRange);
  const key = needed.map((r) => `${r.start}_${r.end}`).join("|");
  const data = useAsync(async () => {
    const [daily, heights] = await Promise.all([
      Promise.all(needed.map((r) => fetchDaily(walker.id, r))).then((lists) => lists.flat()),
      fetchHeightChanges(walker.id, range, walker.time_zone),
    ]);
    return { daily, heights };
  }, [walker.id, key]);

  const view = useMemo(
    () => data.data && buildPeriodView({ kind, range, today, daily: dedupe(data.data.daily), enoughSeconds, factor, compareRange }),
    [data.data, kind, range.start, range.end, today, enoughSeconds, factor, compareRange?.start, compareRange?.end],
  );

  return (
    <>
      {kind === "custom" ? <RangeFields range={range} compare={compareRange} /> : <DateNav kind={kind} range={range} />}
      <MetricSwitch />
      {data.error ? <ErrorState error={data.error} onRetry={data.reload} offline={!online} />
        : !view || data.loading ? <Loading />
        : <PeriodBody view={view} heights={data.data?.heights ?? []} {...overlay} />}
    </>
  );
}

/** Two fetched ranges can overlap (a custom range and the one it is compared with). */
function dedupe(rows: DailyRow[]): DailyRow[] {
  const seen = new Map<string, DailyRow>();
  for (const r of rows) seen.set(r.day, r);
  return [...seen.values()];
}

// ---------------------------------------------------------------- day

function DayView({ date, ...overlay }: { date: DateStr } & Overlay) {
  const { walker, today, enoughSeconds, factor, online } = useApp();
  const data = useAsync(async () => {
    const [minutes, heights] = await Promise.all([
      fetchMinutes(walker.id, date, walker.time_zone),
      fetchHeightChanges(walker.id, periodOf("day", date), walker.time_zone),
    ]);
    return { minutes, heights };
  }, [walker.id, date]);
  const view = useMemo(
    () => data.data && buildDayView(date, walker.time_zone, data.data.minutes, today, enoughSeconds, factor),
    [data.data, date, walker.time_zone, today, enoughSeconds, factor],
  );
  return (
    <>
      <DateNav kind="day" range={periodOf("day", date)} />
      <MetricSwitch />
      {data.error ? <ErrorState error={data.error} onRetry={data.reload} offline={!online} />
        : !view || data.loading ? <Loading />
        : <PeriodBody view={view} heights={data.data?.heights ?? []} {...overlay} />}
    </>
  );
}

// ---------------------------------------------------------------- the shared layout of a period

const BY: Record<string, string> = { hour: "By hour", day: "By day", month: "By month" };

/** The second line under a chart column: the day of the month under the weekday, on a week. */
const pointSub = (view: PeriodView, b: Bucket, timeZone: string): string | undefined =>
  (b.kind === "day" && view.kind === "week" ? bucketLabel(b, timeZone) : undefined);

/** A list row's name on two lines where it has two parts ("Mon" over "Dec 21", "Dec" over "2026"). The text itself is unchanged. */
function BucketName({ name }: { name: string }) {
  const m = /^([A-Za-z]{3})(,? )(.+)$/.exec(name);
  if (!m) return <>{name}</>;
  return <><span>{m[1]}</span><span className="sr-only">{m[2]}</span><span className="bucket-name-sub">{m[3]}</span></>;
}

function pointLabel(view: PeriodView, b: Bucket, timeZone: string): string {
  if (b.kind === "day" && view.kind === "week") return fmtWeekday(b.range.start);
  if (b.kind === "day" && view.kind === "custom") return fmtMonthDay(b.range.start);
  return bucketLabel(b, timeZone);
}

function PeriodBody({ view, goals, baseline, onGoalsChanged, heights }: { view: PeriodView; heights: HeightChange[] } & Overlay) {
  const { walker, today, factor, estimated, appConfig } = useApp();
  // Activity has its own views and never reaches this layout (TrendsPage).
  const metric = useMetric() as Metric;
  const [display, setDisplay] = useStored("sw-display", "chart");
  const baselineAvg = useBaselineAverage(baseline);
  const rel = relativeName(view.kind, view.range, today);
  const phrase = periodPhrase(view.kind, view.range, today);
  const { summary, compare, buckets } = view;

  // The day whose walks are listed. Starts on the latest day with walking.
  const lastWithData = useMemo(() => [...buckets].reverse().find((b) => b.avgLb !== null)?.key ?? null, [buckets]);
  const [selected, setSelected] = useState<string | null>(view.bucketKind === "day" ? lastWithData : null);
  useEffect(() => setSelected(view.bucketKind === "day" ? lastWithData : null), [view.range.start, view.range.end, view.bucketKind, lastWithData]);
  const selectedIndex = selected === null ? -1 : buckets.findIndex((b) => b.key === selected);
  const selectedBucket = selectedIndex >= 0 ? buckets[selectedIndex] : null;

  const select = (i: number) => {
    const b = buckets[i];
    if (b.kind === "month") navigate(withMetric(`/month/${b.range.start}`, metric));
    else setSelected(b.key);
  };
  /** From the list: also bring the day's walks into view, since they can be a long way off on a phone. */
  const selectFromList = (i: number) => {
    select(i);
    if (buckets[i].kind !== "day") return;
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    window.setTimeout(() => document.querySelector("[data-testid=walks-card]")?.scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" }), 0);
  };
  const selectVerb = view.bucketKind === "month" ? "Open this month" : view.bucketKind === "day" ? "List this day's walks" : "Show this hour";

  const goalsHere = goals.filter((g) => overlaps(goalRange(g), view.range)).sort((a, b) => (a.start_date < b.start_date ? -1 : 1));

  if (!summary.hasData || summary.avgLb === null) {
    const others = compare?.source === "range" && compare.summary.avgLb !== null;
    return (
      <>
        <EmptyState title={view.future ? "This period has not started" : `No walking recorded ${phrase}`} testId="empty-period">
          {view.future
            ? "Numbers appear here once the walker has been used."
            : "Days without walking are left blank. They are never counted as zero."}
          {others && ` The range it is compared with averages ${fmtLb(compare!.summary.avgLb)} lb.`}
        </EmptyState>
        {goalsHere.length > 0 && <GoalsCard goals={goalsHere} onGoalsChanged={onGoalsChanged} />}
      </>
    );
  }

  const compareName = compare?.source === "previous" && view.kind !== "custom" && view.kind !== "day"
    ? previousLabel(view.kind, view.range, compare.summary.range, compare.partial, today)
    : compare ? fmtRange(compare.summary.range) : "";
  // One distance unit for the whole list and its chart, picked from the largest bucket of this
  // period and the previous one together: the values, the previous values, the differences, the
  // dots and what one dot stands for, the table's columns and the sentence under the chart all use
  // it. The running total is a different, larger number: its chart has one unit of its own.
  const largest = (list: Totals[]) => Math.max(0, ...list.map((t) => t.distanceMm));
  const chartUnit = distanceUnitFor(largest([...buckets, ...(compare?.buckets ?? [])].map((b) => b.totals)));
  const mv = metricView(metric, chartUnit);
  const lineMv = metricView(metric, distanceUnitFor(largest(compare ? [summary.totals, compare.summary.totals] : [summary.totals])));
  const bars = mv.variant === "bars";
  const by = BY[view.bucketKind].toLowerCase();
  const showCompareSeries = Boolean(compare && compare.buckets.some((b) => mv.value(b.totals) !== null));

  const points: ChartPoint[] = buckets.map((b, i) => {
    const cmp = compare?.buckets[i];
    return {
      key: b.key, label: pointLabel(view, b, walker.time_zone), sub: pointSub(view, b, walker.time_zone), longLabel: bucketLongLabel(b, walker.time_zone),
      value: mv.value(b.totals), seconds: b.totals.walkingSeconds, hollow: !bars && !b.enough && view.bucketKind !== "hour",
      compare: showCompareSeries ? (cmp ? mv.value(cmp.totals) : null) : undefined,
    };
  });
  const containsToday = inRange(today, view.range);
  const nowIndex = containsToday ? points.findLastIndex((p) => p.value !== null) : -1;

  // The goal line, the baseline line and the height marks are about pounds: on the weight chart only.
  const lines: ChartLine[] = [];
  const weightGoals = metric === "weight" ? goalsHere : [];
  for (const g of weightGoals) {
    const seg = dateSegment(buckets, goalRange(g));
    if (seg) lines.push({ kind: "goal", ...seg, value: g.target_lb * factor, label: `Goal ${goalPhrase(g.direction, g.target_lb * factor)}`, shortLabel: `Goal ${fmtTarget(g.target_lb * factor)} lb` });
  }
  const showBaseline = metric === "weight" && baseline !== null && baselineAvg !== null;
  if (showBaseline) lines.push({ kind: "baseline", from: 0, to: buckets.length, value: baselineAvg as number, label: `Baseline ${fmtLb(baselineAvg)} lb` });
  const markers = (metric === "weight" ? heights : []).map((h) => {
    const d = localDate(Date.parse(h.t), walker.time_zone);
    const seg = dateSegment(buckets, { start: d, end: d });
    return seg && { at: (seg.from + seg.to) / 2, label: `Height setting changed ${fmtDay(d)}` };
  }).filter((m): m is { at: number; label: string } => m !== null);

  const anyHollow = points.some((p) => p.hollow && p.value !== null);
  const anyGap = points.some((p) => p.value === null);
  const legend: { swatch: Swatch; label: string }[] = [{ swatch: bars ? "bar" : "series", label: rel ?? periodTitle(view.kind, view.range) }];
  if (nowIndex >= 0) legend.push({ swatch: bars ? "bar-now" : "now", label: "Latest" });
  if (showCompareSeries) legend.push({ swatch: bars ? "bar-compare" : "compare", label: compare!.source === "previous" ? previousSeriesName(view.kind) : fmtRange(compare!.summary.range) });
  if (lines.some((l) => l.kind === "goal")) legend.push({ swatch: "goal", label: weightGoals.length === 1 ? `Goal: ${goalPhrase(weightGoals[0].direction, weightGoals[0].target_lb * factor)}` : "Goals, for their dates" });
  if (showBaseline) legend.push({ swatch: "baseline", label: `Baseline “${baseline!.name}”: ${fmtLb(baselineAvg)} lb` });
  if (anyHollow) legend.push({ swatch: "hollow", label: `Under ${appConfig.enough_data_minutes} min of walking` });
  if (markers.length) legend.push({ swatch: "marker", label: "Height setting changed" });

  // The table follows the chosen metric: it comes first, and the other two stay on wide screens.
  const metricColumn: Record<Metric, Column> = {
    weight: { key: "avg", header: metric === "weight" ? "Average" : "Weight", numeric: true },
    speed: { key: "speed", header: "Speed", numeric: true },
    distance: { key: "distance", header: "Distance", numeric: true },
  };
  // Distance has one more column (the running total), so its extras wait for a slightly wider card.
  const wide = (c: Column): Column => ({ ...c, wideOnly: metric === "distance" ? "wider" : true });
  const walkingColumn: Column = { key: "walking", header: "Walking", numeric: true };
  const tableColumns: Column[] = [
    { key: "label", header: view.bucketKind === "hour" ? "Hour" : view.bucketKind === "day" ? "Day" : "Month" },
    metricColumn[metric],
    ...(showCompareSeries ? [{ key: "compare", header: compare!.source === "previous" ? "Before" : "Other", numeric: true }] : []),
    // The running total's text alternative. With it, the walking time waits for a wider card.
    ...(metric === "distance" ? [{ key: "running", header: "So far", numeric: true }, { ...walkingColumn, wideOnly: true }] : [walkingColumn]),
    ...(metric === "weight" ? [] : [wide(metricColumn.weight)]),
    wide({ key: "peak", header: "Peak", numeric: true }),
    ...(metric === "speed" ? [] : [wide(metricColumn.speed)]),
    ...(metric === "distance" ? [] : [wide(metricColumn.distance)]),
  ];
  const none = (text: string) => <span className="muted">{text}</span>;
  const tableRunning = runningTotals(buckets, today, Date.now());
  const tableRunningUnit = distanceUnitFor(Math.max(0, ...tableRunning.map((r) => r.totalMm ?? 0)));
  const rows: Row[] = buckets.map((b, i) => {
    const cmp = compare?.buckets[i];
    const mph = speedMph(b.totals);
    const mm = distanceMmOrGap(b.totals);
    return {
      key: b.key,
      highlight: i === nowIndex,
      selected: b.key === selected,
      onSelect: view.bucketKind === "hour" ? undefined : () => select(i),
      selectLabel: `${bucketLongLabel(b, walker.time_zone)}. ${selectVerb}.`,
      cells: {
        label: bucketLongLabel(b, walker.time_zone),
        avg: b.avgLb === null ? (metric === "weight" ? none("No walking") : "") : <span data-value={b.avgLb}>{fmtLb(b.avgLb)} lb</span>,
        compare: !cmp || mv.value(cmp.totals) === null ? none("–") : mv.text(cmp.totals),
        walking: b.totals.walkingSeconds ? durationText(b.totals.walkingSeconds) : "",
        peak: b.totals.peakLb === null ? "" : `${fmtLb(b.totals.peakLb)} lb`,
        speed: mph === null ? (metric === "speed" ? none("No walking") : "") : <span data-value={mph}>{fmtSpeed(avgSpeedMmPerS(b.totals))} mph</span>,
        distance: metric === "distance"
          ? (mm === null ? (b.range.start > today ? "" : none("No data")) : b.totals.walkingSeconds === 0 ? none("No walking") : <span data-value={mm}>{distanceListText(mm, chartUnit)}</span>)
          : b.totals.distanceMm ? distanceListText(b.totals.distanceMm, chartUnit) : "",
        running: tableRunning[i].totalMm === null ? "" : <span data-value={tableRunning[i].totalMm as number} data-nodata={tableRunning[i].noData ? "true" : undefined}>{distanceListText(tableRunning[i].totalMm as number, tableRunningUnit)}</span>,
      },
    };
  });
  const tableWords = metric === "weight" ? "Average weight" : metric === "speed" ? "Average speed" : "Distance";
  const metricLine = (
    <MetricLine
      name={compare?.source === "range" ? fmtRange(summary.range) : rel ?? periodTitle(view.kind, view.range)} mv={lineMv} totals={summary.totals}
      previous={compare && { name: compareName, totals: compare.summary.totals }}
    />
  );

  const sideBySide = compare?.source === "range";

  // ---- Distance: dots by bucket (up to 12 buckets), the running total, and the list.
  const isDistance = metric === "distance";
  const useMatrix = isDistance && buckets.length <= config.dotMatrixMaxBuckets;
  const nowMs = Date.now();
  const running = isDistance ? runningTotals(buckets, today, nowMs) : [];
  const runningBefore = isDistance && showCompareSeries ? runningTotals(compare!.buckets, today, nowMs) : null;
  const totalUnit = distanceUnitFor(Math.max(0, ...running.map((r) => r.totalMm ?? 0), ...(runningBefore ?? []).map((r) => r.totalMm ?? 0)));
  const totalSay = (v: number) => (totalUnit === "ft" ? `${Math.round(v).toLocaleString("en-US")} ft` : `${v.toFixed(v < 10 ? 2 : 1)} mi`);
  const totalPoints: ChartPoint[] = running.map((r, i) => {
    const b = buckets[i];
    const before = runningBefore?.[i]?.totalMm ?? null;
    const value = r.totalMm === null ? null : distanceIn(r.totalMm, totalUnit);
    return {
      key: b.key, label: pointLabel(view, b, walker.time_zone), sub: pointSub(view, b, walker.time_zone), longLabel: bucketLongLabel(b, walker.time_zone),
      value, seconds: b.totals.walkingSeconds, noData: r.noData,
      compare: runningBefore ? (before === null ? null : distanceIn(before, totalUnit)) : undefined,
      say: value === null ? "not yet" : r.noData ? `no data, the total stays at ${totalSay(value)}` : `${totalSay(value)} so far`,
    };
  });
  const totalNow = containsToday ? totalPoints.findLastIndex((p) => p.value !== null) : -1;
  const started = (i: number) => running[i]?.totalMm !== null;
  const anyNoData = running.some((r) => r.noData);
  const seriesName = rel ?? periodTitle(view.kind, view.range);
  const beforeSeries = compare ? (compare.source === "previous" ? previousSeriesName(view.kind) : fmtRange(compare.summary.range)) : "";

  // A bucket that has not happened yet shows empty dots only: nothing of the previous period is drawn on it.
  const drawn = buckets.flatMap((b, i) => (started(i) ? [b, ...(showCompareSeries && compare!.buckets[i] ? [compare!.buckets[i]] : [])] : []));
  const bucketMax = Math.max(0, ...drawn.map((b) => distanceIn(b.totals.distanceMm, chartUnit)));
  const step = dotStep(bucketMax, chartUnit === "ft" ? 1 : 0.01, config.dotMatrixMinDots, config.dotMatrixMaxDots);
  const todayIndex = buckets.findIndex((b) => inRange(today, b.range));
  const columns: MatrixColumn[] = useMatrix ? buckets.map((b, i) => {
    const cmp = showCompareSeries && started(i) ? compare!.buckets[i] : undefined;
    const value = started(i) ? mv.value(b.totals) : null;
    const before = cmp ? mv.value(cmp.totals) : null;
    return {
      key: b.key, label: pointLabel(view, b, walker.time_zone), longLabel: bucketLongLabel(b, walker.time_zone),
      value, dots: dotCount(value, step), noData: started(i) && value === null,
      compare: showCompareSeries ? before : undefined, compareDots: showCompareSeries ? dotCount(before, step) : undefined,
      say: !started(i) ? "not yet" : value === null ? "no data" : b.totals.walkingSeconds === 0 ? "no walking" : mv.say(value),
    };
  }) : [];
  const stepText = `${Number(step.toPrecision(6)).toLocaleString("en-US")} ${chartUnit}`;
  const matrixLegend: { swatch: Swatch; label: string }[] = [{ swatch: "dot", label: seriesName }];
  if (showCompareSeries) matrixLegend.push({ swatch: "dot-compare", label: `${beforeSeries}, where higher` });
  if (todayIndex >= 0 && (columns[todayIndex]?.dots ?? 0) > 0) matrixLegend.push({ swatch: "now", label: view.bucketKind === "month" ? "This month" : "Today" });
  if (anyNoData) matrixLegend.push({ swatch: "nodata", label: "No data" });
  const totalLegend: { swatch: Swatch; label: string }[] = [{ swatch: "series", label: seriesName }];
  if (totalNow >= 0) totalLegend.push({ swatch: "now", label: "Now" });
  if (runningBefore) totalLegend.push({ swatch: "compare-dashed", label: beforeSeries });
  // Hours with nothing recorded are the rule, not the exception: they are not shaded.
  const shade = view.bucketKind !== "hour";
  if (anyNoData && shade) totalLegend.push({ swatch: "nodata", label: "No data" });

  const lead = metric === "weight" ? null : LEADS[metric];
  const beforeWords = !compare ? "" : sideBySide ? "" : view.kind === "week" || view.kind === "month" || view.kind === "year"
    ? previousPhrase(view.kind, view.range, compare.partial, today) : "the period before";
  const leadKicker = lead && (sideBySide ? `${lead.title}, side by side` : view.kind === "custom" || (view.kind === "week" && !rel) ? `${lead.title}, ${fmtRange(view.range)}` : `${lead.title} ${phrase}`);

  return (
    <div className="period" data-testid="period" data-kind={view.kind} data-metric={metric} data-start={view.range.start} data-end={view.range.end}>
      {lead && (
        <Card className="hero" testId="hero" label={lead.title}>
          <Kicker aside={rel ? fmtRange(summary.range, false) : undefined}>{leadKicker}</Kicker>
          {sideBySide ? (
            <div className="sidebyside" data-testid="side-by-side">
              <div>
                <p className="side-label">{fmtRange(summary.range)}</p>
                <Metric {...lead.figure(summary.totals)} size="lg" testId={lead.testId} raw={lead.raw(summary.totals)} />
              </div>
              <div>
                <p className="side-label">{fmtRange(compare.summary.range)}</p>
                {lead.has(compare.summary.totals)
                  ? <Metric {...lead.figure(compare.summary.totals)} size="lg" testId={lead.previousTestId} raw={lead.raw(compare.summary.totals)} />
                  : <p className="side-empty" data-testid="compare-empty">{metric === "distance" ? "No data recorded" : "No walking recorded"}</p>}
              </div>
            </div>
          ) : (
            <>
              <Metric {...lead.figure(summary.totals)} size="xl" testId={lead.testId} raw={lead.raw(summary.totals)} />
              {compare && lead.has(compare.summary.totals) && (
                <p className="hero-line" data-testid="previous-line">
                  {compareName}: <strong data-testid={lead.previousTestId} data-value={lead.raw(compare.summary.totals) ?? ""}>{lead.before(summary.totals, compare.summary.totals).replace(" ", "\u00a0")}</strong>
                </p>
              )}
              {view.kind === "day" && <p className="hero-line">Over {durationText(summary.totals.walkingSeconds)} of walking.</p>}
            </>
          )}
          {compare && lead.has(compare.summary.totals) && (() => {
            const diff = lead.difference(summary.totals, compare.summary.totals);
            return (
              <p className="hero-diff" data-testid="difference">
                {sideBySide ? (diff.same ? "The same in both ranges." : `${diff.text} in the first range.`)
                  : diff.same ? `The same as ${beforeWords}.` : `${diff.text} than ${beforeWords}.`}
              </p>
            );
          })()}
        </Card>
      )}
      {!lead && <Card className="hero" testId="hero" label="Average weight">
        <Kicker aside={rel ? fmtRange(summary.range, false) : undefined}>{sideBySide ? "Average weight, side by side" : `Average ${rel ? rel.toLowerCase() : periodTitle(view.kind, view.range)}`}</Kicker>
        {sideBySide ? (
          <div className="sidebyside" data-testid="side-by-side">
            <div>
              <p className="side-label">{fmtRange(summary.range)}</p>
              <Metric value={fmtLb(summary.avgLb)} unit="lb" size="lg" testId="avg-weight" raw={summary.avgLb} tag={estimated ? "estimated" : undefined} />
              {!summary.enough && <FewNote seconds={summary.totals.walkingSeconds} />}
            </div>
            <div>
              <p className="side-label">{fmtRange(compare.summary.range)}</p>
              {compare.summary.avgLb === null
                ? <p className="side-empty" data-testid="compare-empty">No walking recorded</p>
                : <Metric value={fmtLb(compare.summary.avgLb)} unit="lb" size="lg" testId="compare-avg" raw={compare.summary.avgLb} tag={estimated ? "estimated" : undefined} />}
              {compare.summary.avgLb !== null && !compare.summary.enough && <FewNote seconds={compare.summary.totals.walkingSeconds} />}
            </div>
          </div>
        ) : (
          <>
            <Metric value={fmtLb(summary.avgLb)} unit="lb" size="xl" testId="avg-weight" raw={summary.avgLb} tag={estimated ? "estimated" : undefined} />
            {!summary.enough && <FewNote seconds={summary.totals.walkingSeconds} />}
            {compare && compare.summary.avgLb !== null && (
              <p className="hero-line" data-testid="previous-line">
                {compareName}: <strong data-testid="previous-avg" data-value={compare.summary.avgLb}>{fmtLb(compare.summary.avgLb)}{"\u00a0"}lb</strong>
                {!compare.summary.enough && <span className="muted"> (only {minutesWords(compare.summary.totals.walkingSeconds)} of walking)</span>}
              </p>
            )}
          </>
        )}
        {compare && compare.summary.avgLb !== null && (
          <p className="hero-diff" data-testid="difference">{differenceText(summary.avgLb, compare.summary.avgLb)} {sideBySide ? "in the first range" : `than ${compare.partial ? "the same days before" : "the period before"}`}.</p>
        )}
        {estimated && <p className="hero-diff" data-testid="estimated-note">Estimated: every weight here is the reading multiplied by this walker's display factor of {factor}.</p>}
        <p className="hero-note">{NOTE}{config.normalVariationLb !== null && ` Day-to-day changes of ${config.normalVariationLb} lb are normal.`}</p>
      </Card>}

      <Card className="chart-card" testId="chart-card">
        <Kicker aside={<DisplaySwitch display={display} onChange={setDisplay} />}>{`${mv.label} ${by}`}</Kicker>
        {display === "table" ? (
          <>
            <DataTable testId="data-table" caption={`${tableWords} ${by}, ${periodTitle(view.kind, view.range)}`} columns={tableColumns} rows={rows} />
            {metric === "weight" && metricLine}
            <dl className="reference" data-testid="reference">
              {weightGoals.map((g) => <div key={g.id}><dt>Goal, {fmtRange(goalRange(g), false)}</dt><dd>{goalPhrase(g.direction, g.target_lb * factor)}</dd></div>)}
              {showBaseline && <div><dt>Baseline “{baseline!.name}”</dt><dd>{fmtLb(baselineAvg)} lb</dd></div>}
              {markers.map((m) => <div key={m.at}><dt>{m.label}</dt><dd>Pounds before and after may not compare</dd></div>)}
            </dl>
          </>
        ) : isDistance ? (
          <>
            <div className={useMatrix ? "visuals visuals-two" : "visuals"}>
              {useMatrix && (
                <div className="visual" data-testid="matrix-block">
                  <p className="visual-head"><span>Each {view.bucketKind}</span><span data-testid="dot-note">1 dot = {stepText}</span></p>
                  <DotMatrix
                    columns={columns} nowIndex={todayIndex >= 0 ? todayIndex : null} selectedIndex={selectedIndex >= 0 ? selectedIndex : null}
                    onSelect={select} selectVerb={selectVerb} unit={chartUnit} step={step}
                    ariaLabel={`Dot chart of distance ${by}, ${periodTitle(view.kind, view.range)}. One dot is ${stepText}. The Table button shows the same numbers as a table.`}
                  />
                  <Legend items={matrixLegend} />
                </div>
              )}
              <div className="visual visual-total" data-testid="total-block">
                <p className="visual-head"><span>Total so far{rel ? ` ${rel.toLowerCase()}` : ""}</span>{runningBefore && <span>and {beforeSeries.replace(/^The /, "the ")}</span>}</p>
                <Chart
                  testId="total-chart" points={totalPoints} nowIndex={totalNow >= 0 ? totalNow : null} fromZero compareDashed shadeNoData={shade}
                  selectedIndex={selectedIndex >= 0 ? selectedIndex : null} onSelect={select} selectVerb={selectVerb}
                  unit={totalUnit} minSpan={totalUnit === "ft" ? 10 : 0.01} format={totalSay} emptyText="not yet"
                  ariaLabel={`Line chart of the running total of distance ${by}, ${periodTitle(view.kind, view.range)}, in ${totalUnit === "ft" ? "feet" : "miles"}. The Table button shows the same numbers as a table.`}
                />
                <Legend items={totalLegend} />
              </div>
            </div>
            <p className="readout" data-testid="readout" aria-live="polite">
              {selectedBucket
                ? <>{bucketLongLabel(selectedBucket, walker.time_zone)}: {mv.value(selectedBucket.totals) === null ? "no data" : selectedBucket.totals.walkingSeconds === 0 ? "no walking" : <><strong>{distanceListText(selectedBucket.totals.distanceMm, chartUnit)}</strong> over {durationText(selectedBucket.totals.walkingSeconds)} of walking</>}</>
                : view.bucketKind === "month" ? "Select a month to open it." : `Select ${view.bucketKind === "hour" ? "an hour" : "a day"} to read its number.`}
            </p>
          </>
        ) : (
          <>
            <Chart
              points={points} lines={lines} markers={markers} nowIndex={nowIndex >= 0 ? nowIndex : null}
              selectedIndex={selectedIndex >= 0 ? selectedIndex : null} onSelect={select} selectVerb={selectVerb}
              variant={mv.variant} unit={mv.unit} minSpan={mv.minSpan} emptyText={mv.empty} format={mv.say}
              ariaLabel={`${mv.chartWords} ${by}, ${periodTitle(view.kind, view.range)}. The Table button shows the same numbers as a table.`}
            />
            {metric === "weight" && metricLine}
            <p className="readout" data-testid="readout" aria-live="polite">
              {selectedBucket
                ? <>{bucketLongLabel(selectedBucket, walker.time_zone)}: {mv.value(selectedBucket.totals) === null ? mv.empty : <><strong>{mv.text(selectedBucket.totals)}</strong>{selectedBucket.totals.walkingSeconds > 0 && ` over ${durationText(selectedBucket.totals.walkingSeconds)} of walking`}</>}</>
                : view.bucketKind === "month" ? "Select a month to open it." : `Select a ${bars ? "bar" : "point"} to read its number.`}
            </p>
            <Legend items={legend} />
          </>
        )}
        {isDistance
          ? (anyNoData || (display === "table" && anyGap)) && <p className="footnote" data-testid="gap-note">{view.bucketKind === "hour" ? "The line stays level through hours" : `${display === "table" ? "" : "Shaded: "}${view.bucketKind === "day" ? "Days" : "Months"}`} with no data from the walker. They are gaps, not zero, and add nothing to the total.</p>
          : anyGap && <p className="footnote" data-testid="gap-note">Gaps are times with no walking recorded. They are not zero.</p>}
      </Card>

      <StatTiles metric={metric} totals={summary.totals} enough={summary.enough} last="active" />

      {isDistance && (
        <Card className="list-card" testId="bucket-list" unit={chartUnit}>
          <Kicker aside={showCompareSeries ? `with ${beforeSeries.replace(/^The /, "the ")}` : undefined}>{LIST_TITLE[view.bucketKind]}</Kicker>
          <ul className="bucket-rows">
            {buckets.map((b, i) => ({ b, i })).filter(({ b, i }) => started(i) && (view.bucketKind !== "hour" || hasData(b.totals))).reverse().map(({ b, i }) => {
              const cmp = showCompareSeries ? compare!.buckets[i] : undefined;
              const state = !hasData(b.totals) ? "no-data" : b.totals.walkingSeconds === 0 ? "no-walking" : "data";
              const both = state !== "no-data" && cmp && hasData(cmp.totals);
              const name = bucketLongLabel(b, walker.time_zone);
              return (
                <li key={b.key} className={`bucket-row ${b.key === selected ? "is-selected" : ""} ${i === todayIndex ? "is-now" : ""}`} data-key={b.key} data-state={state}>
                  <div className="bucket-name">
                    {view.bucketKind === "hour" ? name
                      : <button type="button" className="row-button" aria-pressed={b.key === selected} aria-label={`${name}. ${selectVerb}.`} onClick={() => selectFromList(i)}><BucketName name={name} /></button>}
                  </div>
                  <div className="bucket-main">
                    {state === "no-data" ? <span className="bucket-value bucket-none">No data</span>
                      : state === "no-walking" ? <span className="bucket-value bucket-none">No walking</span>
                      : <span className="bucket-value" data-value={b.totals.distanceMm}>{distanceListText(b.totals.distanceMm, chartUnit)}</span>}
                    {cmp && <span className="bucket-before" data-value={hasData(cmp.totals) ? cmp.totals.distanceMm : ""}>{cmp.kind === "day" ? fmtMonthDay(cmp.range.start) : bucketLongLabel(cmp, walker.time_zone)} · {hasData(cmp.totals) ? distanceListText(cmp.totals.distanceMm, chartUnit) : "no data"}</span>}
                  </div>
                  <div className="bucket-diff">{both ? distanceDifferenceIn(b.totals.distanceMm, cmp.totals.distanceMm, chartUnit).text.replace("The same", "the same") : <span className="bucket-dash" aria-hidden="true" />}</div>
                </li>
              );
            })}
          </ul>
          {view.bucketKind === "hour" && <p className="footnote">Hours that are not listed had no data from the walker.</p>}
        </Card>
      )}

      <div className="side">
        {goalsHere.length > 0 && <GoalsCard goals={goalsHere} onGoalsChanged={onGoalsChanged} />}
        {view.bucketKind === "day" && selectedBucket && <WalksCard date={selectedBucket.range.start} />}
        {view.bucketKind === "hour" && <WalksCard date={view.range.start} />}
      </div>
    </div>
  );
}

const previousSeriesName = (kind: PeriodKind) => (kind === "week" ? "The week before" : kind === "month" ? "The month before" : "The year before");
const LIST_TITLE: Record<string, string> = { hour: "Hour by hour", day: "Day by day", month: "Month by month" };

function FewNote({ seconds }: { seconds: number }) {
  return <p className="few" data-testid="few-note"><Chip>Based on only {minutesWords(seconds)} of walking</Chip></p>;
}

function GoalsCard({ goals, onGoalsChanged }: { goals: Goal[]; onGoalsChanged: () => void }) {
  return (
    <Card testId="goals-card">
      <Kicker aside={<a className="link" href="#/goals">All goals</a>}>{goals.length === 1 ? "Goal" : "Goals in this period"}</Kicker>
      <div className="goal-list">
        {goals.map((g) => <GoalItem key={g.id} goal={g} onRecorded={onGoalsChanged} compact />)}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- walks of a day

export function WalksCard({ date }: { date: DateStr }) {
  const { walker, factor } = useApp();
  const walks = useAsync(() => fetchWalks(walker.id, date, walker.time_zone), [walker.id, date]);
  return (
    <Card testId="walks-card">
      <Kicker aside={walks.data ? `${walks.data.length} ${walks.data.length === 1 ? "walk" : "walks"}` : undefined}>{`Walks · ${fmtDay(date)}`}</Kicker>
      {walks.error && <p className="muted" role="alert">The walks for this day did not load. <button type="button" className="link" onClick={walks.reload}>Try again</button></p>}
      {walks.loading && !walks.data && <p className="muted">Loading walks…</p>}
      {walks.data && walks.data.length === 0 && <p className="muted" data-testid="no-walks">No walks on this day.</p>}
      {walks.data && walks.data.length > 0 && (
        <DataTable
          testId="walks-table" caption={`Walks on ${fmtDay(date)}`}
          columns={[{ key: "start", header: "Start" }, { key: "length", header: "Length", numeric: true }, { key: "distance", header: "Distance", numeric: true }, { key: "avg", header: "Average", numeric: true }]}
          rows={walks.data.map((w) => walkRow(w, walker.time_zone, factor, distanceUnitFor(Math.max(0, ...walks.data!.map((x) => Number(x.distance_mm))))))}
        />
      )}
    </Card>
  );
}

/** One row of the walks table. The table has one distance unit, picked from its longest walk. */
function walkRow(w: WalkRow, timeZone: string, factor: number, unit: DistanceUnit): Row {
  const t = walkTotals(w, factor);
  return {
    key: String(w.id),
    cells: {
      start: fmtTime(Date.parse(w.started_at), timeZone),
      length: durationText(t.walkingSeconds),
      distance: <span data-value={t.distanceMm}>{distanceListText(t.distanceMm, unit)}</span>,
      avg: <span data-value={avgWeightLb(t) ?? ""}>{fmtLb(avgWeightLb(t))} lb</span>,
    },
  };
}

// ---------------------------------------------------------------- latest walk, every second

function LatestView() {
  const { walker, today, factor, estimated, appConfig, online } = useApp();
  const choice = useMetric();
  // Activity: the most recent walk as a session. Its length leads; the chart is its walking time minute by minute.
  const activity = choice === "activity";
  const metric: Metric = activity ? "distance" : choice;
  const word = config.sessionWord.one;
  const [display, setDisplay] = useStored("sw-display", "chart");
  const data = useAsync(async () => {
    const walk = await fetchLatestWalk(walker.id);
    const samples = walk ? await fetchSamples(walker.id, walk.started_at, walk.ended_at) : [];
    return { walk, samples };
  }, [walker.id, walker.last_seen_at]);

  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} offline={!online} />;
  if (!data.data) return <Loading />;
  const { walk, samples } = data.data;
  const upload: ReactNode = (
    <Card testId="upload-card">
      <Kicker>Last upload</Kicker>
      <p className="upload" data-testid="last-upload" data-value={walker.last_seen_at ?? ""}>
        {walker.last_seen_at ? fmtWhen(Date.parse(walker.last_seen_at), walker.time_zone, today) : "The walker has not checked in yet"}
      </p>
      <p className="muted">The walker uploads every 5 minutes while in use and checks in once an hour when idle.</p>
    </Card>
  );
  if (!walk) {
    return (
      <>
        <EmptyState title={activity ? `${NO_SESSIONS} yet` : "No walks recorded yet"} testId="empty-latest">The most recent {activity ? word : "walk"} appears here after the walker's first upload.</EmptyState>
        {upload}
      </>
    );
  }

  const t = walkTotals(walk, factor);
  const startMs = Date.parse(walk.started_at);
  const date = localDate(startMs, walker.time_zone);
  const pts = secondPoints(samples, appConfig.moving_window_seconds, walker.distance_per_count_mm, factor, walker.wheel_sensors === 1 ? 1 : 2);
  const spanSeconds = Math.max(1, Math.round((Date.parse(walk.ended_at) - startMs) / 1000) + 1);
  const minutes = byWalkMinute(pts, date);
  const tick = (s: number) => ({ at: s, label: fmtTime(startMs + s * 1000, walker.time_zone) });
  const secondTicks = spanSeconds > 90 ? [tick(0), tick(Math.floor(spanSeconds / 2)), tick(spanSeconds - 1)] : [tick(0), tick(spanSeconds - 1)];
  const xOf = (tMs: number) => (tMs - startMs) / 1000 + 0.5;

  // Speed: a short rolling window (config.latestSpeedWindowSeconds), sums first. Distance: by minute, as bars.
  const window = config.latestSpeedWindowSeconds;
  const speeds = metric === "speed" ? rollingSpeedMmPerS(pts, window) : [];
  // One distance unit for the minutes of the walk, in the chart and in the table, whatever leads.
  const minuteUnit = distanceUnitFor(Math.max(0, ...minutes.map((b) => b.totals.distanceMm)));
  const mv = metricView(metric, minuteUnit);
  const lineMv = metricView(metric, distanceUnitFor(t.distanceMm));
  const wide = (c: Column): Column => ({ ...c, wideOnly: true });
  const col: Record<Metric, Column> = {
    weight: { key: "avg", header: metric === "weight" ? "Average" : "Weight", numeric: true },
    speed: { key: "speed", header: "Speed", numeric: true },
    distance: { key: "distance", header: "Distance", numeric: true },
  };
  const walking: Column = { key: "walking", header: "Walking", numeric: true };
  const minuteColumns: Column[] = [
    { key: "label", header: "Minute" },
    ...(activity ? [walking, col.distance, col.speed, wide(col.weight)]
      : metric === "weight" ? [col.weight, walking, col.distance, wide(col.speed)]
      : metric === "speed" ? [col.speed, walking, col.distance, wide(col.weight)]
      : [col.distance, walking, col.speed, wide(col.weight)]),
  ];
  const metricLine = <MetricLine name="This walk" mv={lineMv} totals={t} />;

  return (
    <div className="period" data-testid="period" data-kind="latest" data-metric={choice}>
      <Card className="hero" testId="hero" label={activity ? `Most recent ${word}` : "Most recent walk"}>
        <Kicker aside={fmtWhen(startMs, walker.time_zone, today)}>{activity ? `Activity, most recent ${word}` : metric === "weight" ? "Most recent walk" : `${LEADS[metric].title}, most recent walk`}</Kicker>
        {activity ? (
          <>
            <Metric {...fmtDuration(t.walkingSeconds)} size="xl" testId="activity-time" raw={t.walkingSeconds} />
            <p className="hero-line">Walking time in this {word}.</p>
          </>
        ) : metric === "weight" ? (
          <>
            <Metric value={fmtLb(avgWeightLb(t))} unit="lb" size="xl" testId="avg-weight" raw={avgWeightLb(t)} tag={estimated ? "estimated" : undefined} />
            <p className="hero-line">Average weight over {durationText(t.walkingSeconds)} of walking.</p>
            <p className="hero-note">{NOTE}</p>
          </>
        ) : (
          <>
            <Metric {...LEADS[metric].figure(t)} size="xl" testId={LEADS[metric].testId} raw={LEADS[metric].raw(t)} />
            <p className="hero-line">Over {durationText(t.walkingSeconds)} of walking.</p>
          </>
        )}
      </Card>


      <Card className="chart-card" testId="chart-card">
        <Kicker aside={pts.length > 0 && <DisplaySwitch display={display} onChange={setDisplay} />}>
          {pts.length === 0 ? "Every second"
            : activity ? "Walking time by minute"
            : display === "table" || metric === "distance" ? `${mv.label} by minute`
            : metric === "speed" ? `Speed, ${window}-second average` : "Weight every second"}
        </Kicker>
        {pts.length === 0 ? (
          <p className="muted" data-testid="no-seconds">
            Second-by-second readings are kept for {appConfig.sample_retention_days} days. This walk is older than that, so only its totals are shown.
          </p>
        ) : display === "table" ? (
          <>
            <DataTable
              testId="data-table" caption={activity ? `The most recent ${word}, walking time minute by minute` : `The most recent walk, ${mv.label.toLowerCase()} minute by minute`}
              columns={minuteColumns}
              rows={minutes.map((b) => {
                const mph = speedMph(b.totals);
                return {
                  key: b.key,
                  cells: {
                    label: bucketLongLabel(b, walker.time_zone),
                    avg: b.avgLb === null ? <span className="muted">No walking</span> : <span data-value={b.avgLb}>{fmtLb(b.avgLb)} lb</span>,
                    walking: durationText(b.totals.walkingSeconds),
                    speed: mph === null ? <span className="muted">No walking</span> : <span data-value={mph}>{fmtSpeed(avgSpeedMmPerS(b.totals))} mph</span>,
                    distance: <span data-value={b.totals.distanceMm}>{distanceListText(b.totals.distanceMm, minuteUnit)}</span>,
                  },
                };
              })}
            />
            {metric === "weight" && metricLine}
          </>
        ) : activity ? (
          <>
            <Chart
              variant="bars" unit="s" minSpan={10} emptyText="no walking recorded" format={(v) => `${Math.round(v)} s of walking`}
              points={minutes.map((b) => ({ key: b.key, label: bucketLabel(b, walker.time_zone), longLabel: bucketLongLabel(b, walker.time_zone), value: b.totals.walkingSeconds }))}
              ariaLabel={`Bar chart of walking seconds in each minute of the most recent ${word}. The Table button shows the same numbers as a table.`}
            />
            <Legend items={[{ swatch: "bar", label: `Walking seconds in each minute of the ${word}` }]} />
          </>
        ) : metric === "distance" ? (
          <>
            <Chart
              variant="bars" unit={mv.unit} minSpan={mv.minSpan} emptyText={mv.empty} format={mv.say}
              points={minutes.map((b) => ({ key: b.key, label: bucketLabel(b, walker.time_zone), longLabel: bucketLongLabel(b, walker.time_zone), value: mv.value(b.totals) }))}
              ariaLabel={`${mv.chartWords} for each minute of the most recent walk. The Table button shows the same numbers as a table.`}
            />
            <Legend items={[{ swatch: "bar", label: "Distance in each minute of the walk" }]} />
          </>
        ) : (
          <>
            <Chart
              dense span={spanSeconds} ticks={secondTicks} unit={mv.unit} minSpan={mv.minSpan} format={mv.say}
              points={pts.map((p, i) => ({
                key: String(p.tMs), label: "", longLabel: "", x: xOf(p.tMs),
                value: metric === "speed" ? (speeds[i] === null ? null : mmPerSToMph(speeds[i] as number)) : p.weightLb,
              }))}
              ariaLabel={metric === "speed"
                ? `Line chart of speed in miles per hour along the most recent walk, averaged over ${window} seconds. The Table button shows it minute by minute.`
                : "Line chart of weight in pounds for every second of the most recent walk. The Table button shows it minute by minute."}
            />
            {metric === "weight" && metricLine}
            <Legend items={[{ swatch: "series", label: metric === "speed" ? `Speed, averaged over ${window} seconds` : "Weight on the back legs, each second" }]} />
            <p className="footnote">{metric === "speed" ? "Gaps are seconds without walking. They are not zero." : "Gaps are seconds with no reading. They are not zero."}</p>
          </>
        )}
      </Card>

      <StatTiles metric={choice} totals={t} enough last="walking" />

      <div className="side">
        {upload}
        {/* The Figma list row card: a title over a small line, with a chevron. The whole row is the link. */}
        <Card className="row-card" testId="latest-day-card">
          <h2 className="sr-only">Same day</h2>
          <a className="row-link" href={"#" + withMetric(`/day/${date}`, choice)}>
            <span className="row-text">
              <span className="row-title">Open the day</span>
              <span className="row-sub">This {activity ? word : "walk"} started {fmtDate(date)} at {fmtTime(startMs, walker.time_zone)}.</span>
            </span>
            <Icon name="next" />
          </a>
        </Card>
      </div>
    </div>
  );
}
