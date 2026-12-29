// Distance by bucket as columns of dots (the Telo Trends card): teal for this period, grey for the
// previous period where it was higher, a dark dot on top of today's column, a faint track behind.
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

const MIN_ROWS = 8;

export function DotMatrix({ columns, nowIndex, selectedIndex, onSelect, selectVerb, ariaLabel, unit, step }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const width = Math.max(useWidth(wrap), 220);
  const n = Math.max(columns.length, 1);
  const colW = width / n;
  // Telo: dots about 9 px on a phone, a little larger when the columns have room.
  const d = Math.max(5, Math.min(colW >= 64 ? 12 : colW >= 40 ? 10 : 9, colW - 8));
  const pitch = d + Math.max(2, Math.round(d * 0.3));
  const rows = Math.max(MIN_ROWS, ...columns.map((c) => Math.max(c.dots, c.compareDots ?? 0)));
  const top = 6;
  const dotsH = rows * pitch;
  const height = top + dotsH + 30;
  const cx = (i: number) => (i + 0.5) * colW;
  const cy = (row: number) => top + (rows - 1 - row) * pitch + pitch / 2;

  const widest = Math.max(1, ...columns.map((c) => c.label.length));
  const every = Math.max(1, Math.ceil((widest * 7.2 + 6) / colW));
  const bandW = Math.min(colW - 4, d + 16);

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
            marks.push(<rect key="band" x={cx(i) - bandW / 2} y={top} width={bandW} height={dotsH} rx={Math.min(8, bandW / 2)} className="chart-nodata" data-testid="matrix-nodata" />);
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
          <rect x={selectedIndex * colW + 1} y={0} width={Math.max(colW - 2, 2)} height={height - 2} rx={8} className="chart-selected" />
        )}

        {columns.map((c, i) => (i % every === 0 || i === nowIndex && every === 1) && (
          <text key={c.key} x={Math.min(Math.max(cx(i), c.label.length * 3.7 + 1), width - c.label.length * 3.7 - 1)} y={height - 9} textAnchor="middle" className={i === nowIndex ? "chart-axis matrix-label matrix-label-now" : "chart-axis matrix-label"}>{c.label}</text>
        ))}

        {onSelect && columns.map((c, i) => (
          <rect
            key={c.key} x={i * colW} y={0} width={colW} height={height - 2} rx={8} className="chart-hit matrix-hit"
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
