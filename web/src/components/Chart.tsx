// The app's one chart: a thin teal line, a dark "now" dot, a grey comparison series, dashed goal
// lines for their dates only, and gaps left open. Never draws a missing value as zero.
// Each chart has a Table alternative (see DataTable), so this SVG is described, not read out.

import { useRef } from "react";
import { useWidth } from "../hooks";

export interface ChartPoint {
  key: string;
  /** Short axis label. */
  label: string;
  /** Full label for the readout and for assistive technology. */
  longLabel: string;
  /** Null draws a gap. */
  value: number | null;
  /** Comparison series (grey), lined up by position. */
  compare?: number | null;
  /** An open dot: the value rests on little walking. */
  hollow?: boolean;
  /** Position in bucket units for per-second charts. Default: the middle of its own bucket. */
  x?: number;
}

export interface ChartLine {
  kind: "goal" | "baseline";
  from: number;
  to: number;
  value: number;
}

export interface ChartMarker { at: number; label: string }

interface Props {
  points: ChartPoint[];
  lines?: ChartLine[];
  markers?: ChartMarker[];
  /** Index of the point that gets the dark "now" dot. */
  nowIndex?: number | null;
  selectedIndex?: number | null;
  onSelect?: (index: number) => void;
  /** What the buttons do, for their labels: "Show walks", "Open month". */
  selectVerb?: string;
  /** Per-second data: a plain line, no dots, no buttons. */
  dense?: boolean;
  /** Width in bucket units for dense charts. */
  span?: number;
  ticks?: { at: number; label: string }[];
  ariaLabel: string;
  unit?: string;
  height?: number;
}

const STEPS = [1, 2, 3, 4, 6, 12, 24, 48];

function niceScale(values: number[]): { min: number; max: number; ticks: number[] } {
  if (!values.length) return { min: 0, max: 1, ticks: [] };
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi - lo < 1) { lo -= 1; hi += 1; }
  const rough = (hi - lo) / 3;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough) ?? 10 * pow;
  let min = Math.floor((lo - step * 0.15) / step) * step;
  if (min < 0 && lo >= 0) min = 0; // pounds below zero are never drawn unless a reading is
  const max = Math.ceil((hi + step * 0.15) / step) * step;
  const ticks: number[] = [];
  for (let t = min; t <= max + step / 2; t += step) ticks.push(Math.round(t * 1000) / 1000);
  return { min, max, ticks };
}

/** Path segments broken at gaps. A lone point between gaps is returned as a dot. */
function segments(xs: number[], ys: (number | null)[], breakOver: number): { paths: string[]; lone: number[] } {
  const paths: string[] = [];
  const lone: number[] = [];
  let run: number[] = [];
  const flush = () => {
    if (run.length === 1) lone.push(run[0]);
    else if (run.length > 1) paths.push(run.map((i, k) => `${k ? "L" : "M"}${xs[i].toFixed(1)} ${(ys[i] as number).toFixed(1)}`).join(" "));
    run = [];
  };
  ys.forEach((y, i) => {
    if (y === null) return flush();
    if (run.length && xs[i] - xs[run[run.length - 1]] > breakOver) flush();
    run.push(i);
  });
  flush();
  return { paths, lone };
}

export function Chart({
  points, lines = [], markers = [], nowIndex = null, selectedIndex = null, onSelect, selectVerb = "Select",
  dense = false, span, ticks, ariaLabel, unit = "lb", height = 200,
}: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const width = Math.max(useWidth(wrap), 240);

  const M = { left: 48, right: 12, top: 12, bottom: 28 };
  const plotW = width - M.left - M.right;
  const plotH = height - M.top - M.bottom;
  const units = span ?? Math.max(points.length, 1);
  const unitW = plotW / units;

  const values: number[] = [];
  for (const p of points) {
    if (p.value !== null) values.push(p.value);
    if (p.compare !== null && p.compare !== undefined) values.push(p.compare);
  }
  for (const l of lines) values.push(l.value);
  const scale = niceScale(values);
  const X = (u: number) => M.left + u * unitW;
  const Y = (v: number) => M.top + plotH - ((v - scale.min) / (scale.max - scale.min)) * plotH;

  const xs = points.map((p, i) => X(p.x ?? i + 0.5));
  const main = segments(xs, points.map((p) => (p.value === null ? null : Y(p.value))), dense ? unitW * 1.5 : Infinity);
  const comp = segments(xs, points.map((p) => (p.compare === null || p.compare === undefined ? null : Y(p.compare))), Infinity);

  const widest = Math.max(1, ...points.map((p) => p.label.length));
  const maxLabels = Math.max(2, Math.floor(plotW / (widest * 7 + 12)));
  const step = STEPS.find((s) => points.length / s <= maxLabels) ?? Math.ceil(points.length / maxLabels);
  const xTicks = ticks ?? points.map((p, i) => ({ at: i + 0.5, label: p.label })).filter((_, i) => i % step === 0);
  const showDots = !dense && points.length <= 62;
  const r = points.length > 40 ? 2.5 : 3.5;

  return (
    <div ref={wrap} className="chart">
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label={ariaLabel}>
        {scale.ticks.map((t) => (
          <g key={t}>
            <line x1={M.left} x2={width - M.right} y1={Y(t)} y2={Y(t)} className="chart-grid" />
            <text x={M.left - 8} y={Y(t)} className="chart-axis" textAnchor="end" dominantBaseline="middle">{t === scale.ticks[scale.ticks.length - 1] ? `${t} ${unit}` : t}</text>
          </g>
        ))}
        {xTicks.map((t, i) => (
          <text
            key={t.at} x={X(t.at)} y={height - 8} className="chart-axis"
            textAnchor={ticks && i === 0 ? "start" : ticks && i === xTicks.length - 1 ? "end" : "middle"}
          >{t.label}</text>
        ))}

        {selectedIndex !== null && points[selectedIndex] && (
          <rect x={X(selectedIndex) + 1} y={M.top - 4} width={Math.max(unitW - 2, 2)} height={plotH + 8} rx={6} className="chart-selected" />
        )}

        {markers.map((m) => (
          <g key={m.at}>
            <line x1={X(m.at)} x2={X(m.at)} y1={M.top} y2={M.top + plotH} className="chart-marker" />
            <title>{m.label}</title>
          </g>
        ))}

        {lines.map((l, i) => (
          <line key={i} x1={X(l.from)} x2={X(l.to)} y1={Y(l.value)} y2={Y(l.value)} className={`chart-line-${l.kind}`} data-testid={`chart-${l.kind}-line`} />
        ))}

        {comp.paths.map((d, i) => <path key={i} d={d} className="chart-compare" />)}
        {showDots && points.map((p, i) => p.compare !== null && p.compare !== undefined && (
          <circle key={p.key} cx={xs[i]} cy={Y(p.compare)} r={r - 0.5} className="chart-compare-dot" />
        ))}

        {main.paths.map((d, i) => <path key={i} d={d} className="chart-series" data-testid="chart-series" />)}
        {!showDots && main.lone.map((i) => <circle key={i} cx={xs[i]} cy={Y(points[i].value as number)} r={1.5} className="chart-dot" />)}
        {showDots && points.map((p, i) => p.value !== null && i !== nowIndex && (
          <circle key={p.key} cx={xs[i]} cy={Y(p.value)} r={r} className={p.hollow ? "chart-dot chart-dot-hollow" : "chart-dot"} data-testid="chart-dot" />
        ))}
        {nowIndex !== null && points[nowIndex] && points[nowIndex].value !== null && (
          <circle cx={xs[nowIndex]} cy={Y(points[nowIndex].value as number)} r={5.5} className="chart-now" data-testid="chart-now" />
        )}

        {onSelect && !dense && points.map((p, i) => (
          <rect
            key={p.key} x={X(i)} y={0} width={unitW} height={height - 4} className="chart-hit" rx={6}
            role="button" tabIndex={0} aria-pressed={i === selectedIndex}
            aria-label={`${p.longLabel}: ${p.value === null ? "no walking recorded" : `${p.value.toFixed(1)} ${unit}`}. ${selectVerb}.`}
            onClick={() => onSelect(i)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(i); } }}
          />
        ))}
      </svg>
    </div>
  );
}

export type Swatch = "series" | "compare" | "goal" | "baseline" | "now" | "hollow" | "marker";

export function Legend({ items }: { items: { swatch: Swatch; label: string }[] }) {
  return (
    <ul className="legend">
      {items.map((it) => (
        <li key={it.label}>
          <svg width="22" height="12" aria-hidden="true" focusable="false">
            {it.swatch === "series" && <line x1="1" x2="21" y1="6" y2="6" className="chart-series" />}
            {it.swatch === "compare" && <line x1="1" x2="21" y1="6" y2="6" className="chart-compare" />}
            {it.swatch === "goal" && <line x1="1" x2="21" y1="6" y2="6" className="chart-line-goal" />}
            {it.swatch === "baseline" && <line x1="1" x2="21" y1="6" y2="6" className="chart-line-baseline" />}
            {it.swatch === "marker" && <line x1="11" x2="11" y1="0" y2="12" className="chart-marker" />}
            {it.swatch === "now" && <circle cx="11" cy="6" r="4.5" className="chart-now" />}
            {it.swatch === "hollow" && <circle cx="11" cy="6" r="3.5" className="chart-dot chart-dot-hollow" />}
          </svg>
          {it.label}
        </li>
      ))}
    </ul>
  );
}
