// One goal and where it stands: before it starts, during ("116 lb so far, goal: 120 lb or under"),
// and at the end (final average, met or not met, or not enough walking). Neutral colors throughout.

import { useEffect } from "react";
import { useApp } from "../context";
import { fetchDaily, recordGoalResult } from "../data/queries";
import { useAsync } from "../hooks";
import { goalProgress, goalRange, type Goal, type GoalProgress } from "../lib/aggregate";
import { fmtDay, fmtLb, goalDates, goalPhrase, minutesWords } from "../lib/format";
import { Chip } from "./ui";

export function goalSentence(goal: Goal, p: GoalProgress, factor: number): string {
  const target = goalPhrase(goal.direction, goal.target_lb * factor);
  if (p.phase === "upcoming") return `Starts ${fmtDay(goal.start_date)}. Goal: ${target}.`;
  if (p.phase === "active") {
    if (p.avgLb === null) return `No walking yet in this period. Goal: ${target}.`;
    const few = p.enough ? "" : ` Based on only ${minutesWords(p.totals.walkingSeconds)} of walking.`;
    return `${fmtLb(p.avgLb)} lb so far, goal: ${target}.${few}`;
  }
  if (p.result === "not_enough_walking") {
    return p.avgLb === null
      ? `Not enough walking to say: none was recorded in the period. Goal: ${target}.`
      : `Not enough walking to say: ${minutesWords(p.totals.walkingSeconds)} in the period, average ${fmtLb(p.avgLb)} lb. Goal: ${target}.`;
  }
  return `Final average ${fmtLb(p.avgLb)} lb. Goal ${p.result === "met" ? "met" : "not met"}: ${target}.`;
}

const PHASE_CHIP: Record<string, string> = { upcoming: "Not started", active: "In progress" };
const RESULT_CHIP: Record<string, string> = { met: "Met", not_met: "Not met", not_enough_walking: "Not enough walking" };

/**
 * Works out a goal's progress. A finished goal without a stored result asks the database to
 * record it (once); the stored result is what is shown from then on.
 */
export function useGoalProgress(goal: Goal, onRecorded?: () => void) {
  const { walker, today, enoughSeconds, factor } = useApp();
  const ended = today > goal.end_date;
  const needsRows = today >= goal.start_date && !goal.result;
  const daily = useAsync(() => (needsRows ? fetchDaily(walker.id, goalRange(goal)) : Promise.resolve([])), [walker.id, goal.id, goal.result, needsRows, today]);

  useEffect(() => {
    if (!ended || goal.result) return;
    let live = true;
    recordGoalResult(goal.id).then(() => { if (live) onRecorded?.(); }, () => { /* shown as computed; recorded on a later visit */ });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goal.id, goal.result, ended]);

  const progress = daily.data ? goalProgress(goal, daily.data, today, enoughSeconds, factor) : null;
  return { progress, loading: daily.loading && !daily.data, error: daily.error };
}

export function GoalItem({ goal, onRecorded, compact = false }: { goal: Goal; onRecorded?: () => void; compact?: boolean }) {
  const { factor } = useApp();
  const { progress: p, loading, error } = useGoalProgress(goal, onRecorded);
  return (
    <div
      className={`goal-item ${compact ? "goal-item-compact" : ""}`} data-testid="goal-item" data-goal={goal.id}
      data-phase={p?.phase ?? ""} data-result={p?.result ?? ""} data-recorded={p?.recorded ? "yes" : "no"}
      data-avg={p?.avgLb ?? ""}
    >
      <div className="goal-head">
        <h3 className="goal-title">{goalPhrase(goal.direction, goal.target_lb * factor).replace(/^a/, "A")}</h3>
        {p && <Chip tone={p.phase === "active" ? "tint" : "neutral"} testId="goal-chip">{p.phase === "ended" ? RESULT_CHIP[p.result ?? "not_met"] : PHASE_CHIP[p.phase]}</Chip>}
      </div>
      <p className="goal-dates">{goalDates(goal)}</p>
      {loading && <p className="muted">Working out the average…</p>}
      {error && <p className="muted">The average for this goal did not load.</p>}
      {p && <p className="goal-text" data-testid="goal-text">{goalSentence(goal, p, factor)}</p>}
    </div>
  );
}
