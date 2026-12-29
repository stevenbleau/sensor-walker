// Session, walker choice and the shell (phone: floating icon nav; wide: sidebar with text labels). Routes are in the hash.

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { Card, Chip, EmptyState, ErrorState, Icon, Kicker, Loading } from "./components/ui";
import { config } from "./config";
import { Ctx, type AppContext } from "./context";
import { fetchAppConfig, fetchWalkers, type Walker } from "./data/queries";
import { isConfigured, supabase } from "./data/supabase";
import { navigate, useAsync, useNow, useOnline, useRoute, useStored } from "./hooks";
import { fmtWhen } from "./lib/format";
import { localDate } from "./lib/tz";
import { GoalsPage } from "./views/Goals";
import { LivePage } from "./views/Live";
import { TrendsPage } from "./views/Trends";
import { WalkerPage } from "./views/WalkerPage";

const TRENDS = new Set(["latest", "day", "week", "month", "year", "custom"]);
const NAV = [
  { key: "live", label: "Live", href: "#/live", icon: "live" },
  { key: "trends", label: "Trends", href: "#/week", icon: "trends" },
  { key: "goals", label: "Goals", href: "#/goals", icon: "goals" },
  { key: "walker", label: "Walker", href: "#/walker", icon: "walker" },
];

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const online = useOnline();

  useEffect(() => {
    if (!isConfigured) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session), () => setSession(null));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  if (!isConfigured) {
    return (
      <Centered>
        <EmptyState title="The app is not set up yet" testId="not-configured">
          It was built without the address of its database. See docs/web.md for how to set it.
        </EmptyState>
      </Centered>
    );
  }
  if (session === undefined) return <Centered><Loading label="Checking sign-in" /></Centered>;
  if (!session) return <Login online={online} />;
  return <Signed session={session} online={online} />;
}

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, true), [to]);
  return <Centered><Loading /></Centered>;
}

function Centered({ children }: { children: ReactNode }) {
  return <main className="centered"><div className="centered-inner">{children}</div></main>;
}

function Brand() {
  return <p className="brand">Sensor walker</p>;
}

// ---------------------------------------------------------------- login

function Login({ online }: { online: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) return setError("Enter your email and password.");
    setBusy(true);
    setError(null);
    try {
      const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (err) setError(err.status === 400 ? "That email and password do not match an account." : "Sign-in did not work. Check the connection and try again.");
    } catch {
      setError("Sign-in did not work. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Centered>
      <Brand />
      <h1 className="page-title">Sign in</h1>
      {!online && <OfflineBanner />}
      <Card testId="login-card">
        <form className="form" onSubmit={submit} noValidate>
          <label className="field">
            <span className="field-label">Email</span>
            <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} data-testid="login-email" />
          </label>
          <label className="field">
            <span className="field-label">Password</span>
            <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} data-testid="login-password" />
          </label>
          {error && <p className="form-error" role="alert" data-testid="login-error">{error}</p>}
          <button type="submit" className="button button-ink" disabled={busy} data-testid="login-submit">{busy ? "Signing in…" : "Sign in"}</button>
        </form>
      </Card>
      <p className="centered-note">Accounts are added by the walker's owner. There is no sign-up.</p>
      <p className="centered-note">A tracking prototype. Not a medical device.</p>
    </Centered>
  );
}

function OfflineBanner() {
  return (
    <div className="banner" role="status" data-testid="offline-banner">
      <Icon name="offline" />
      <p><strong>You are offline.</strong> What is on screen may be out of date. New numbers load when the connection is back.</p>
    </div>
  );
}

// ---------------------------------------------------------------- signed in

function Signed({ session, online }: { session: Session; online: boolean }) {
  const userId = session.user.id;
  const boot = useAsync(async () => {
    const [walkers, appConfig] = await Promise.all([fetchWalkers(), fetchAppConfig()]);
    return { walkers, appConfig };
  }, [userId]);
  const [storedWalker, setStoredWalker] = useStored("sw-walker", "");
  const nowMs = useNow();
  const route = useRoute();
  const signOut = () => { void supabase.auth.signOut(); };

  // Pick up new uploads and check-ins when the page is looked at again.
  useEffect(() => {
    const on = () => { if (document.visibilityState === "visible") boot.reload(); };
    document.addEventListener("visibilitychange", on);
    window.addEventListener("online", boot.reload);
    return () => { document.removeEventListener("visibilitychange", on); window.removeEventListener("online", boot.reload); };
  }, [boot.reload]);

  if (boot.error && !boot.data) {
    return (
      <Centered>
        <Brand />
        {!online && <OfflineBanner />}
        <ErrorState error={boot.error} onRetry={boot.reload} offline={!online} />
        <button type="button" className="button button-outline" onClick={signOut}>Sign out</button>
      </Centered>
    );
  }
  if (!boot.data) return <Centered><Loading /></Centered>;

  const { walkers, appConfig } = boot.data;
  if (walkers.length === 0) {
    return (
      <Centered>
        <Brand />
        <EmptyState title="No walker is linked to this account" testId="no-walker">
          The walker's owner links walkers to accounts. Once one is linked, its numbers appear here.
        </EmptyState>
        <button type="button" className="button button-outline" onClick={signOut} data-testid="sign-out">Sign out</button>
      </Centered>
    );
  }

  const walker = walkers.find((w) => w.id === storedWalker) ?? walkers[0];
  const factor = Number(walker.weight_display_factor) || 1;
  const ctx: AppContext = {
    walker, walkers, selectWalker: setStoredWalker, refreshWalkers: boot.reload, appConfig,
    enoughSeconds: appConfig.enough_data_minutes * 60,
    today: localDate(nowMs, walker.time_zone), nowMs, factor, estimated: Math.abs(factor - 1) > 1e-9,
    email: session.user.email ?? "", online, signOut,
  };

  const first = route.path[0] ?? "";
  const section = first === "live" ? "live" : TRENDS.has(first) ? "trends" : first === "goals" ? "goals" : first === "walker" ? "walker" : null;
  // Sign-in, and any address the app does not know, land on the Live page (Steven, 2026-12-29).
  if (!section) return <Redirect to="/live" />;
  const title = NAV.find((n) => n.key === section)!.label;

  return (
    <Ctx.Provider value={ctx}>
      <div className="shell" key={walker.id}>
        <aside className="sidebar">
          <Brand />
          <p className="sidebar-walker">{walker.label}</p>
          <nav aria-label="Sections" className="sidenav">
            {NAV.map((n) => <a key={n.key} href={n.href} aria-current={n.key === section ? "page" : undefined}>{n.label}</a>)}
          </nav>
          <div className="sidebar-foot">
            <p className="sidebar-email">{ctx.email}</p>
            <button type="button" className="button button-outline button-small" onClick={signOut}>Sign out</button>
          </div>
        </aside>

        <main className="main" id="main">
          <header className="page-head">
            <h1 className="page-title">{title}</h1>
            <div className="page-head-side">
              {walkers.length === 1 && <p className="page-kicker" data-testid="walker-label">{walker.label}</p>}
              {walker.is_simulated && <Chip tone="tint" testId="simulated-label">Simulated data</Chip>}
              {walkers.length > 1 && (
                <label className="walker-picker">
                  <span className="sr-only">Walker</span>
                  <select value={walker.id} onChange={(e) => setStoredWalker(e.target.value)} data-testid="walker-picker">
                    {walkers.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
                  </select>
                </label>
              )}
            </div>
            {/* The Live page puts its status line here, under the title (web/src/views/Live.tsx). Empty on the other pages. */}
            <div className="page-head-status" id="page-head-status" />
          </header>

          {!online && <OfflineBanner />}
          {section !== "goals" && section !== "live" && <CheckInNotice walker={walker} nowMs={nowMs} today={ctx.today} />}
          {section === "live" && <LivePage />}
          {section === "trends" && <TrendsPage route={route} />}
          {section === "goals" && <GoalsPage />}
          {section === "walker" && <WalkerPage />}
          <p className="disclaimer">A tracking prototype. Not a medical device.</p>
        </main>

        <nav aria-label="Sections" className="tabbar">
          {NAV.map((n) => (
            <a key={n.key} href={n.href} aria-label={n.label} title={n.label} aria-current={n.key === section ? "page" : undefined}>
              <Icon name={n.icon} />
            </a>
          ))}
        </nav>
      </div>
    </Ctx.Provider>
  );
}

/** Plan section 8: no check-in for over 2 hours. */
function CheckInNotice({ walker, nowMs, today }: { walker: Walker; nowMs: number; today: string }) {
  if (!walker.last_seen_at) return null;
  const last = Date.parse(walker.last_seen_at);
  if (nowMs - last <= config.staleAfterHours * 3_600_000) return null;
  return (
    <Card className="notice" testId="check-in-notice">
      <Kicker aside={`Last check-in ${fmtWhen(last, walker.time_zone, today).replace(/^Today/, "today").replace(/^Yesterday/, "yesterday")}`}>
        <span className="notice-dot" aria-hidden="true" />No check-in for over {config.staleAfterHours} hours
      </Kicker>
      <p>The walker may be out of power or out of Wi-Fi range. The numbers here are from its last upload. Walks made since then are kept on the walker and appear when it reconnects.</p>
    </Card>
  );
}
