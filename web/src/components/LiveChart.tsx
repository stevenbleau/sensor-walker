// The Live page's rolling chart: a fixed window of time ending now, one point a second, several
// lines on ONE scale from zero. A second with no reading is left open: lines are never joined
// across a gap and a missing value is never drawn as zero. Sizes are the app's line chart's
// (docs/design-spec.md): a 36 px scale column, the plot 160 high and 8 px from it, 2 px lines.
// The numbers themselves are on the page beside the chart; pointing at the chart reads out a second.

import { useRef, useState, type PointerEvent } from "react";
import { useWidth } from "../hooks";
import { runs, zeroScale, type TimePoint } from "../lib/live";

export interface LiveSeries {
  key: string;
  label: string;
  /** The line's CSS class (color, weight, dash). */
  className: string;
  points: TimePoint[];
}

interface Props {
  series: LiveSeries[];
  /** The window, in milliseconds since 1970: the plot runs from `fromMs` to `toMs` (now). */
  fromMs: number;
  toMs: number;
  /** The smallest top of the axis. */
  atLeast: number;
  unit: string;
  decimals: number;
  /** A second as clock text, for the readout. */
  timeText: (ms: number) => string;
  ariaLabel: string;
  testId: string;
}

const SCALE_W = 36, SCALE_GAP = 8, PLOT_H = 160, LINE_H = 16, LABEL_GAP = 8, BASELINE = 12, NOW_R = 5, LONE_R = 2;

export function LiveChart({ series, fromMs, toMs, atLeast, unit, decimals, timeText, ariaLabel, testId }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const [hoverMs, setHoverMs] = useState<number | null>(null);

  const plotX = SCALE_W + SCALE_GAP;
  const plotW = Math.max(0, width - plotX - NOW_R);
  const height = NOW_R + PLOT_H + LABEL_GAP + LINE_H;
  const top = NOW_R;

  const lines = series.map((s) => ({ ...s, runs: runs(s.points, fromMs) }));
  const values = lines.flatMap((l) => l.runs.flatMap((r) => r.map((p) => p.value)));
  const scale = zeroScale(values.length ? Math.max(...values) : 0, atLeast);
  const x = (ms: number) => plotX + ((ms - fromMs) / (toMs - fromMs)) * plotW;
  const y = (v: number) => top + PLOT_H - (Math.min(v, scale.max) / scale.max) * PLOT_H;

  const lead = lines[0];
  const leadPoints = lead ? lead.runs.flat() : [];
  const last = leadPoints.length ? leadPoints[leadPoints.length - 1] : null;
  const spanSeconds = Math.round((toMs - fromMs) / 1000);
  const ticks = [
    { at: fromMs, label: spanSeconds % 60 === 0 ? `${spanSeconds / 60} min ago` : `${spanSeconds} s ago`, anchor: "start" as const },
    { at: (fromMs + toMs) / 2, label: spanSeconds % 120 === 0 ? `${spanSeconds / 120} min ago` : `${Math.round(spanSeconds / 2)} s ago`, anchor: "middle" as const },
    { at: toMs, label: "now", anchor: "end" as const },
  ];

  // The readout: the second nearest the pointer that has a reading in the leading series.
  const hovered = hoverMs === null ? null : leadPoints.reduce<{ tMs: number; value: number } | null>(
    (best, p) => (Math.abs(p.tMs - hoverMs) <= 1500 && (!best || Math.abs(p.tMs - hoverMs) < Math.abs(best.tMs - hoverMs)) ? p : best), null);
  const valueAt = (l: (typeof lines)[number], tMs: number) => l.runs.flat().find((p) => p.tMs === tMs)?.value ?? null;
  const text = (v: number) => v.toFixed(decimals);

  function onMove(e: PointerEvent<SVGRectElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    setHoverMs(fromMs + ((e.clientX - box.left) / box.width) * (toMs - fromMs));
  }

  return (
    <div className="chart live-chart" ref={ref}>
      {width > 0 && (
        <svg
          width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={ariaLabel} data-testid={testId}
          data-points={leadPoints.length} data-runs={lead ? lead.runs.length : 0} data-last-t={last ? last.tMs : ""} data-to={Math.round(toMs)}
          data-last-x={last ? x(last.tMs).toFixed(1) : ""} data-last-value={last ? last.value : ""} data-max={scale.max}
        >
          {scale.ticks.map((t) => (
            <g key={t}>
              <line className="chart-grid" x1={plotX} x2={plotX + plotW} y1={y(t)} y2={y(t)} />
              <text className="chart-axis" x={SCALE_W} y={y(t) + 4} textAnchor="end">{t.toLocaleString("en-US")}</text>
            </g>
          ))}
          {ticks.map((t) => (
            <text key={t.label} className="chart-axis" x={x(t.at)} y={top + PLOT_H + LABEL_GAP + BASELINE} textAnchor={t.anchor}>{t.label}</text>
          ))}
          {[...lines].reverse().map((l) => l.runs.map((run) => run.length === 1
            ? <circle key={`${l.key}-${run[0].tMs}`} className={`${l.className} live-lone`} data-series={l.key} cx={x(run[0].tMs)} cy={y(run[0].value)} r={LONE_R} />
            : <path key={`${l.key}-${run[0].tMs}`} className={l.className} data-series={l.key} d={run.map((p, i) => `${i ? "L" : "M"}${x(p.tMs).toFixed(1)} ${y(p.value).toFixed(1)}`).join("")} />))}
          {last && toMs - last.tMs <= 2500 && <circle className="chart-now live-now" cx={x(last.tMs)} cy={y(last.value)} r={NOW_R} />}
          {hovered && <line className="chart-marker" x1={x(hovered.tMs)} x2={x(hovered.tMs)} y1={top} y2={top + PLOT_H} />}
          <rect
            className="live-hit" x={plotX} y={top} width={plotW} height={PLOT_H}
            onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHoverMs(null)}
          />
        </svg>
      )}
      <p className="readout" data-testid={`${testId}-readout`}>
        {hovered
          ? <><strong>{timeText(hovered.tMs)}</strong>{" "}{lines.map((l, i) => {
            const v = l.key === lead.key ? hovered.value : valueAt(l, hovered.tMs);
            return `${i ? ", " : ""}${lines.length > 1 ? l.label.toLowerCase() + " " : ""}${v === null ? "no reading" : `${text(v)} ${unit}`}`;
          }).join("")}</>
          : leadPoints.length ? "Touch or point at the chart to read a second." : ""}
      </p>
    </div>
  );
}
