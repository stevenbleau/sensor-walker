// The six views of plan section 8: Latest, Day, Week, Month, Year and Custom range.
// All numbers come from lib/aggregate.ts. This file fetches rows and lays the results out.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Chart, Legend, type ChartLine, type ChartPoint, type Swatch } from "../components/Chart";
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
  avgSpeedMmPerS, avgWeightLb, buildDayView, buildPeriodView, byWalkMinute, dateSegment, goalRange, neededRange,
  rangeTotals, secondPoints, walkTotals,
  type Bucket, type DailyRow, type Goal, type PeriodView, type Totals, type WalkRow,
} from "../lib/aggregate";
import {
  bucketLabel, bucketLongLabel, differenceText, distanceText, durationText, fmtDate, fmtDay, fmtDistance, fmtDuration, fmtLb,
  fmtMonthDay, fmtRange, fmtSpeed, fmtTime, fmtWeekday, fmtWhen, goalPhrase, minutesWords, mmPerSToMph, periodPhrase,
  periodTitle, previousLabel, relativeName,
} from "../lib/format";
import { inRange, overlaps, periodOf, shiftPeriod, type PeriodKind, type Range } from "../lib/periods";
import { addDays, isDate, localDate, maxDate, minDate, type DateStr } from "../lib/tz";

type ViewKind = "latest" | PeriodKind;
const KINDS: { value: ViewKind; label: string }[] = [
  { value: "latest", label: "Latest" }, { value: "day", label: "Day" }, { value: "week", label: "Week" },
  { value: "month", label: "Month" }, { value: "year", label: "Year" }, { value: "custom", label: "Custom" },
];
const NOTE = "Measured at the back legs. Compare it with your own past numbers.";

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

function hrefFor(kind: ViewKind, from: Target, today: DateStr): string {
  if (kind === "latest") return "#/latest";
  const anchor = from.kind === "latest" || inRange(today, from.range) ? today : from.range.start;
  if (kind === "custom") {
    const r = from.kind === "latest" || from.kind === "day" ? { start: addDays(anchor, -29), end: anchor } : from.range;
    return `#/custom/${r.start}/${minDate(r.end, maxDate(today, r.start))}`;
  }
  return `#/${kind}/${anchor}`;
}

// ---------------------------------------------------------------- page

export function TrendsPage({ route }: { route: Route }) {
  const { walker, today } = useApp();
  const target = readRoute(route, today);
  const goals = useAsync(() => fetchGoals(walker.id), [walker.id]);
  const baselines = useAsync(() => fetchBaselines(walker.id), [walker.id]);
  const baseline = baselines.data?.find((b) => b.is_active) ?? null;

  return (
    <div className="stack">
      <Pills
        label="View" testId="view-switch" value={target.kind}
        options={KINDS.map((k) => ({ ...k, href: hrefFor(k.value, target, today) }))}
      />
      {target.kind === "latest" && <LatestView />}
      {target.kind === "day" && <DayView date={target.range.start} goals={goals.data ?? []} baseline={baseline} onGoalsChanged={goals.reload} />}
      {target.kind !== "latest" && target.kind !== "day" && (
        <RangeView kind={target.kind} range={target.range} compareRange={target.compare} goals={goals.data ?? []} baseline={baseline} onGoalsChanged={goals.reload} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- date controls (a date picker on every chart)

function DateNav({ kind, range }: { kind: Exclude<PeriodKind, "custom">; range: Range }) {
  const { today } = useApp();
  const go = (r: Range) => navigate(`/${kind}/${r.start}`);
  const isCurrent = inRange(today, range);
  const next = shiftPeriod(kind, range, 1);
  return (
    <div className="datenav" data-testid="date-nav">
      <button type="button" className="icon-button" aria-label={`Previous ${kind}`} onClick={() => go(shiftPeriod(kind, range, -1))}><Icon name="prev" /></button>
      <label className="datefield">
        <span className="sr-only">{kind === "day" ? "Go to date" : `Go to the ${kind} containing this date`}</span>
        <input
          type="date" data-testid="date-input" value={isCurrent ? today : range.start} max={today}
          onChange={(e) => { if (isDate(e.target.value)) navigate(`/${kind}/${e.target.value}`); }}
        />
      </label>
      <button type="button" className="icon-button" aria-label={`Next ${kind}`} disabled={next.start > today} onClick={() => go(next)}><Icon name="next" /></button>
      {!isCurrent && <button type="button" className="button button-quiet" onClick={() => navigate(`/${kind}/${today}`)}>{relativeName(kind, periodOf(kind, today), today)}</button>}
    </div>
  );
}

function RangeFields({ range, compare }: { range: Range; compare: Range | null }) {
  const { today } = useApp();
  const go = (r: Range, b: Range | null) => navigate(`/custom/${r.start}/${r.end}${b ? `?b=${b.start}_${b.end}` : ""}`);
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
      {data.error ? <ErrorState error={data.error} onRetry={data.reload} offline={!online} />
        : !view || data.loading ? <Loading />
        : <PeriodBody view={view} heights={data.data?.heights ?? []} {...overlay} />}
    </>
  );
}

// ---------------------------------------------------------------- the shared layout of a period

const BY: Record<string, string> = { hour: "By hour", day: "By day", month: "By month" };

function pointLabel(view: PeriodView, b: Bucket, timeZone: string): string {
  if (b.kind === "day" && view.kind === "week") return fmtWeekday(b.range.start);
  if (b.kind === "day" && view.kind === "custom") return fmtMonthDay(b.range.start);
  return bucketLabel(b, timeZone);
}

function PeriodBody({ view, goals, baseline, onGoalsChanged, heights }: { view: PeriodView; heights: HeightChange[] } & Overlay) {
  const { walker, today, factor, estimated, appConfig } = useApp();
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
    if (b.kind === "month") navigate(`/month/${b.range.start}`);
    else setSelected(b.key);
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
  const showCompareSeries = Boolean(compare && compare.buckets.some((b) => b.avgLb !== null));

  const points: ChartPoint[] = buckets.map((b, i) => ({
    key: b.key, label: pointLabel(view, b, walker.time_zone), longLabel: bucketLongLabel(b, walker.time_zone),
    value: b.avgLb, hollow: !b.enough && view.bucketKind !== "hour",
    compare: showCompareSeries ? compare!.buckets[i]?.avgLb ?? null : undefined,
  }));
  const containsToday = inRange(today, view.range);
  const nowIndex = containsToday ? buckets.findLastIndex((b) => b.avgLb !== null) : -1;

  const lines: ChartLine[] = [];
  for (const g of goalsHere) {
    const seg = dateSegment(buckets, goalRange(g));
    if (seg) lines.push({ kind: "goal", ...seg, value: g.target_lb * factor });
  }
  if (baseline && baselineAvg !== null) lines.push({ kind: "baseline", from: 0, to: buckets.length, value: baselineAvg });
  const markers = heights.map((h) => {
    const d = localDate(Date.parse(h.t), walker.time_zone);
    const seg = dateSegment(buckets, { start: d, end: d });
    return seg && { at: (seg.from + seg.to) / 2, label: `Height setting changed ${fmtDay(d)}` };
  }).filter((m): m is { at: number; label: string } => m !== null);

  const anyHollow = points.some((p) => p.hollow && p.value !== null);
  const anyGap = points.some((p) => p.value === null);
  const legend: { swatch: Swatch; label: string }[] = [{ swatch: "series", label: rel ?? periodTitle(view.kind, view.range) }];
  if (nowIndex >= 0) legend.push({ swatch: "now", label: "Latest" });
  if (showCompareSeries) legend.push({ swatch: "compare", label: compare!.source === "previous" ? previousSeriesName(view.kind) : fmtRange(compare!.summary.range) });
  if (lines.some((l) => l.kind === "goal")) legend.push({ swatch: "goal", label: goalsHere.length === 1 ? `Goal: ${goalPhrase(goalsHere[0].direction, goalsHere[0].target_lb * factor)}` : "Goals, for their dates" });
  if (baseline && baselineAvg !== null) legend.push({ swatch: "baseline", label: `Baseline “${baseline.name}”: ${fmtLb(baselineAvg)} lb` });
  if (anyHollow) legend.push({ swatch: "hollow", label: `Under ${appConfig.enough_data_minutes} min of walking` });
  if (markers.length) legend.push({ swatch: "marker", label: "Height setting changed" });

  const columns: Column[] = [
    { key: "label", header: view.bucketKind === "hour" ? "Hour" : view.bucketKind === "day" ? "Day" : "Month" },
    { key: "avg", header: "Average", numeric: true },
    ...(showCompareSeries ? [{ key: "compare", header: compare!.source === "previous" ? "Before" : "Other", numeric: true }] : []),
    { key: "walking", header: "Walking", numeric: true },
    { key: "peak", header: "Peak", numeric: true, wideOnly: true },
    { key: "speed", header: "Speed", numeric: true, wideOnly: true },
    { key: "distance", header: "Distance", numeric: true, wideOnly: true },
  ];
  const rows: Row[] = buckets.map((b, i) => {
    const cmp = compare?.buckets[i];
    return {
      key: b.key,
      highlight: i === nowIndex,
      selected: b.key === selected,
      onSelect: view.bucketKind === "hour" ? undefined : () => select(i),
      selectLabel: `${bucketLongLabel(b, walker.time_zone)}. ${selectVerb}.`,
      cells: {
        label: bucketLongLabel(b, walker.time_zone),
        avg: b.avgLb === null ? <span className="muted">No walking</span> : <span data-value={b.avgLb}>{fmtLb(b.avgLb)} lb</span>,
        compare: !cmp || cmp.avgLb === null ? <span className="muted">{"–"}</span> : `${fmtLb(cmp.avgLb)} lb`,
        walking: b.totals.walkingSeconds ? durationText(b.totals.walkingSeconds) : "",
        peak: b.totals.peakLb === null ? "" : `${fmtLb(b.totals.peakLb)} lb`,
        speed: b.avgLb === null ? "" : `${fmtSpeed(avgSpeedMmPerS(b.totals))} mph`,
        distance: b.totals.distanceMm ? distanceText(b.totals.distanceMm) : "",
      },
    };
  });

  const sideBySide = compare?.source === "range";
  return (
    <div className="period" data-testid="period" data-kind={view.kind} data-start={view.range.start} data-end={view.range.end}>
      <Card className="hero" testId="hero" label="Average weight">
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
      </Card>


      <Card className="chart-card" testId="chart-card">
        <Kicker aside={<Pills label="Show as" size="sm" testId="display-switch" value={display === "table" ? "table" : "chart"} onChange={setDisplay} options={[{ value: "chart", label: "Chart" }, { value: "table", label: "Table" }]} />}>
          {`Weight ${BY[view.bucketKind].toLowerCase()}`}
        </Kicker>
        {display === "table" ? (
          <>
            <DataTable testId="data-table" caption={`Average weight ${BY[view.bucketKind].toLowerCase()}, ${periodTitle(view.kind, view.range)}`} columns={columns} rows={rows} />
            <dl className="reference" data-testid="reference">
              {goalsHere.map((g) => <div key={g.id}><dt>Goal, {fmtRange(goalRange(g), false)}</dt><dd>{goalPhrase(g.direction, g.target_lb * factor)}</dd></div>)}
              {baseline && baselineAvg !== null && <div><dt>Baseline “{baseline.name}”</dt><dd>{fmtLb(baselineAvg)} lb</dd></div>}
              {markers.map((m) => <div key={m.at}><dt>{m.label}</dt><dd>Pounds before and after may not compare</dd></div>)}
            </dl>
          </>
        ) : (
          <>
            <Chart
              points={points} lines={lines} markers={markers} nowIndex={nowIndex >= 0 ? nowIndex : null}
              selectedIndex={selectedIndex >= 0 ? selectedIndex : null} onSelect={select} selectVerb={selectVerb}
              ariaLabel={`Line chart of average weight in pounds ${BY[view.bucketKind].toLowerCase()}, ${periodTitle(view.kind, view.range)}. The Table button shows the same numbers as a table.`}
            />
            <p className="readout" data-testid="readout" aria-live="polite">
              {selectedBucket
                ? <>{bucketLongLabel(selectedBucket, walker.time_zone)}: {selectedBucket.avgLb === null ? "no walking recorded" : <><strong>{fmtLb(selectedBucket.avgLb)} lb</strong> over {durationText(selectedBucket.totals.walkingSeconds)} of walking</>}</>
                : view.bucketKind === "month" ? "Select a month to open it." : "Select a point to read its number."}
            </p>
            <Legend items={legend} />
          </>
        )}
        {anyGap && <p className="footnote">Gaps are times with no walking recorded. They are not zero.</p>}
      </Card>

      <div className="stats" data-testid="stats">
        <Stat label="Peak weight" value={fmtLb(summary.totals.peakLb)} unit="lb" testId="stat-peak" raw={summary.totals.peakLb} />
        <Stat label="Average speed" value={fmtSpeed(avgSpeedMmPerS(summary.totals))} unit="mph" testId="stat-speed" raw={speedRaw(summary.totals)} />
        <Stat label="Distance" {...fmtDistance(summary.totals.distanceMm)} testId="stat-distance" raw={summary.totals.distanceMm} />
        <Stat label="Active time" {...fmtDuration(summary.totals.activeSeconds)} testId="stat-active" raw={summary.totals.activeSeconds} />
      </div>

      <div className="side">
        {goalsHere.length > 0 && <GoalsCard goals={goalsHere} onGoalsChanged={onGoalsChanged} />}
        {view.bucketKind === "day" && selectedBucket && <WalksCard date={selectedBucket.range.start} />}
        {view.bucketKind === "hour" && <WalksCard date={view.range.start} />}
      </div>
    </div>
  );
}

const previousSeriesName = (kind: PeriodKind) => (kind === "week" ? "The week before" : kind === "month" ? "The month before" : "The year before");
const speedRaw = (t: Totals) => { const v = avgSpeedMmPerS(t); return v === null ? null : mmPerSToMph(v); };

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
          rows={walks.data.map((w) => walkRow(w, walker.time_zone, factor))}
        />
      )}
    </Card>
  );
}

function walkRow(w: WalkRow, timeZone: string, factor: number): Row {
  const t = walkTotals(w, factor);
  return {
    key: String(w.id),
    cells: {
      start: fmtTime(Date.parse(w.started_at), timeZone),
      length: durationText(t.walkingSeconds),
      distance: distanceText(t.distanceMm),
      avg: <span data-value={avgWeightLb(t) ?? ""}>{fmtLb(avgWeightLb(t))} lb</span>,
    },
  };
}

// ---------------------------------------------------------------- latest walk, every second

function LatestView() {
  const { walker, today, factor, estimated, appConfig, online } = useApp();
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
        <EmptyState title="No walks recorded yet" testId="empty-latest">The most recent walk appears here after the walker's first upload.</EmptyState>
        {upload}
      </>
    );
  }

  const t = walkTotals(walk, factor);
  const startMs = Date.parse(walk.started_at);
  const date = localDate(startMs, walker.time_zone);
  const pts = secondPoints(samples, appConfig.moving_window_seconds, walker.distance_per_count_mm, factor);
  const spanSeconds = Math.max(1, Math.round((Date.parse(walk.ended_at) - startMs) / 1000) + 1);
  const minutes = byWalkMinute(pts, date);
  const tick = (s: number) => ({ at: s, label: fmtTime(startMs + s * 1000, walker.time_zone) });

  return (
    <div className="period" data-testid="period" data-kind="latest">
      <Card className="hero" testId="hero" label="Most recent walk">
        <Kicker aside={fmtWhen(startMs, walker.time_zone, today)}>Most recent walk</Kicker>
        <Metric value={fmtLb(avgWeightLb(t))} unit="lb" size="xl" testId="avg-weight" raw={avgWeightLb(t)} tag={estimated ? "estimated" : undefined} />
        <p className="hero-line">Average weight over {durationText(t.walkingSeconds)} of walking.</p>
        <p className="hero-note">{NOTE}</p>
      </Card>


      <Card className="chart-card" testId="chart-card">
        <Kicker aside={pts.length > 0 && <Pills label="Show as" size="sm" testId="display-switch" value={display === "table" ? "table" : "chart"} onChange={setDisplay} options={[{ value: "chart", label: "Chart" }, { value: "table", label: "Table" }]} />}>
          {display === "table" ? "Weight by minute" : "Weight every second"}
        </Kicker>
        {pts.length === 0 ? (
          <p className="muted" data-testid="no-seconds">
            Second-by-second readings are kept for {appConfig.sample_retention_days} days. This walk is older than that, so only its totals are shown.
          </p>
        ) : display === "table" ? (
          <DataTable
            testId="data-table" caption="The most recent walk, minute by minute"
            columns={[{ key: "label", header: "Minute" }, { key: "avg", header: "Average", numeric: true }, { key: "walking", header: "Walking", numeric: true }, { key: "distance", header: "Distance", numeric: true }]}
            rows={minutes.map((b) => ({
              key: b.key,
              cells: {
                label: bucketLongLabel(b, walker.time_zone),
                avg: b.avgLb === null ? <span className="muted">No walking</span> : `${fmtLb(b.avgLb)} lb`,
                walking: durationText(b.totals.walkingSeconds),
                distance: distanceText(b.totals.distanceMm),
              },
            }))}
          />
        ) : (
          <>
            <Chart
              dense span={spanSeconds}
              points={pts.map((p) => ({ key: String(p.tMs), label: "", longLabel: "", value: p.weightLb, x: (p.tMs - startMs) / 1000 + 0.5 }))}
              ticks={spanSeconds > 90 ? [tick(0), tick(Math.floor(spanSeconds / 2)), tick(spanSeconds - 1)] : [tick(0), tick(spanSeconds - 1)]}
              ariaLabel="Line chart of weight in pounds for every second of the most recent walk. The Table button shows it minute by minute."
            />
            <Legend items={[{ swatch: "series", label: "Weight on the back legs, each second" }]} />
            <p className="footnote">Gaps are seconds with no reading. They are not zero.</p>
          </>
        )}
      </Card>

      <div className="stats" data-testid="stats">
        <Stat label="Average speed" value={fmtSpeed(avgSpeedMmPerS(t))} unit="mph" testId="stat-speed" raw={speedRaw(t)} />
        <Stat label="Distance" {...fmtDistance(t.distanceMm)} testId="stat-distance" raw={t.distanceMm} />
        <Stat label="Peak weight" value={fmtLb(t.peakLb)} unit="lb" testId="stat-peak" raw={t.peakLb} />
        <Stat label="Walking time" {...fmtDuration(t.walkingSeconds)} testId="stat-walking" raw={t.walkingSeconds} />
      </div>

      <div className="side">
        {upload}
        <Card testId="latest-day-card">
          <Kicker>Same day</Kicker>
          <p className="muted">This walk started {fmtDate(date)} at {fmtTime(startMs, walker.time_zone)}.</p>
          <a className="button button-outline button-small" href={`#/day/${date}`}>Open the day</a>
        </Card>
      </div>
    </div>
  );
}
