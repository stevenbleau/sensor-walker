// Distance by bucket as columns of dots (the Telo Trends card): teal for this period, grey for the
// previous period where it was higher, a dark dot on top of today's column, a faint track behind.
// Sizes are the Figma dot matrix's (docs/design-spec.md).
// A bucket with no data has no track and is shaded instead: a gap, never a column of zero.
// The Table button beside it shows the same numbers, so this SVG is described, not read out.

import { useRef } from "react";
import { useWidth } from "../hooks";

export interface MatrixColumn {
  key: string;
  label: string;
  longLabel: string;
  /** The distance in the chart's unit. Null: no data. */
  value: number | null;
  dots: number;
  /** The previous period's same bucket. Undefined: there is no previous series. */
  compare?: number | null;
  compareDots?: number;
  noData: boolean;
  /** What the column says to assistive technology, with its unit. */
  say: string;
}

interface Props {
  columns: MatrixColumn[];
  /** The column that holds today: its top dot is dark and its label is strong. */
  nowIndex: number | null;
  selectedIndex: number | null;
  onSelect?: (index: number) => void;
  selectVerb: string;
  ariaLabel: string;
  unit: string;
  /** What one dot stands for, in `unit`. */
  step: number;
}

/** The Figma dot matrix, in px: 10 px dots 2 px apart in 24 px columns, at least 8 dots tall, the label 6 px under them in a 13 / 16 line. */
const MIN_ROWS = 8, DOT = 10, DOT_GAP = 2, COLUMN = 24, LABEL_GAP = 6, LINE_H = 16, BASELINE = 12;

export function DotMatrix({ columns, nowIndex, selectedIndex, onSelect, selectVerb, ariaLabel, unit, step }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const width = Math.max(useWidth(wrap), 220);
  const n = Math.max(columns.length, 1);
  const d = DOT;
  const pitch = DOT + DOT_GAP;
  const rows = Math.max(MIN_ROWS, ...columns.map((c) => Math.max(c.dots, c.compareDots ?? 0)));
  const dotsH = rows * pitch - DOT_GAP;
  const height = dotsH + LABEL_GAP + LINE_H;

  // The columns are spread across the card's inner width: the first and the last sit at its edges,
  // moved in only as far as their labels need to stay inside (about 4.6 px a character from the middle).
  const widest = Math.max(1, ...columns.map((c) => c.label.length));
  const inset = Math.min(width / (2 * n), Math.max(COLUMN / 2, Math.ceil(widest * 4.6) + 1));
  const spacing = n > 1 ? (width - 2 * inset) / (n - 1) : width;
  const cx = (i: number) => (n > 1 ? inset + i * spacing : width / 2);
  const cy = (row: number) => (rows - 1 - row) * pitch + d / 2;
  /** Each column's share of the width, for its button: from halfway to the column before to halfway to the next. */
  const left = (i: number) => (i === 0 ? 0 : cx(i) - spacing / 2);
  const right = (i: number) => (i === n - 1 ? width : cx(i) + spacing / 2);

  /** Where a column's label is drawn: under the column, moved in at the edges so it stays inside the drawing. */
  const labelX = (i: number) => Math.min(Math.max(cx(i), columns[i].label.length * 4.6 + 1), width - columns[i].label.length * 4.6 - 1);
  // Every label if they fit, else every second, third…: the first step at which no two labels drawn touch,
  // counting the ones moved in at the edges.
  const room = widest * 7.6 + 6;
  let every = Math.max(1, Math.ceil(room / spacing));
  const fits = (step: number) => columns.every((_, i) => i % step !== 0 || i + step >= columns.length || labelX(i + step) - labelX(i) >= room - 1);
  while (every < n && !fits(every)) every++;
  const bandW = Math.min(spacing, COLUMN);
  const selectedW = Math.max(Math.min(spacing - 2, COLUMN + 16), 2);

  return (
    <div ref={wrap} className="chart">
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label={ariaLabel} data-testid="dot-matrix" data-unit={unit} data-step={step} data-rows={rows}>
        <defs>
          <pattern id="sw-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" className="hatch-ground" />
            <line x1="0" y1="0" x2="0" y2="6" className="hatch-line" />
          </pattern>
        </defs>
        {columns.map((c, i) => {
          const marks = [];
          if (c.noData) {
            marks.push(<rect key="band" x={cx(i) - bandW / 2} y={0} width={bandW} height={dotsH} rx={bandW / 2} className="chart-nodata" data-testid="matrix-nodata" />);
          }
          for (let row = 0; row < rows; row++) {
            const cls = row < c.dots ? (i === nowIndex && row === c.dots - 1 ? "matrix-dot matrix-dot-now" : "matrix-dot")
              : row < (c.compareDots ?? 0) ? "matrix-dot-compare"
              : c.noData ? null : "matrix-track";
            if (cls) marks.push(<circle key={row} cx={cx(i)} cy={cy(row)} r={d / 2} className={cls} />);
          }
          return <g key={c.key} data-col={i}>{marks}</g>;
        })}

        {selectedIndex !== null && columns[selectedIndex] && (
          <rect x={cx(selectedIndex) - selectedW / 2} y={-4} width={selectedW} height={height + 8} rx={6} className="chart-selected" />
        )}

        {columns.map((c, i) => (i % every === 0 || i === nowIndex && every === 1) && (
          <text key={c.key} x={labelX(i)} y={dotsH + LABEL_GAP + BASELINE} textAnchor="middle" className={i === nowIndex ? "chart-axis matrix-label matrix-label-now" : "chart-axis matrix-label"}>{c.label}</text>
        ))}

        {onSelect && columns.map((c, i) => (
          <rect
            key={c.key} x={left(i)} y={0} width={right(i) - left(i)} height={height} rx={6} className="chart-hit matrix-hit"
            role="button" tabIndex={0} aria-pressed={i === selectedIndex}
            data-key={c.key} data-value={c.value ?? ""} data-compare={c.compare ?? ""} data-dots={c.dots} data-compare-dots={c.compareDots ?? ""} data-nodata={c.noData ? "true" : undefined}
            aria-label={`${c.longLabel}: ${c.say}. ${selectVerb}.`}
            onClick={() => onSelect(i)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(i); } }}
          />
        ))}
      </svg>
    </div>
  );
}
