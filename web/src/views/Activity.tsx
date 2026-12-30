// Activity, the fourth choice of the metric switch on Trends (?m=activity; Steven, 2026-12-29):
// the time of activity, the number of sessions, and each session.
// All numbers come from lib/activity.ts, which holds the definitions. This file fetches the walks
// and the daily rows of the period and lays the results out with the cards, tiles, chart and table
// the other three measurements use. Nothing here is a goal, a baseline or a comparison, and nothing
// says whether an amount is a lot or a little (plan section 8).

import { useEffect, useMemo, useState } from "react";
import { Chart, Legend, type ChartPoint, type Swatch } from "../components/Chart";
import { Card, DataTable, EmptyState, ErrorState, Kicker, Loading, Metric, Pills, Stat, type Column, type Row } from "../components/ui";
import { config } from "../config";
import { useApp } from "../context";
import { fetchDaily, fetchWalksInRange } from "../data/queries";
import { useAsync, useStored } from "../hooks";
import {
  activityChartUnit, averageSessionSeconds, buildActivityView, sessionAvgLb, sessionSpeedMmPerS, walkingSecondsOrGap,
  type ActivityBucket, type ActivityTotals, type ActivityView as View, type Session,
} from "../lib/activity";
import {
  activityTimeText, bucketLabel, bucketLongLabel, distanceListText, distanceUnitFor, durationText, fmtActivityTime, fmtDay, fmtDistance, fmtDuration, fmtLb,
  fmtMonthDay, lengthText, fmtRange, fmtSpeed, fmtTime, fmtWeekday, periodPhrase, periodTitle, relativeName, sessionCountText,
} from "../lib/format";
import { inRange, type PeriodKind, type Range } from "../lib/periods";
import type { DateStr } from "../lib/tz";

const WORD = config.sessionWord;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
/** "No sessions recorded": the one sentence for a period, a day or a walker with nothing to list. */
export const NO_SESSIONS = `No ${WORD.many} recorded`;

export function ActivityView({ kind, range, compareRange, onOpenMonth }: {
  kind: PeriodKind; range: Range; compareRange: Range | null; onOpenMonth: (date: DateStr) => void;
}) {
  const { walker, today, factor, online } = useApp();
  const ranges = compareRange ? [range, compareRange] : [range];
  const key = ranges.map((r) => `${r.start}_${r.end}`).join("|");
  const data = useAsync(() => Promise.all(ranges.map(async (r) => {
    const [daily, walks] = await Promise.all([fetchDaily(walker.id, r), fetchWalksInRange(walker.id, r, walker.time_zone)]);
    return { daily, walks };
  })), [walker.id, walker.time_zone, key]);

  const views = useMemo(
    () => data.data && data.data.length === ranges.length
      ? data.data.map((d, i) => buildActivityView({ kind: i === 0 ? kind : "custom", range: ranges[i], today, walks: d.walks, daily: d.daily, timeZone: walker.time_zone, factor }))
      : null,
    [data.data, kind, key, today, walker.time_zone, factor],
  );

  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} offline={!online} />;
  if (!views || data.loading) return <Loading />;
  return <ActivityBody view={views[0]} other={views[1] ?? null} onOpenMonth={onOpenMonth} />;
}

// ---------------------------------------------------------------- the period

function pointLabel(view: View, b: ActivityBucket, timeZone: string): string {
  if (b.kind === "day" && view.kind === "week") return fmtWeekday(b.range.start);
  if (b.kind === "day" && view.kind === "custom") return fmtMonthDay(b.range.start);
  return bucketLabel(b, timeZone);
}

/** What a bucket holds, in words: "34 min in 5 sessions", "no sessions", "no data", "not yet". */
function bucketWords(b: ActivityBucket): string {
  if (!b.started) return "not yet";
  if (!b.totals.hasData) return "no data";
  if (b.totals.sessions === 0) return `no ${WORD.many}`;
  return `${activityTimeText(b.totals.walkingSeconds)} in ${sessionCountText(b.totals.sessions)}`;
}

function ActivityBody({ view, other, onOpenMonth }: { view: View; other: View | null; onOpenMonth: (date: DateStr) => void }) {
  const { walker, today } = useApp();
  const [display, setDisplay] = useStored("sw-display", "chart");
  const { totals, buckets } = view;
  const rel = relativeName(view.kind, view.range, today);
  const phrase = periodPhrase(view.kind, view.range, today);
  const attrs = { "data-testid": "period", "data-kind": view.kind, "data-metric": "activity", "data-start": view.range.start, "data-end": view.range.end };

  // The day whose sessions are listed. Starts on the latest day that has one.
  const lastWithSession = useMemo(() => [...buckets].reverse().find((b) => b.totals.sessions > 0)?.key ?? null, [buckets]);
  const [selected, setSelected] = useState<string | null>(view.bucketKind === "day" ? lastWithSession : null);
  useEffect(() => setSelected(view.bucketKind === "day" ? lastWithSession : null), [view.range.start, view.range.end, view.bucketKind, lastWithSession]);
  const selectedIndex = selected === null ? -1 : buckets.findIndex((b) => b.key === selected);
  const selectedBucket = selectedIndex >= 0 ? buckets[selectedIndex] : null;
  const select = (i: number) => {
    const b = buckets[i];
    if (b.kind === "month") onOpenMonth(b.range.start);
    else setSelected(b.key);
  };
  const selectVerb = view.bucketKind === "month" ? "Open this month" : `List this day's ${WORD.many}`;

  // Nothing to list. Said plainly, and never as a zero: no time, no count, no chart.
  if (totals.sessions === 0) {
    return (
      <div className="period period-activity" {...attrs}>
        <EmptyState title={view.future ? "This period has not started" : `${NO_SESSIONS} ${phrase}`} testId="empty-activity">
          {view.future ? `${cap(WORD.many)} appear here once the walker has been used.`
            : totals.hasData ? `The walker was in use for ${activityTimeText(totals.inUseSeconds)}, with no walk long enough to count as a ${WORD.one}.`
            : "The walker sent no data in this period. That is a gap, not a zero."}
          {other && other.totals.sessions > 0 && ` The range it is compared with has ${sessionCountText(other.totals.sessions)}.`}
        </EmptyState>
      </div>
    );
  }

  const kicker = other ? "Activity, side by side" : view.kind === "custom" || (view.kind === "week" && !rel) ? `Activity, ${fmtRange(view.range)}` : `Activity ${phrase}`;
  const average = averageSessionSeconds(totals);
  const isDay = view.bucketKind === null;

  // ---- the chart: walking time for each day or month, as bars from zero, in one unit.
  const chart = activityChartUnit(Math.max(0, ...buckets.map((b) => b.totals.walkingSeconds)), config.activityHoursFromMinutes);
  const by = view.bucketKind === "month" ? "by month" : "by day";
  const points: ChartPoint[] = buckets.map((b) => {
    const seconds = walkingSecondsOrGap(b);
    return {
      key: b.key, label: pointLabel(view, b, walker.time_zone), sub: b.kind === "day" && view.kind === "week" ? bucketLabel(b, walker.time_zone) : undefined,
      longLabel: bucketLongLabel(b, walker.time_zone), value: seconds === null ? null : seconds / chart.seconds, seconds: seconds ?? undefined, say: bucketWords(b),
    };
  });
  const nowIndex = buckets.findIndex((b) => inRange(today, b.range) && walkingSecondsOrGap(b) !== null);
  const anyGap = buckets.some((b) => b.started && !b.totals.hasData);
  const seriesName = rel ?? periodTitle(view.kind, view.range);
  const legend: { swatch: Swatch; label: string }[] = [{ swatch: "bar", label: seriesName }];
  if (nowIndex >= 0) legend.push({ swatch: "bar-now", label: view.bucketKind === "month" ? "This month" : "Today" });

  const columns: Column[] = [
    { key: "label", header: view.bucketKind === "month" ? "Month" : "Day" },
    { key: "time", header: "Walking", numeric: true },
    { key: "count", header: cap(WORD.many), numeric: true },
    { key: "longest", header: "Longest", numeric: true, wideOnly: true },
    { key: "inUse", header: "In use", numeric: true, wideOnly: true },
  ];
  const none = (text: string) => <span className="muted">{text}</span>;
  const rows: Row[] = buckets.map((b, i) => {
    const t = b.totals;
    const gap = !b.started ? "" : !t.hasData ? none("No data") : null;
    return {
      key: b.key, highlight: i === nowIndex, selected: b.key === selected, onSelect: () => select(i),
      selectLabel: `${bucketLongLabel(b, walker.time_zone)}. ${selectVerb}.`,
      cells: {
        label: bucketLongLabel(b, walker.time_zone),
        time: gap ?? <span data-value={t.walkingSeconds}>{activityTimeText(t.walkingSeconds)}</span>,
        count: gap !== null ? "" : <span data-value={t.sessions}>{t.sessions.toLocaleString("en-US")}</span>,
        longest: t.longestSeconds === null ? "" : durationText(t.longestSeconds),
        inUse: gap !== null ? "" : activityTimeText(t.inUseSeconds),
      },
    };
  });

  return (
    <div className={`period period-activity ${isDay ? "period-activity-day" : ""}`} {...attrs}>
      <Card className="hero" testId="hero" label="Activity">
        <Kicker aside={!other && rel ? fmtRange(view.range, false) : undefined}>{kicker}</Kicker>
        {other ? (
          <div className="sidebyside" data-testid="side-by-side">
            {[view, other].map((v, i) => (
              <div key={i}>
                <p className="side-label">{fmtRange(v.range)}</p>
                {v.totals.sessions > 0 ? (
                  <>
                    <Metric {...fmtActivityTime(v.totals.walkingSeconds)} size="lg" testId={i === 0 ? "activity-time" : "activity-time-other"} raw={v.totals.walkingSeconds} />
                    <p className="hero-diff" data-testid={i === 0 ? "activity-count" : "activity-count-other"} data-value={v.totals.sessions}>Walking time in {sessionCountText(v.totals.sessions)}</p>
                  </>
                ) : <p className="side-empty" data-testid="compare-empty">{NO_SESSIONS}</p>}
              </div>
            ))}
          </div>
        ) : (
          <>
            <Metric {...fmtActivityTime(totals.walkingSeconds)} size="xl" testId="activity-time" raw={totals.walkingSeconds} />
            <p className="hero-line">Walking time in <strong data-testid="activity-count" data-value={totals.sessions}>{sessionCountText(totals.sessions).replace(" ", "\u00a0")}</strong>.</p>
            <p className="hero-diff" data-testid="activity-in-use" data-value={totals.inUseSeconds}>Time in use, standing included: {activityTimeText(totals.inUseSeconds)}.</p>
          </>
        )}
      </Card>

      {!isDay && (
        <Card className="chart-card" testId="chart-card">
          <Kicker aside={(
            <Pills
              label="Show as" size="sm" testId="display-switch" value={display === "table" ? "table" : "chart"} onChange={setDisplay}
              options={[{ value: "chart", label: "Chart" }, { value: "table", label: "Table" }]}
            />
          )}>{`Walking time ${by}`}</Kicker>
          {display === "table" ? (
            <DataTable testId="data-table" caption={`Walking time and ${WORD.many} ${by}, ${periodTitle(view.kind, view.range)}`} columns={columns} rows={rows} />
          ) : (
            <>
              <Chart
                testId="activity-chart" variant="bars" points={points} nowIndex={nowIndex >= 0 ? nowIndex : null}
                selectedIndex={selectedIndex >= 0 ? selectedIndex : null} onSelect={select} selectVerb={selectVerb}
                unit={chart.unit} minSpan={chart.unit === "h" ? 1 : 5} emptyText="no data"
                ariaLabel={`Bar chart of walking time ${by}, ${periodTitle(view.kind, view.range)}, in ${chart.unit === "h" ? "hours" : "minutes"}. The Table button shows the same numbers as a table.`}
              />
              <p className="readout" data-testid="readout" aria-live="polite">
                {selectedBucket
                  ? <>{bucketLongLabel(selectedBucket, walker.time_zone)}: {selectedBucket.totals.sessions > 0 ? <strong>{bucketWords(selectedBucket)}</strong> : bucketWords(selectedBucket)}</>
                  : view.bucketKind === "month" ? "Select a month to open it." : "Select a day to read its number."}
              </p>
              <Legend items={legend} />
            </>
          )}
          {anyGap && <p className="footnote" data-testid="gap-note">{view.bucketKind === "month" ? "Months" : "Days"} with no {display === "table" ? "figure" : "bar"} had no data from the walker. They are gaps, not zero.</p>}
        </Card>
      )}

      <ActivityTiles view={view} totals={totals} average={average} />

      {isDay && <SessionsCard date={view.range.start} sessions={view.sessions} hasData={totals.hasData} wide />}
      {view.bucketKind === "day" && selectedBucket && (
        <div className="side">
          <SessionsCard date={selectedBucket.range.start} sessions={selectedBucket.sessions} hasData={selectedBucket.totals.hasData} />
        </div>
      )}
    </div>
  );
}

/** The four tiles: how many sessions, their average and longest length, and the days that had one (a day: the distance). */
function ActivityTiles({ view, totals, average }: { view: View; totals: ActivityTotals; average: number | null }) {
  const dash = { value: "–", unit: "" };
  return (
    <div className="stats" data-testid="stats">
      <Stat label={cap(WORD.many)} value={totals.sessions.toLocaleString("en-US")} testId="stat-sessions" raw={totals.sessions} />
      <Stat label={`Average ${WORD.one}`} {...(average === null ? dash : fmtDuration(average))} testId="stat-average-session" raw={average} />
      <Stat label={`Longest ${WORD.one}`} {...(totals.longestSeconds === null ? dash : fmtDuration(totals.longestSeconds))} testId="stat-longest-session" raw={totals.longestSeconds} />
      {view.bucketKind === null
        ? <Stat label="Distance" {...fmtDistance(totals.distanceMm)} testId="stat-distance" raw={totals.distanceMm} />
        : <Stat label={`Days with a ${WORD.one}`} value={String(totals.daysWithSession)} unit={`of ${view.daysSoFar}`} testId="stat-days" raw={totals.daysWithSession} />}
    </div>
  );
}

// ---------------------------------------------------------------- the sessions of a day

/**
 * Each session of one day: when it started (the walker's time zone), its length, distance, average
 * speed and average weight on the walker: the figures of the walks list, in its formatting.
 * In a narrow card a row is two lines; from 520 px inside, one line under column headings.
 */
export function SessionsCard({ date, sessions, hasData, wide = false }: { date: DateStr; sessions: Session[]; hasData: boolean; wide?: boolean }) {
  const { walker } = useApp();
  const unit = distanceUnitFor(Math.max(0, ...sessions.map((s) => s.distanceMm)));
  return (
    <Card className={wide ? "sessions-card sessions-wide" : "sessions-card"} testId="sessions-card">
      <Kicker aside={sessions.length > 0 ? <span data-testid="sessions-count" data-value={sessions.length}>{sessionCountText(sessions.length)}</span> : undefined}>{`${cap(WORD.many)} · ${fmtDay(date)}`}</Kicker>
      {sessions.length === 0 ? (
        <p className="muted" data-testid="no-sessions">{hasData ? `${NO_SESSIONS} on this day.` : `${NO_SESSIONS} on this day: the walker sent no data.`}</p>
      ) : (
        <>
          <div className="session-head" aria-hidden="true">
            <span>Start</span><span>Length</span><span>Distance</span><span>Avg speed</span><span>Avg weight</span>
          </div>
          <ul className="session-rows" data-testid="sessions-list" aria-label={`${cap(WORD.many)} on ${fmtDay(date)}`}>
            {sessions.map((s) => (
              <li key={s.id} className="session-row" data-testid="session-row" data-seconds={s.walkingSeconds}>
                <span className="session-start"><span className="sr-only">Started </span>{fmtTime(s.startMs, walker.time_zone)}</span>
                <span className="session-length" data-col="length" data-value={s.walkingSeconds}><span className="sr-only">, length </span>{lengthText(s.walkingSeconds)}</span>
                <span className="session-sub">
                  <span data-col="distance" data-value={s.distanceMm}><span className="sr-only">, distance </span>{distanceListText(s.distanceMm, unit)}</span>
                  <span data-col="speed" data-value={sessionSpeedMmPerS(s) ?? ""}><span className="sr-only">, average speed </span>{fmtSpeed(sessionSpeedMmPerS(s))} mph</span>
                  <span data-col="weight" data-value={sessionAvgLb(s) ?? ""}><span className="sr-only">, average weight </span>{fmtLb(sessionAvgLb(s))} lb</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="footnote session-key">Each {WORD.one}: start, length, then distance, average speed and average weight on the walker.</p>
        </>
      )}
    </Card>
  );
}
