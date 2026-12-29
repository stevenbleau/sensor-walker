// The walker: its status, the Zero button, the optional baseline, and the account.

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Card, Chip, ErrorState, Kicker } from "../components/ui";
import { config } from "../config";
import { useApp } from "../context";
import {
  deleteBaseline, fetchBaselines, fetchDaily, fetchLatestCommand, requestZero, saveBaseline, type Baseline, type Command,
} from "../data/queries";
import { useAsync } from "../hooks";
import { avgWeightLb, rangeTotals } from "../lib/aggregate";
import { fmtLb, fmtRange, fmtWhen, minutesWords } from "../lib/format";
import { periodOf, shiftPeriod } from "../lib/periods";
import { isDate } from "../lib/tz";

export function WalkerPage() {
  const { walker, today, email, signOut } = useApp();
  return (
    <div className="walker-layout" data-testid="walker-page">
      <div className="stack">
        <Card testId="status-card">
          <Kicker aside={walker.is_simulated ? <Chip tone="outline">Simulated data</Chip> : undefined}>Walker</Kicker>
          <h2 className="card-title">{walker.label}</h2>
          <dl className="facts">
            <div><dt>Last check-in</dt><dd data-testid="last-check-in">{walker.last_seen_at ? fmtWhen(Date.parse(walker.last_seen_at), walker.time_zone, today) : "Not yet"}</dd></div>
            <div><dt>Time zone</dt><dd>{walker.time_zone.replace(/_/g, " ")}</dd></div>
            {walker.firmware_version && <div><dt>Firmware</dt><dd>{walker.firmware_version}</dd></div>}
            {walker.height_setting && <div><dt>Height setting</dt><dd>{walker.height_setting}</dd></div>}
          </dl>
          <p className="footnote">Days and hours in this app follow the walker's time zone.</p>
        </Card>
        <ZeroCard />
      </div>
      <div className="stack">
        <BaselineCard />
        <Card testId="account-card">
          <Kicker>Account</Kicker>
          <p className="account-email">{email}</p>
          <button type="button" className="button button-outline" onClick={signOut} data-testid="sign-out">Sign out</button>
        </Card>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- zero

function zeroMessage(c: Command, when: (iso: string) => string): { title: string; text: string } {
  if (c.status === "done") return { title: "Zeroed", text: `The walker zeroed itself ${when(c.completed_at ?? c.created_at)}.` };
  if (c.status === "failed") {
    const reason = typeof c.result?.reason === "string" ? c.result.reason : "it gave no reason";
    return { title: "Not zeroed", text: `The walker did not zero ${when(c.completed_at ?? c.created_at)}: ${reason}. Nothing was changed. You can ask again.` };
  }
  return {
    title: "Waiting for the walker",
    text: `Asked ${when(c.created_at)}. The walker zeroes the next time it connects, which can take up to an hour. Keep hands off it until then.`,
  };
}

function ZeroCard() {
  const { walker, today } = useApp();
  const dialog = useRef<HTMLDialogElement>(null);
  const command = useAsync(() => fetchLatestCommand(walker.id), [walker.id]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = command.data?.status === "pending" || command.data?.status === "sent";

  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(command.reload, config.commandPollSeconds * 1000);
    return () => window.clearInterval(id);
  }, [waiting, command.reload]);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await requestZero(walker.id);
      dialog.current?.close();
      command.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const when = (iso: string) => fmtWhen(Date.parse(iso), walker.time_zone, today).replace(/^Today/, "today at").replace(/^Yesterday/, "yesterday at");
  const message = command.data ? zeroMessage(command.data, when) : null;

  return (
    <Card testId="zero-card">
      <Kicker>Zero</Kicker>
      <p>Zeroing tells the walker what it reads with nothing on it, so the pounds start from an empty walker.</p>
      {command.error && <p className="muted" role="alert">The last zero request did not load.</p>}
      {message && (
        <div className="zero-status" data-testid="zero-status" data-status={command.data?.status} role="status">
          <Chip tone={waiting ? "tint" : "neutral"}>{message.title}</Chip>
          <p>{message.text}</p>
        </div>
      )}
      <button type="button" className="button button-ink" disabled={waiting} onClick={() => dialog.current?.showModal()} data-testid="zero-open">
        {waiting ? "Zero requested" : "Zero the walker"}
      </button>

      <dialog ref={dialog} className="dialog" aria-labelledby="zero-title" data-testid="zero-dialog">
        <h2 id="zero-title" className="card-title">Zero the walker</h2>
        <ul className="steps">
          <li>It runs the next time the walker connects. That can take up to an hour.</li>
          <li>Take your hands off the walker and leave it standing still on the floor until it has zeroed.</li>
          <li>The walker only zeroes if its readings are steady. The result shows here afterwards.</li>
        </ul>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="button button-outline" onClick={() => dialog.current?.close()} data-testid="zero-cancel">Cancel</button>
          <button type="button" className="button button-ink" disabled={busy} onClick={confirm} data-testid="zero-confirm">{busy ? "Asking…" : "Hands are off. Zero it"}</button>
        </div>
      </dialog>
    </Card>
  );
}

// ---------------------------------------------------------------- baseline (optional, only ever set by hand)

function BaselineCard() {
  const { walker, online } = useApp();
  const list = useAsync(() => fetchBaselines(walker.id), [walker.id]);
  const [editing, setEditing] = useState<Baseline | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} offline={!online} />;

  async function act(fn: () => Promise<void>) {
    setError(null);
    try { await fn(); list.reload(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }
  const toggle = (b: Baseline) => act(async () => {
    if (!b.is_active) {
      // At most one baseline is active: turn the other off first.
      for (const other of list.data ?? []) if (other.is_active) await saveBaseline(walker.id, { ...other, is_active: false });
    }
    await saveBaseline(walker.id, { ...b, is_active: !b.is_active });
  });

  return (
    <Card testId="baseline-card">
      <Kicker>Baseline</Kicker>
      {!list.data ? <p className="muted">Loading…</p> : (
        <>
          {list.data.length === 0 && editing === null && (
            <p className="muted" data-testid="no-baseline">No baseline is set. The app tracks without one.</p>
          )}
          {list.data.map((b) => editing !== "new" && editing?.id === b.id ? null : (
            <BaselineRow key={b.id} baseline={b} onToggle={() => toggle(b)} onEdit={() => setEditing(b)} onDelete={() => act(() => deleteBaseline(b.id))} />
          ))}
          {error && <p className="form-error" role="alert">{error}</p>}
          {editing !== null
            ? <BaselineForm key={editing === "new" ? "new" : editing.id} baseline={editing === "new" ? null : editing} others={list.data} onDone={() => { setEditing(null); list.reload(); }} onCancel={() => setEditing(null)} />
            : <button type="button" className="button button-outline" onClick={() => setEditing("new")} data-testid="baseline-add">{list.data.length ? "Add another baseline" : "Set a baseline"}</button>}
          <p className="footnote">A baseline is a week or date range you pick. Its average is drawn on the charts as its own labeled line.</p>
        </>
      )}
    </Card>
  );
}

function BaselineRow({ baseline: b, onToggle, onEdit, onDelete }: { baseline: Baseline; onToggle: () => void; onEdit: () => void; onDelete: () => void }) {
  const { walker, factor, enoughSeconds } = useApp();
  const [confirming, setConfirming] = useState(false);
  const range = { start: b.start_date, end: b.end_date };
  const rows = useAsync(() => fetchDaily(walker.id, range), [walker.id, b.start_date, b.end_date]);
  const totals = rows.data ? rangeTotals(rows.data, range, factor) : null;
  const avg = totals ? avgWeightLb(totals) : null;
  return (
    <div className="baseline-row" data-testid="baseline-row">
      <div className="goal-head">
        <h3 className="goal-title">{b.name}</h3>
        <span data-testid="baseline-avg" data-value={avg ?? ""} className="baseline-avg">{totals ? (avg === null ? "No walking" : `${fmtLb(avg)} lb`) : ""}</span>
      </div>
      <p className="goal-dates">
        {fmtRange(range)}
        {totals && avg !== null && totals.walkingSeconds < enoughSeconds && `. Based on only ${minutesWords(totals.walkingSeconds)} of walking`}
      </p>
      <label className="choice">
        <input type="checkbox" checked={b.is_active} onChange={onToggle} data-testid="baseline-toggle" />
        <span>Show on charts</span>
      </label>
      {confirming ? (
        <div className="row-actions" role="group" aria-label={`Delete ${b.name}?`}>
          <span className="muted">Delete this baseline?</span>
          <button type="button" className="button button-ink button-small" onClick={onDelete} data-testid="baseline-delete-confirm">Delete</button>
          <button type="button" className="button button-outline button-small" onClick={() => setConfirming(false)}>Keep</button>
        </div>
      ) : (
        <div className="row-actions">
          <button type="button" className="button button-outline button-small" onClick={onEdit} data-testid="baseline-edit">Edit</button>
          <button type="button" className="button button-outline button-small" onClick={() => setConfirming(true)} data-testid="baseline-delete">Delete</button>
        </div>
      )}
    </div>
  );
}

function BaselineForm({ baseline, others, onDone, onCancel }: { baseline: Baseline | null; others: Baseline[]; onDone: () => void; onCancel: () => void }) {
  const { walker, today } = useApp();
  const lastWeek = shiftPeriod("week", periodOf("week", today), -1);
  const [name, setName] = useState(baseline?.name ?? "");
  const [start, setStart] = useState(baseline?.start_date ?? lastWeek.start);
  const [end, setEnd] = useState(baseline?.end_date ?? lastWeek.end);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError("Give the baseline a name.");
    if (!isDate(start) || !isDate(end) || start > end) return setError("The end date has to be on or after the start date.");
    setBusy(true);
    setError(null);
    try {
      if (!baseline) {
        for (const other of others) if (other.is_active) await saveBaseline(walker.id, { ...other, is_active: false });
      }
      await saveBaseline(walker.id, { id: baseline?.id, name: name.trim(), start_date: start, end_date: end, is_active: baseline?.is_active ?? true });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit} noValidate data-testid="baseline-form">
      <label className="field">
        <span className="field-label">Name</span>
        <input type="text" maxLength={80} required value={name} onChange={(e) => setName(e.target.value)} data-testid="baseline-name" />
      </label>
      <div className="field-row">
        <label className="field"><span className="field-label">From</span><input type="date" required value={start} max={today} onChange={(e) => setStart(e.target.value)} data-testid="baseline-start" /></label>
        <label className="field"><span className="field-label">To</span><input type="date" required value={end} max={today} onChange={(e) => setEnd(e.target.value)} data-testid="baseline-end" /></label>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="row-actions">
        <button type="submit" className="button button-ink" disabled={busy} data-testid="baseline-save">{baseline ? "Save changes" : "Save baseline"}</button>
        <button type="button" className="button button-outline" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
