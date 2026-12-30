// Small building blocks on the Figma file's tokens (docs/design-spec.md): cards, kickers, numbers with a light unit, pills, chips,
// tables and the designed loading, empty and error states.

import { useEffect, useRef, type ReactNode } from "react";

export function Card({ children, className = "", testId, label, unit }: { children: ReactNode; className?: string; testId?: string; label?: string; unit?: string }) {
  return <section className={`card ${className}`} data-testid={testId} aria-label={label} data-unit={unit}>{children}</section>;
}

/** The small uppercase line at the top of a card, with an optional note on the right. */
export function Kicker({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="kicker-row">
      <h2 className="kicker">{children}</h2>
      {aside && <div className="kicker-aside">{aside}</div>}
    </div>
  );
}

/** A number with a light unit beside it. `raw` goes into data-value so tests can read the unrounded number. */
export function Metric({ value, unit, size = "md", testId, raw, tag }: {
  value: string; unit?: string; size?: "xl" | "lg" | "md" | "sm"; testId?: string; raw?: number | null; tag?: string;
}) {
  return (
    <p className={`metric metric-${size}`}>
      <span className="metric-value" data-testid={testId} data-value={raw === null || raw === undefined ? "" : String(raw)}>{value}</span>
      {unit && <span className="metric-unit">{unit}</span>}
      {tag && <span className="metric-tag">{tag}</span>}
    </p>
  );
}

export function Stat({ label, value, unit, testId, raw, note, noteTestId, noteTitle, tag }: { label: string; value: string; unit?: string; testId?: string; raw?: number | null; note?: string; noteTestId?: string; noteTitle?: string; tag?: string }) {
  return (
    <div className="stat">
      <h3 className="stat-label">{label}</h3>
      <Metric value={value} unit={unit} size="sm" testId={testId} raw={raw} tag={tag} />
      {note && <p className="stat-note" data-testid={noteTestId} title={noteTitle}>{note}</p>}
    </div>
  );
}

export function Chip({ children, tone = "neutral", testId }: { children: ReactNode; tone?: "neutral" | "tint"; testId?: string }) {
  return <span className={`chip chip-${tone}`} data-testid={testId}>{children}</span>;
}

export interface PillOption<T extends string> { value: T; label: string; href?: string }

/** The pill switcher with a dark active pill. Links when options carry an href, buttons otherwise. */
export function Pills<T extends string>({ options, value, onChange, label, size = "md", testId }: {
  options: PillOption<T>[]; value: T; onChange?: (v: T) => void; label: string; size?: "md" | "sm"; testId?: string;
}) {
  const asLinks = options.every((o) => o.href);
  return (
    <div className={`pills pills-${size}`} role={asLinks ? "navigation" : "group"} aria-label={label} data-testid={testId}>
      {options.map((o) => asLinks ? (
        <a key={o.value} href={o.href} className="pill" aria-current={o.value === value ? "page" : undefined}>{o.label}</a>
      ) : (
        <button key={o.value} type="button" className="pill" aria-pressed={o.value === value} onClick={() => onChange?.(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- table (the charts' text alternative)

/** `wideOnly`: shown when the card is at least 620 px wide; "wider": at least 700 px. */
export interface Column { key: string; header: string; numeric?: boolean; wideOnly?: boolean | "wider" }
export interface Row {
  key: string;
  cells: Record<string, ReactNode>;
  highlight?: boolean;
  onSelect?: () => void;
  selectLabel?: string;
  selected?: boolean;
}

export function DataTable({ caption, columns, rows, testId }: { caption: string; columns: Column[]; rows: Row[]; testId?: string }) {
  return (
    <div className="table-wrap">
      <table className="table" data-testid={testId}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={`${c.numeric ? "num" : ""} ${c.wideOnly === "wider" ? "wider-only" : c.wideOnly ? "wide-only" : ""}`}>{c.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={`${r.highlight ? "is-now" : ""} ${r.selected ? "is-selected" : ""}`} data-key={r.key}>
              {columns.map((c, i) => {
                const content = i === 0 && r.onSelect
                  ? <button type="button" className="row-button" onClick={r.onSelect} aria-label={r.selectLabel} aria-pressed={r.selected}>{r.cells[c.key]}</button>
                  : r.cells[c.key];
                const cls = `${c.numeric ? "num" : ""} ${c.wideOnly === "wider" ? "wider-only" : c.wideOnly ? "wide-only" : ""}`;
                return i === 0
                  ? <th key={c.key} scope="row" className={cls}>{content}</th>
                  : <td key={c.key} className={cls} data-col={c.key}>{content}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- states

export function Skeleton({ lines = 3, tall = false }: { lines?: number; tall?: boolean }) {
  return (
    <div className={`card skeleton ${tall ? "skeleton-tall" : ""}`} aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => <span key={i} className="skeleton-line" style={{ width: `${[38, 62, 84, 70][i % 4]}%` }} />)}
    </div>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="stack" role="status" aria-live="polite" data-testid="loading">
      <span className="sr-only">{label}</span>
      <Skeleton lines={3} />
      <Skeleton lines={2} tall />
      <Skeleton lines={2} />
    </div>
  );
}

export function EmptyState({ title, children, testId = "empty" }: { title: string; children?: ReactNode; testId?: string }) {
  return (
    <Card className="state" testId={testId}>
      <span className="state-mark" aria-hidden="true"><Icon name="gap" /></span>
      <h2 className="state-title">{title}</h2>
      {children && <p className="state-text">{children}</p>}
    </Card>
  );
}

export function ErrorState({ error, onRetry, offline }: { error: Error; onRetry?: () => void; offline?: boolean }) {
  // The offline text says the numbers load once connected again: so try again when that happens.
  const wasOffline = useRef(Boolean(offline));
  useEffect(() => {
    if (wasOffline.current && !offline) onRetry?.();
    wasOffline.current = Boolean(offline);
  }, [offline, onRetry]);
  return (
    <Card className="state" testId={offline ? "offline-state" : "error-state"}>
      <span className="state-mark" aria-hidden="true"><Icon name={offline ? "offline" : "alert"} /></span>
      <h2 className="state-title" role="alert">{offline ? "You are offline" : "This did not load"}</h2>
      <p className="state-text">
        {offline
          ? "The numbers are stored online. They will load when this device is connected again."
          : "The app could not reach the database. Nothing has been lost."}
      </p>
      {!offline && <p className="state-detail">{error.message}</p>}
      {onRetry && <button type="button" className="button button-ink" onClick={onRetry}>Try again</button>}
    </Card>
  );
}

// ---------------------------------------------------------------- icons (decorative; every use has a text label)

const PATHS: Record<string, ReactNode> = {
  live: <><path d="M2.5 12h4l2.5-6 4 12 2.5-6h6" /></>,
  trends: <path d="M3 17l5-5 4 3 8-9M15 6h5v5" />,
  goals: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="3.5" /></>,
  walker: <><path d="M7 4h7a3 3 0 013 3v10M7 4v13M7 10h10" /><circle cx="7" cy="19.5" r="1.8" /><path d="M17 17v4" /></>,
  prev: <path d="M14.5 6l-6 6 6 6" />,
  next: <path d="M9.5 6l6 6-6 6" />,
  gap: <><path d="M3 15l4-4 3 2" /><path d="M15 11l2 2 4-5" /><path d="M11.5 12.5h2" strokeDasharray="0.5 3" /></>,
  alert: <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.4v.1" /></>,
  offline: <><path d="M4 4l16 16" /><path d="M8.5 15.5a5 5 0 017 0M5.5 12a9.5 9.5 0 013.2-2.2M12 19.2v.1M14.5 9.2A9.5 9.5 0 0118.5 12" /></>,
  out: <><path d="M10 4H5v16h5" /><path d="M14 8l4 4-4 4M18 12H9" /></>,
};

export function Icon({ name }: { name: keyof typeof PATHS | string }) {
  return (
    <svg className="icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}
