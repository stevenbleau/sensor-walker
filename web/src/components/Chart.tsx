// The app's one chart: a thin teal line, a dark "now" dot, a grey comparison series, dashed goal
// lines for their dates only, and gaps left open. Never draws a missing value as zero.
// A goal is a 1 px dashed line in text; a baseline is a row of round neutral-400 dots, so the two
// are told apart on the chart itself. Each carries its label at its end ("Goal 108 lb or under",
// "Baseline 122.5 lb"), put where it touches no data, no other line or label and not the axis.
// Totals (distance) are drawn as bars from zero instead: teal, the comparison in grey beside them,
// the latest one dark. A bar of zero is a short stub; a missing value is no bar at all.
// Each chart has a Table alternative (see DataTable), so this SVG is described, not read out.
// Sizes are the Figma line chart's (docs/design-spec.md): a 36 px scale column, the plot 160 high and
// 8 px from it, 7 px points, a 10 px dot for now, and under the plot one or two centred lines a column.

import { useEffect, useRef, useState } from "react";
import { useWidth } from "../hooks";

export interface ChartPoint {
  key: string;
  /** Short axis label. */
  label: string;
  /** A second line under the label (the day number under the weekday). */
  sub?: string;
  /** Full label for the readout and for assistive technology. */
  longLabel: string;
  /** Null draws a gap. */
  value: number | null;
  /** Comparison series (grey), lined up by position. */
  compare?: number | null;
  /** Walking seconds behind the value (kept on the point for the tests: sums before dividing). */
  seconds?: number;
  /** An open dot: the value rests on little walking. */
  hollow?: boolean;
  /** Position in bucket units for per-second charts. Default: the middle of its own bucket. */
  x?: number;
  /** A running total only: nothing was recorded in this bucket. The line stays level, the bucket is shaded, no dot. */
  noData?: boolean;
  /** Replaces the value in the point's spoken label. */
  say?: string;
}

export interface ChartLine {
  kind: "goal" | "baseline";
  from: number;
  to: number;
  value: number;
  /** Written on the chart at the line's end, in Body/Small: "Goal 108 lb or under". */
  label?: string;
  /** Used where the full label has no free place: "Goal 108 lb". */
  shortLabel?: string;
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
  /** "line" for averages and rates, "bars" for totals. */
  variant?: "line" | "bars";
  /** The smallest spread of values the axis shows, so a steady series is not blown up. */
  minSpan?: number;
  /** What a missing value is called in a point's label. */
  emptyText?: string;
  /** A value as text with its unit, for labels read by assistive technology. */
  format?: (value: number) => string;
  /** Start the axis at zero (bars always do). For running totals. */
  fromZero?: boolean;
  /** The comparison series as a dashed line with open dots (the "Total so far" chart). */
  compareDashed?: boolean;
  /** False keeps the no-data flag on the points but does not shade them (hours: idle hours are the rule). */
  shadeNoData?: boolean;
  testId?: string;
}

const STEPS = [1, 2, 3, 4, 6, 12, 24, 48];

/** The Figma line chart's measurements, in px. */
const SCALE_W = 36, SCALE_GAP = 8, PLOT_H = 160, POINT_R = 3.5, NOW_R = 5, LINE_H = 16, LABEL_GAP = 8, SUB_GAP = 2;
/** Where a 13 / 16 line's baseline sits below its top. */
const BASELINE = 12;

interface Scale { min: number; max: number; ticks: number[]; decimals: number }

function niceScale(values: number[], minSpan: number, fromZero: boolean): Scale {
  if (!values.length) return { min: 0, max: 1, ticks: [], decimals: 0 };
  const lowest = fromZero ? 0 : Math.min(...values);
  let lo = lowest;
  let hi = Math.max(...values);
  if (hi - lo < minSpan) { if (!fromZero) lo -= minSpan; hi += minSpan; }
  const rough = (hi - lo) / 3;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough * 0.999) ?? 10 * pow;
  let min = fromZero ? 0 : Math.floor((lo - step * 0.15) / step) * step;
  if (min < 0 && lowest >= 0) min = 0; // nothing below zero is drawn unless a reading is
  const max = Math.ceil((hi + step * 0.15) / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let t = min; t <= max + step / 2; t += step) ticks.push(Math.round(t * 1000) / 1000);
  return { min, max, ticks, decimals: step >= 1 ? 0 : step >= 0.1 ? 1 : 2 };
}

const tickText = (t: number, decimals: number) => t.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

// ---------------------------------------------------------------- labels on the goal and baseline lines

interface Box { x: number; y: number; w: number; h: number }
interface Obstacles { segments: [number, number, number, number][]; circles: [number, number, number][]; boxes: Box[] }

/** The label sits 4 px off its own line and keeps 3 px clear of everything else. The room a label of Body/Small takes: about 6.8 px a character at 13 px (a little more than it needs), one 16 px line. */
const LABEL_CHAR_W = 6.8, LABEL_GAP_Y = 4, LABEL_PAD = 3;

let measure: CanvasRenderingContext2D | null | undefined;
/** The width of a label in Body/Small, measured where there is a browser and estimated otherwise, with 4 px to spare. */
function labelWidth(text: string): number {
  if (measure === undefined) {
    measure = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    if (measure) measure.font = '400 13px "Plus Jakarta Sans", system-ui, sans-serif';
  }
  return Math.ceil(measure ? measure.measureText(text).width + 4 : text.length * LABEL_CHAR_W + 2);
}

/** Does the segment touch the box? (Liang and Barsky's clipping test.) */
function segmentHitsBox(x1: number, y1: number, x2: number, y2: number, b: Box): boolean {
  let t0 = 0, t1 = 1;
  const dx = x2 - x1, dy = y2 - y1;
  for (const [p, q] of [[-dx, x1 - b.x], [dx, b.x + b.w - x1], [-dy, y1 - b.y], [dy, b.y + b.h - y1]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}

function circleHitsBox(cx: number, cy: number, r: number, b: Box): boolean {
  const nx = Math.max(b.x, Math.min(cx, b.x + b.w)), ny = Math.max(b.y, Math.min(cy, b.y + b.h));
  return (cx - nx) ** 2 + (cy - ny) ** 2 < r * r;
}

const boxesTouch = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function isFree(box: Box, o: Obstacles): boolean {
  const padded = { x: box.x - LABEL_PAD, y: box.y - LABEL_PAD, w: box.w + 2 * LABEL_PAD, h: box.h + 2 * LABEL_PAD };
  return !o.segments.some((s) => segmentHitsBox(s[0], s[1], s[2], s[3], padded))
    && !o.circles.some((c) => circleHitsBox(c[0], c[1], c[2], padded))
    && !o.boxes.some((b) => boxesTouch(padded, b));
}

/**
 * Where a line's label goes: at the line's end, just above it or just below it; if neither is
 * free, step by step back along the line. Inside the plot, clear of everything in `obstacles`.
 * Null when there is no free place, or the line is under half as long as the label: the label is then left out (the legend still names the line)
 * rather than drawn over data.
 */
export function placeLineLabel(
  text: string, line: { x1: number; x2: number; y: number }, plot: { left: number; right: number; top: number; bottom: number }, obstacles: Obstacles,
): Box | null {
  const w = labelWidth(text);
  const h = LINE_H;
  // A line much shorter than its label (a week's goal on a year of months) is not labeled: the text would not read as its.
  if (plot.right - plot.left < w || line.x2 - line.x1 < w / 2) return null;
  const clamp = (x: number) => Math.min(Math.max(x, plot.left), plot.right - w);
  const atEnd = clamp(line.x2 - w), atStart = clamp(line.x1);
  const xs = [atEnd];
  const steps = Math.max(1, Math.ceil(Math.abs(atStart - atEnd) / 6));
  for (let k = 1; k <= steps; k++) { const x = atEnd + ((atStart - atEnd) * k) / steps; if (Math.abs(x - xs[xs.length - 1]) > 1) xs.push(x); }
  for (const x of xs) {
    for (const y of [line.y - LABEL_GAP_Y - h, line.y + LABEL_GAP_Y]) {
      const box = { x, y, w, h };
      if (y < plot.top || y + h > plot.bottom) continue;
      if (isFree(box, obstacles)) return box;
    }
  }
  return null;
}

/** A bar with a rounded top, standing on the axis. */
function barPath(x: number, w: number, top: number, bottom: number): string {
  const r = Math.max(0, Math.min(6, w / 2, bottom - top));
  return `M${x.toFixed(1)} ${bottom.toFixed(1)}V${(top + r).toFixed(1)}q0 ${-r} ${r} ${-r}h${(w - 2 * r).toFixed(1)}q${r} 0 ${r} ${r}V${bottom.toFixed(1)}Z`;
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
  dense = false, span, ticks, ariaLabel, unit = "lb", variant = "line", minSpan = 1,
  emptyText = "no walking recorded", format, fromZero = false, compareDashed = false, shadeNoData = true, testId = "chart",
}: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const width = Math.max(useWidth(wrap), 240);
  // Labels are measured in the app's font: place them again once it has loaded.
  const [, setFontsReady] = useState(false);
  useEffect(() => { void document.fonts?.ready.then(() => setFontsReady(true)); }, []);
  const bars = variant === "bars";
  const say = format ?? ((v: number) => `${v.toFixed(1)} ${unit}`);

  const values: number[] = [];
  for (const p of points) {
    if (p.value !== null) values.push(p.value);
    if (p.compare !== null && p.compare !== undefined) values.push(p.compare);
  }
  for (const l of lines) values.push(l.value);
  const scale = niceScale(values, minSpan, bars || fromZero);
  const yLabels = scale.ticks.map((t, i) => (i === scale.ticks.length - 1 ? `${tickText(t, scale.decimals)} ${unit}` : tickText(t, scale.decimals)));

  // The scale column is 36 wide, or as wide as its longest label needs (about 7.2 px a character at 13 px).
  const twoLines = !ticks && points.some((p) => p.sub);
  const M = {
    left: Math.max(SCALE_W, Math.ceil(Math.max(0, ...yLabels.map((l) => l.length)) * 7.2)) + SCALE_GAP, right: 12, top: 12,
    bottom: LABEL_GAP + LINE_H + (twoLines ? SUB_GAP + LINE_H : 0),
  };
  const plotW = Math.max(width - M.left - M.right, 40);
  const plotH = PLOT_H;
  const height = M.top + plotH + M.bottom;
  const labelY = M.top + plotH + LABEL_GAP + BASELINE;
  const units = span ?? Math.max(points.length, 1);
  const unitW = plotW / units;
  const X = (u: number) => M.left + u * unitW;
  const Y = (v: number) => M.top + plotH - ((v - scale.min) / (scale.max - scale.min)) * plotH;

  const xs = points.map((p, i) => X(p.x ?? i + 0.5));
  const none = { paths: [] as string[], lone: [] as number[] };
  const main = bars ? none : segments(xs, points.map((p) => (p.value === null ? null : Y(p.value))), dense ? unitW * 1.5 : Infinity);
  const comp = bars ? none : segments(xs, points.map((p) => (p.compare === null || p.compare === undefined ? null : Y(p.compare))), Infinity);

  const widest = Math.max(1, ...points.map((p) => p.label.length));
  const maxLabels = Math.max(2, Math.floor(plotW / (widest * 7.6 + 12)));
  const step = STEPS.find((s) => points.length / s <= maxLabels) ?? Math.ceil(points.length / maxLabels);
  const xTicks: { at: number; label: string; sub?: string }[] = ticks ?? points.map((p, i) => ({ at: i + 0.5, label: p.label, sub: p.sub })).filter((_, i) => i % step === 0);
  const showDots = !bars && !dense && points.length <= 62;
  const r = points.length > 40 ? 2.5 : POINT_R;

  // Labels on the goal and baseline lines: clear of the data, of every line, of each other and of the axis.
  const lineSpans = lines.map((l) => ({ x1: X(l.from), x2: X(l.to), y: Y(l.value) }));
  const obstacles: Obstacles = { segments: [], circles: [], boxes: [] };
  if (lines.some((l) => l.label)) {
    for (const s of lineSpans) obstacles.segments.push([s.x1, s.y, s.x2, s.y]);
    for (const m of markers) obstacles.segments.push([X(m.at), M.top, X(m.at), M.top + plotH]);
    for (const series of [points.map((p) => p.value), points.map((p) => p.compare ?? null)]) {
      let last = -1;
      series.forEach((v, i) => {
        if (v === null) { last = -1; return; }
        obstacles.circles.push([xs[i], Y(v), (i === nowIndex ? NOW_R : r) + 1]);
        if (last >= 0) obstacles.segments.push([xs[last], Y(series[last] as number), xs[i], Y(v)]);
        last = i;
      });
    }
  }
  const plotBox = { left: M.left + 2, right: width - M.right, top: 0, bottom: M.top + plotH - 2 };
  const lineLabels = lines.map((l, i) => {
    if (!l.label || bars) return null;
    // The full label where it fits; the short one where only that fits; none rather than one over the data.
    for (const text of [l.label, l.shortLabel]) {
      const box = text ? placeLineLabel(text, lineSpans[i], plotBox, obstacles) : null;
      if (box) { obstacles.boxes.push(box); return { ...box, text: text as string }; }
    }
    return null;
  });

  // Bars: one per bucket, or two side by side when there is a comparison series.
  const paired = bars && points.some((p) => p.compare !== undefined);
  const group = Math.min(unitW * 0.72, paired ? 44 : 28);
  const gap = paired ? Math.min(2, group * 0.15) : 0;
  const barW = Math.max(paired ? (group - gap) / 2 : group, 1);
  const base = Y(0);
  const barTop = (v: number) => Math.min(Y(v), base - 2); // a total of zero is still a visible stub

  return (
    <div ref={wrap} className="chart">
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label={ariaLabel} data-testid={testId} data-variant={variant} data-unit={unit}>
        <defs>
          <pattern id="sw-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" className="hatch-ground" />
            <line x1="0" y1="0" x2="0" y2="6" className="hatch-line" />
          </pattern>
        </defs>
        {scale.ticks.map((t, i) => (
          <g key={t}>
            {/* As in Figma, one rule: under the plot. The scale's other steps are labels only. */}
            {i === 0 && <line x1={M.left} x2={width - M.right} y1={Y(t)} y2={Y(t)} className="chart-grid" />}
            <text x={M.left - SCALE_GAP} y={Y(t)} className="chart-axis chart-axis-y" textAnchor="end" dominantBaseline="middle">{yLabels[i]}</text>
          </g>
        ))}
        {xTicks.map((t, i) => (
          <g key={t.at}>
            <text
              x={X(t.at)} y={labelY} className={twoLines ? "chart-axis chart-axis-x chart-axis-strong" : "chart-axis chart-axis-x"}
              textAnchor={ticks && i === 0 ? "start" : ticks && i === xTicks.length - 1 ? "end" : "middle"}
            >{t.label}</text>
            {twoLines && t.sub && <text x={X(t.at)} y={labelY + LINE_H + SUB_GAP} className="chart-axis chart-axis-sub" textAnchor="middle">{t.sub}</text>}
          </g>
        ))}

        {shadeNoData && points.map((p, i) => p.noData && (
          <rect key={p.key} x={X(i)} y={M.top} width={unitW} height={plotH} className="chart-nodata" data-testid="chart-nodata" />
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
          <line key={i} x1={X(l.from)} x2={X(l.to)} y1={Y(l.value)} y2={Y(l.value)} className={`chart-line-${l.kind}`} data-testid={`chart-${l.kind}-line`} data-line={i} />
        ))}

        {bars && points.map((p, i) => {
          const left = xs[i] - group / 2;
          return (
            <g key={p.key}>
              {p.compare !== null && p.compare !== undefined && (
                <path d={barPath(left + barW + gap, barW, barTop(p.compare), base)} className="chart-bar-compare" data-testid="chart-bar-compare" data-value={p.compare} />
              )}
              {p.value !== null && (
                <path d={barPath(left, barW, barTop(p.value), base)} className={i === nowIndex ? "chart-bar chart-bar-now" : "chart-bar"} data-testid="chart-bar" data-value={p.value} />
              )}
            </g>
          );
        })}

        {comp.paths.map((d, i) => <path key={i} d={d} className={compareDashed ? "chart-compare chart-compare-dashed" : "chart-compare"} />)}
        {showDots && points.map((p, i) => p.compare !== null && p.compare !== undefined && (
          <circle key={p.key} cx={xs[i]} cy={Y(p.compare)} r={compareDashed ? r - 0.75 : r - 0.5} className={compareDashed ? "chart-compare-dot chart-compare-dot-open" : "chart-compare-dot"} />
        ))}

        {main.paths.map((d, i) => <path key={i} d={d} className="chart-series" data-testid="chart-series" />)}
        {!showDots && main.lone.map((i) => <circle key={i} cx={xs[i]} cy={Y(points[i].value as number)} r={1.5} className="chart-dot" />)}
        {showDots && points.map((p, i) => p.value !== null && i !== nowIndex && !p.noData && (
          <circle key={p.key} cx={xs[i]} cy={Y(p.value)} r={r} className={p.hollow ? "chart-dot chart-dot-hollow" : "chart-dot"} data-testid="chart-dot" />
        ))}
        {!bars && nowIndex !== null && points[nowIndex] && points[nowIndex].value !== null && (
          <circle cx={xs[nowIndex]} cy={Y(points[nowIndex].value as number)} r={NOW_R} className="chart-now" data-testid="chart-now" />
        )}

        {lines.map((l, i) => { const at = lineLabels[i]; return at && (
          <text
            key={i} x={at.x + at.w} y={at.y + BASELINE} textAnchor="end"
            className={`chart-axis chart-line-label chart-line-label-${l.kind}`} data-testid={`chart-${l.kind}-label`} data-line={i}
          >{at.text}</text>
        ); })}

        {onSelect && !dense && points.map((p, i) => (
          <rect
            key={p.key} x={X(i)} y={0} width={unitW} height={height} className="chart-hit" rx={6}
            role="button" tabIndex={0} aria-pressed={i === selectedIndex}
            data-key={p.key} data-value={p.value ?? ""} data-compare={p.compare ?? ""} data-seconds={p.seconds ?? ""} data-nodata={p.noData ? "true" : undefined}
            aria-label={`${p.longLabel}: ${p.say ?? (p.value === null ? emptyText : say(p.value))}. ${selectVerb}.`}
            onClick={() => onSelect(i)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(i); } }}
          />
        ))}
      </svg>
    </div>
  );
}

export type Swatch = "ink" | "series" | "compare" | "compare-dashed" | "goal" | "baseline" | "now" | "hollow" | "marker" | "bar" | "bar-compare" | "bar-now" | "dot" | "dot-compare" | "nodata";

/** The legend's swatches, at the Figma sizes: a 16 by 3 px rounded bar for a line, three 4 by 3 px dashes for a dashed one, a 10 px dot. */
const SWATCH_W: Partial<Record<Swatch, number>> = { dot: 10, "dot-compare": 10, now: 10, hollow: 10, bar: 10, "bar-compare": 10, "bar-now": 10, nodata: 12, marker: 6 };

export function Legend({ items }: { items: { swatch: Swatch; label: string }[] }) {
  return (
    <ul className="legend">
      {items.map((it) => {
        const w = SWATCH_W[it.swatch] ?? 16;
        return (
          <li key={it.label} data-swatch={it.swatch}>
            <svg width={w} height="16" viewBox={`0 0 ${w} 16`} aria-hidden="true" focusable="false">
              {it.swatch === "series" && <rect x="0" y="6.5" width="16" height="3" rx="1.5" className="chart-bar" />}
              {it.swatch === "ink" && <rect x="0" y="6.5" width="16" height="3" rx="1.5" className="chart-bar-now" />}
              {it.swatch === "compare" && <rect x="0" y="6.5" width="16" height="3" rx="1.5" className="chart-bar-compare" />}
              {it.swatch === "compare-dashed" && [0, 6, 12].map((x) => <rect key={x} x={x} y="6.5" width="4" height="3" rx="1" className="swatch-dash" />)}
              {it.swatch === "dot" && <circle cx="5" cy="8" r="5" className="matrix-dot" />}
              {it.swatch === "dot-compare" && <circle cx="5" cy="8" r="5" className="matrix-dot-compare" />}
              {it.swatch === "nodata" && <rect x="0" y="2" width="12" height="12" rx="6" className="chart-nodata" />}
              {it.swatch === "goal" && <line x1="0" x2="16" y1="8" y2="8" className="chart-line-goal" />}
              {it.swatch === "baseline" && <line x1="1.5" x2="16" y1="8" y2="8" className="chart-line-baseline" />}
              {it.swatch === "marker" && <line x1="3" x2="3" y1="2" y2="14" className="chart-marker" />}
              {it.swatch === "now" && <circle cx="5" cy="8" r="5" className="chart-now" />}
              {it.swatch === "bar" && <rect x="0" y="3" width="10" height="10" rx="3" className="chart-bar" />}
              {it.swatch === "bar-compare" && <rect x="0" y="3" width="10" height="10" rx="3" className="chart-bar-compare" />}
              {it.swatch === "bar-now" && <rect x="0" y="3" width="10" height="10" rx="3" className="chart-bar chart-bar-now" />}
              {it.swatch === "hollow" && <circle cx="5" cy="8" r="3" className="chart-dot chart-dot-hollow" />}
            </svg>
            {it.label}
          </li>
        );
      })}
    </ul>
  );
}
