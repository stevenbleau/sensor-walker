// The Live page (Steven, 2026-12-29): what the walker is reading right now, a second at a time.
// The page asks the database once a second while the tab is in view (docs/web.md says why this and
// not a push channel), stops when the tab is hidden and reads everything again when it comes back.
// The status card is first. "This session" is the distance of the current session, always in feet:
// a session is what Activity lists, one stored walk (docs/web.md). Three charts cover the last two
// minutes: distance, speed, weight (the order of the metric switch on Trends).
// Ages come from the database's clock, never this device's. A reading is shown as current only
// while it is a few seconds old; after that every number is marked as the last known reading.
// Nothing here says what a number means: no advice, no judgment.

import { useEffect, useState } from "react";
import { Legend } from "../components/Chart";
import { LiveChart, type LiveSeries } from "../components/LiveChart";
import { Card, ErrorState, Kicker, Loading, Metric, Stat } from "../components/ui";
import { config } from "../config";
import { useApp } from "../context";
import { fetchLiveFeed } from "../data/queries";
import { secondPoints, type SampleRow } from "../lib/aggregate";
import { DASH, distanceIn, distanceTextIn, distanceUnitFor, fmtDistance, fmtLb, fmtSpeed, fmtTime, fmtWhen, mmPerSToMph } from "../lib/format";
import {
  agoWords, clockText, currentSpeedMmPerS, feetText, isCurrent, liveState, mergeSamples, sessionInProgress, sessionLabel, sessionMeaning, sessionNote as sessionNoteText, sessionNoteFull, sessionOf, trailingSpeedMmPerS, walkInProgress, windowDistanceMm,
  type LiveFeed, type LiveState,
} from "../lib/live";

interface Held {
  feed: LiveFeed;
  /** The window's samples, merged over the reads so far. */
  samples: SampleRow[];
  /** This device's monotonic clock when the answer arrived: only ever used to measure time passed since. */
  at: number;
  /** The same clock at the first read in a row that failed, or null when the last read worked. */
  failedAt: number | null;
  reads: number;
}

/** Reads the feed every `livePollSeconds` while the tab is in view. */
function useLiveFeed(walkerId: string): { held: Held | null; error: Error | null; missing: boolean; nowAt: number } {
  const [held, setHeld] = useState<Held | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [missing, setMissing] = useState(false);
  const [nowAt, setNowAt] = useState(() => performance.now());

  useEffect(() => {
    let stopped = false;
    let busy = false;
    let timer: number | undefined;
    let lastFull = -Infinity;
    let samples: SampleRow[] = [];
    let reads = 0;

    async function poll() {
      setNowAt(performance.now());
      if (busy) return; // one read at a time: a slow answer is never overtaken by a later one
      busy = true;
      try {
        const full = performance.now() - lastFull >= config.liveFullReadSeconds * 1000;
        const after = full || !samples.length ? null : samples[samples.length - 1].t;
        const feed = await fetchLiveFeed(walkerId, after, config.liveWindowSeconds);
        if (stopped) return;
        if (!feed) { setMissing(true); return; }
        const fromMs = Date.parse(feed.server_now) - config.liveWindowSeconds * 1000;
        samples = mergeSamples(after === null ? [] : samples, feed.samples, fromMs);
        if (after === null) lastFull = performance.now();
        reads += 1;
        setHeld({ feed, samples, at: performance.now(), failedAt: null, reads });
        setError(null);
        setMissing(false);
      } catch (e) {
        if (stopped) return;
        setError(e instanceof Error ? e : new Error(String(e)));
        setHeld((h) => (h ? { ...h, failedAt: h.failedAt ?? performance.now() } : h));
      } finally {
        busy = false;
        if (!stopped) setNowAt(performance.now());
      }
    }

    function start() {
      if (timer !== undefined) return;
      lastFull = -Infinity; // coming back into view reads the whole window again
      void poll();
      timer = window.setInterval(() => void poll(), config.livePollSeconds * 1000);
    }
    function stop() {
      window.clearInterval(timer);
      timer = undefined;
    }
    const onVisibility = () => (document.visibilityState === "hidden" ? stop() : start());

    document.addEventListener("visibilitychange", onVisibility);
    onVisibility();
    return () => { stopped = true; stop(); document.removeEventListener("visibilitychange", onVisibility); };
  }, [walkerId]);

  return { held, error, missing, nowAt };
}

/** 8:12:05 am, in the walker's zone. */
function timeWithSeconds(ms: number, timeZone: string): string {
  const seconds = String(Math.floor(ms / 1000) % 60).padStart(2, "0");
  return fmtTime(ms, timeZone).replace(/ (am|pm)$/, `:${seconds} $1`);
}

export function LivePage() {
  const { walker, today, factor, estimated, online, appConfig } = useApp();
  const { held, error, missing, nowAt } = useLiveFeed(walker.id);
  const zone = walker.time_zone;

  if (!held) {
    if (error) return <ErrorState error={error} offline={!online} />;
    if (missing) return <ErrorState error={new Error("This walker is not linked to this account.")} />;
    return <Loading label="Loading the live reading" />;
  }

  const { feed, samples } = held;
  const live = feed.live;
  // The database's time now: its clock at the last answer plus the time passed here since.
  const serverNowMs = Date.parse(feed.server_now) + (nowAt - held.at);
  const ageSeconds = live ? Math.max(0, (serverNowMs - Date.parse(live.received_at)) / 1000) : 0;
  const silentSeconds = held.failedAt === null ? 0 : Math.max(0, (nowAt - held.failedAt) / 1000);
  const state: LiveState = liveState(live, ageSeconds, silentSeconds, config.liveFreshSeconds);
  const current = isCurrent(state);

  const liveT = live ? Date.parse(live.t) : null;
  const when = (ms: number) => {
    const text = fmtWhen(ms, zone, today).replace(/ (am|pm)$/, `:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")} $1`);
    return text.replace(/^Today /, "").replace(/^Yesterday/, "yesterday");
  };

  // ---- the newest reading
  const left = live ? Math.max(Number(live.l), 0) * factor : null;
  const right = live ? Math.max(Number(live.r), 0) * factor : null;
  const total = left !== null && right !== null ? left + right : null;

  const points = secondPoints(samples, appConfig.moving_window_seconds, walker.distance_per_count_mm, factor, walker.wheel_sensors);
  const speeds = trailingSpeedMmPerS(points, config.liveSpeedWindowSeconds);
  const speed = currentSpeedMmPerS(live, points, speeds);
  const walk = walkInProgress(feed.walk, live, feed.walk_gap_seconds);
  const walkDistance = fmtDistance(walk ? walk.distance_mm : null);

  // ---- the session: the current or latest one under the rule of a stored walk. Always in feet.
  const session = sessionOf(feed);
  const sessionNow = sessionInProgress(session, state);
  // When it started: the clock time, and the day when that is not today ("yesterday", "Dec 20,").
  const startedMs = session ? Date.parse(session.startedAt) : null;
  const startedTime = startedMs === null ? null : fmtTime(startedMs, zone);
  const startedWhen = startedMs === null ? null : fmtWhen(startedMs, zone, today);
  const startedDay = startedWhen === null || startedTime === null || startedWhen.startsWith("Today ")
    ? null : startedWhen.slice(0, startedWhen.length - startedTime.length - 1).replace(/^Yesterday$/, "yesterday");
  const sessionNote = sessionNoteText(session, sessionNow, startedTime, appConfig.min_walk_seconds, startedDay);
  const sessionNoteTitle = sessionNoteFull(session, sessionNow, startedWhen);

  // ---- the last two minutes
  const fromMs = serverNowMs - config.liveWindowSeconds * 1000;
  const weightSeries: LiveSeries[] = [
    { key: "total", label: "Total", className: "chart-series", points: points.map((p) => ({ tMs: p.tMs, value: p.weightLb })) },
    { key: "left", label: "Left", className: "live-line-left", points: samples.map((s) => ({ tMs: Date.parse(s.t), value: Math.max(Number(s.l), 0) * factor })) },
    { key: "right", label: "Right", className: "chart-compare chart-compare-dashed", points: samples.map((s) => ({ tMs: Date.parse(s.t), value: Math.max(Number(s.r), 0) * factor })) },
  ];
  const speedSeries: LiveSeries[] = [
    { key: "speed", label: "Speed", className: "chart-series", points: points.map((p, i) => ({ tMs: p.tMs, value: speeds[i] === null ? null : mmPerSToMph(speeds[i] as number) })) },
  ];
  // Distance covered within the window: from 0 at its left edge, one unit for the whole chart.
  const covered = windowDistanceMm(points, fromMs);
  const coveredMm = covered.length ? covered[covered.length - 1].mm : 0;
  const distanceUnit = distanceUnitFor(coveredMm);
  const distanceSeries: LiveSeries[] = [
    { key: "distance", label: "Distance", className: "chart-series", points: covered.map((p) => ({ tMs: p.tMs, value: distanceIn(p.mm, distanceUnit) })) },
  ];
  const inWindow = covered.length;

  // ---- today (sums first, divide last)
  const t = feed.today;
  const todayWalking = Number(t.walking_seconds);
  const todayAvg = todayWalking > 0 ? ((Number(t.weight_sum_left_lb) + Number(t.weight_sum_right_lb)) * factor) / todayWalking : null;
  const todayDistance = fmtDistance(Number(t.distance_mm));

  const title: Record<LiveState, string> = {
    live: "Live",
    awake: "Awake, not in use",
    asleep: live?.asleep_since ? `Asleep since ${when(Date.parse(live.asleep_since))}` : "Asleep",
    stale: `No update for ${agoWords(ageSeconds)}`,
    never: feed.last_seen_at ? "No live reading yet" : "Never heard from this walker",
    unreachable: "This page is not getting updates",
  };
  const note: Record<LiveState, string> = {
    // A fresh reading's age is not counted: "0 seconds", "1 second" changed the sentence every second.
    live: "Updated just now. The walker sends a reading every second while it is awake.",
    awake: "Updated just now. Nothing is recorded until the walker is in use.",
    asleep: "The walker sleeps when it has not been used for a while and wakes when it is used.",
    stale: "The walker may be out of Wi-Fi range or out of power. Readings it takes meanwhile are kept on the walker and arrive when it reconnects.",
    never: feed.last_seen_at
      ? `Last check-in ${fmtWhen(Date.parse(feed.last_seen_at), zone, today).replace(/^Today/, "today").replace(/^Yesterday/, "yesterday")}. A reading appears here when the walker is next awake.`
      : "Nothing has been uploaded yet. A reading appears here when the walker is first switched on and reaches Wi-Fi.",
    unreachable: `It has not reached the database for ${agoWords(silentSeconds)}. It tries again every second.`,
  };
  const lastKnown = live && liveT !== null ? `Last known reading, ${when(liveT)}` : null;

  return (
    <div className="stack live" data-testid="live-page" data-state={state} data-reads={held.reads}>
      <Card className="live-status" testId="live-status-card">
        <p className="live-state" role="status" data-testid="live-status" data-state={state} data-age={live ? Math.floor(ageSeconds) : ""}>
          <span className={`live-dot live-dot-${current ? "on" : "off"}`} aria-hidden="true" />{title[state]}
        </p>
        <p className="footnote" data-testid="live-status-note">{note[state]}</p>
      </Card>

      <div className="period live-reading">
        <Card className="hero" testId="live-weight-card" label="Weight on the walker">
          <Kicker aside={!current && lastKnown ? <span data-testid="live-last-known">{lastKnown}</span> : undefined}>
            {current ? "Weight on the walker now" : "Weight on the walker"}
          </Kicker>
          <Metric value={fmtLb(total)} unit={total === null ? undefined : "lb"} size="xl" testId="live-weight" raw={total} tag={estimated ? "estimated" : undefined} />
          <div className="sidebyside live-sides">
            <div>
              <span className="side-label">Left</span>
              <Metric value={fmtLb(left)} unit={left === null ? undefined : "lb"} size="md" testId="live-left" raw={left} />
            </div>
            <div>
              <span className="side-label">Right</span>
              <Metric value={fmtLb(right)} unit={right === null ? undefined : "lb"} size="md" testId="live-right" raw={right} />
            </div>
          </div>
          {estimated && <p className="hero-diff" data-testid="estimated-note">Estimated: every weight here is the reading multiplied by this walker's display factor of {factor}.</p>}
        </Card>

        <div className="stats live-stats" data-testid="live-stats">
          <Stat label="Speed" value={fmtSpeed(speed)} unit={speed === null ? undefined : "mph"} testId="live-speed" raw={speed === null ? null : mmPerSToMph(speed)} />
          <Stat
            label={sessionLabel(session, sessionNow)} value={session ? feetText(session.distanceMm, config.mmPerFoot) : DASH}
            unit={session ? "ft" : undefined} testId="live-session-distance" raw={session ? session.distanceMm : null}
            note={sessionNote ?? undefined} noteTestId="live-session-note" noteTitle={sessionNoteTitle ?? undefined}
          />
          <Stat
            label="This walk" value={walkDistance.value} unit={walkDistance.unit || undefined} testId="live-walk-distance" raw={walk ? walk.distance_mm : null}
            note={walk ? `started ${fmtTime(Date.parse(walk.started_at), zone)}` : live ? "none in progress" : undefined} noteTestId="live-walk-note"
          />
          <Stat label="Walking time" value={walk ? clockText(walk.walking_seconds) : DASH} testId="live-walk-time" raw={walk ? walk.walking_seconds : null} />
          {/* One short line, and only when there is something to say: the numbers are old, or there is no session yet. */}
          {(!current && lastKnown) || !session ? (
            <p className="stats-note" data-testid="live-stats-note">{!current && lastKnown ? `${lastKnown}.` : sessionMeaning(Number(feed.walk_gap_seconds), appConfig.min_walk_seconds)}</p>
          ) : null}
        </div>

        <Card className="chart-card live-charts" testId="live-chart-card">
          <Kicker aside={inWindow ? `${inWindow} s recorded` : undefined}>Last two minutes</Kicker>
          {inWindow === 0 ? (
            <p className="footnote" data-testid="live-chart-empty">No readings were recorded in the last two minutes. The chart fills in while the walker is in use.</p>
          ) : (
            <div className="visuals live-visuals">
              <div className="visual" data-testid="live-visual-distance">
                <div className="visual-head">
                  <span>Distance</span>
                  {/* A plus sign and the window, so it reads as what these two minutes added, not as the walk's total. */}
                  <span>{coveredMm > 0 ? "+" : ""}<span data-testid="live-distance-now" data-value={coveredMm}>{distanceTextIn(coveredMm, distanceUnit)}</span> in the last two minutes</span>
                </div>
                <LiveChart
                  series={distanceSeries} fromMs={fromMs} toMs={serverNowMs} atLeast={distanceIn(config.liveChartMinFt * config.mmPerFoot, distanceUnit)}
                  unit={distanceUnit} decimals={distanceUnit === "ft" ? 0 : 2}
                  timeText={(ms) => timeWithSeconds(ms, zone)} testId="live-distance-chart"
                  ariaLabel={`Distance covered over the last two minutes, in ${distanceUnit === "ft" ? "feet" : "miles"}, from zero at the left edge: ${distanceTextIn(coveredMm, distanceUnit)}. Seconds with no reading are left open.`}
                />
              </div>
              <div className="visual" data-testid="live-visual-speed">
                <div className="visual-head"><span>Speed</span><span>mph</span></div>
                <LiveChart
                  series={speedSeries} fromMs={fromMs} toMs={serverNowMs} atLeast={config.liveChartMinMph} unit="mph" decimals={config.speedDecimals}
                  timeText={(ms) => timeWithSeconds(ms, zone)} testId="live-speed-chart"
                  ariaLabel="Walking speed over the last two minutes, in miles per hour. Seconds with no walking are left open."
                />
              </div>
              <div className="visual" data-testid="live-visual-weight">
                <div className="visual-head"><span>Weight</span><span>lb</span></div>
                <LiveChart
                  series={weightSeries} fromMs={fromMs} toMs={serverNowMs} atLeast={config.liveChartMinLb} unit="lb" decimals={config.weightDecimals}
                  timeText={(ms) => timeWithSeconds(ms, zone)} testId="live-weight-chart"
                  ariaLabel={`Weight on the walker over the last two minutes, in pounds: total, left and right. Latest total ${fmtLb(total)} lb.`}
                />
                <Legend items={[{ swatch: "series", label: "Total" }, { swatch: "ink", label: "Left" }, { swatch: "compare-dashed", label: "Right" }]} />
              </div>
            </div>
          )}
          <p className="footnote">Seconds with no reading are left open. Distance counts up from the left edge of the chart. Speed is drawn only for seconds of walking.</p>
        </Card>
      </div>

      <Card className="live-today" testId="live-today">
        <Kicker aside={<a className="link" href="#/day" data-testid="live-day-link">Open Day</a>}>Today so far</Kicker>
        <dl className="live-today-list">
          <div><dt>Distance</dt><dd data-testid="live-today-distance" data-value={Number(t.distance_mm)}>{todayDistance.value} {todayDistance.unit}</dd></div>
          <div><dt>Walking</dt><dd data-testid="live-today-walking" data-value={todayWalking}>{clockText(todayWalking)}</dd></div>
          <div><dt>Average weight</dt><dd data-testid="live-today-weight" data-value={todayAvg ?? ""}>{todayAvg === null ? DASH : `${fmtLb(todayAvg)} lb`}</dd></div>
        </dl>
      </Card>
    </div>
  );
}
