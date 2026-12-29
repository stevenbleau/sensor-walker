// Goals (plan section 8). The user chooses the target, the direction and the dates.
// The app shows the recent average beside the input and never suggests a target.

import { useState, type FormEvent } from "react";
import { GoalItem } from "../components/GoalItem";
import { Card, ErrorState, Kicker, Loading, Metric } from "../components/ui";
import { config } from "../config";
import { useApp } from "../context";
import { createGoal, fetchDaily, fetchGoals } from "../data/queries";
import { useAsync } from "../hooks";
import { avgWeightLb, overlappingGoals, rangeTotals, type Direction } from "../lib/aggregate";
import { directionLabel, durationText, fmtLb, fmtRange, goalCountText, goalDates, minutesWords } from "../lib/format";
import { nextWeek } from "../lib/periods";
import { addDays, isDate } from "../lib/tz";

export function GoalsPage() {
  const { walker, today, online } = useApp();
  const goals = useAsync(() => fetchGoals(walker.id), [walker.id]);

  if (goals.error) return <ErrorState error={goals.error} onRetry={goals.reload} offline={!online} />;
  if (!goals.data) return <Loading />;

  const current = goals.data.filter((g) => g.end_date >= today).sort((a, b) => (a.start_date < b.start_date ? -1 : 1));
  const past = goals.data.filter((g) => g.end_date < today);

  return (
    <div className="goals-layout" data-testid="goals-page">
      <div className="stack">
        <Card testId="current-goals">
          <Kicker>Current and coming up</Kicker>
          {current.length === 0
            ? <p className="muted" data-testid="no-current-goal">No goal is set. The app keeps tracking without one.</p>
            : <div className="goal-list">{current.map((g) => <GoalItem key={g.id} goal={g} onRecorded={goals.reload} />)}</div>}
        </Card>
        <Card testId="past-goals">
          <Kicker aside={past.length ? <span data-testid="past-count">{goalCountText(past.length)}</span> : undefined}>Past goals</Kicker>
          {past.length === 0
            ? <p className="muted" data-testid="no-past-goals">Finished goals stay here with their final average.</p>
            : <div className="goal-list">{past.map((g) => <GoalItem key={g.id} goal={g} onRecorded={goals.reload} />)}</div>}
        </Card>
      </div>
      <GoalForm existing={goals.data} onSaved={goals.reload} />
    </div>
  );
}

function GoalForm({ existing, onSaved }: { existing: Awaited<ReturnType<typeof fetchGoals>>; onSaved: () => void }) {
  const { walker, today, factor, enoughSeconds, estimated } = useApp();
  const defaults = nextWeek(today);
  const [target, setTarget] = useState("");
  const [direction, setDirection] = useState<Direction | "">("");
  const [start, setStart] = useState(defaults.start);
  const [end, setEnd] = useState(defaults.end);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const recentRange = { start: addDays(today, -(config.recentAverageDays - 1)), end: today };
  const recent = useAsync(() => fetchDaily(walker.id, recentRange), [walker.id, today]);
  const recentTotals = recent.data ? rangeTotals(recent.data, recentRange, factor) : null;
  const recentAvg = recentTotals ? avgWeightLb(recentTotals) : null;

  const datesOk = isDate(start) && isDate(end) && start <= end;
  const clash = datesOk ? overlappingGoals(existing, { start, end }) : [];

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaved(null);
    const lb = Number(target);
    if (!target.trim() || !Number.isFinite(lb) || lb <= 0) return setError("Enter a target in pounds, above zero.");
    if (!direction) return setError("Choose a direction: stay at or under, or reach at least.");
    if (!datesOk) return setError("The end date has to be on or after the start date.");
    if (end < today) return setError("A goal has to end today or later.");
    if (clash.length) return setError(`Another goal already covers ${goalDates(clash[0])}. Only one goal can cover a day.`);
    setError(null);
    setBusy(true);
    try {
      await createGoal(walker.id, { start, end }, lb / factor, direction);
      setSaved(`Goal saved for ${fmtRange({ start, end })}.`);
      setTarget("");
      setDirection("");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card testId="goal-form-card">
      <Kicker>Set a goal</Kicker>
      <form className="form" onSubmit={submit} noValidate data-testid="goal-form">
        <div className="recent" data-testid="recent-average">
          <p className="field-label">Recent average</p>
          {recent.error ? <p className="muted">The recent average did not load.</p>
            : !recentTotals ? <p className="muted">Loading…</p>
            : recentAvg === null ? <p className="muted" data-testid="recent-none">No walking in the last {config.recentAverageDays} days.</p>
            : (
              <>
                <Metric value={fmtLb(recentAvg)} unit="lb" size="md" testId="recent-avg" raw={recentAvg} tag={estimated ? "estimated" : undefined} />
                <p className="muted">
                  {recentTotals.walkingSeconds < enoughSeconds
                    ? `Based on only ${minutesWords(recentTotals.walkingSeconds)} of walking in the last ${config.recentAverageDays} days.`
                    : `Last ${config.recentAverageDays} days, ${durationText(recentTotals.walkingSeconds)} of walking.`}
                </p>
              </>
            )}
        </div>

        <label className="field">
          <span className="field-label">Target average, in pounds</span>
          <input type="number" inputMode="decimal" min="0.1" step="0.1" required value={target} onChange={(e) => setTarget(e.target.value)} data-testid="goal-target" />
        </label>

        <fieldset className="field">
          <legend className="field-label">Direction</legend>
          <div className="choices">
            {(["at_or_under", "at_least"] as Direction[]).map((d) => (
              <label key={d} className="choice">
                <input type="radio" name="direction" value={d} required checked={direction === d} onChange={() => setDirection(d)} data-testid={`goal-direction-${d}`} />
                <span>{directionLabel[d]}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="field-row">
          <label className="field">
            <span className="field-label">From</span>
            <input type="date" required value={start} onChange={(e) => setStart(e.target.value)} data-testid="goal-start" />
          </label>
          <label className="field">
            <span className="field-label">To</span>
            <input type="date" required value={end} min={start} onChange={(e) => setEnd(e.target.value)} data-testid="goal-end" />
          </label>
        </div>
        <p className="muted">The dates start out as next week. One goal can cover each day.</p>

        {error && <p className="form-error" role="alert" data-testid="goal-error">{error}</p>}
        {saved && <p className="form-ok" role="status" data-testid="goal-saved">{saved}</p>}
        <button type="submit" className="button button-ink" disabled={busy} data-testid="goal-submit">{busy ? "Saving…" : "Save goal"}</button>
        <p className="footnote">
          These pounds are measured at the back legs only, so they are less than the full weight on the walker.
          Choose a target from this walker's own past numbers. It cannot be used to follow a weight limit given in pounds.
        </p>
      </form>
    </Card>
  );
}
