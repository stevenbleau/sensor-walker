import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export interface Async<T> {
  loading: boolean;
  data: T | undefined;
  error: Error | null;
  reload: () => void;
}

/** Runs an async read when `deps` change. A newer run always wins over an older one. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): Async<T> {
  const [state, setState] = useState<{ loading: boolean; data: T | undefined; error: Error | null }>({ loading: true, data: undefined, error: null });
  const [tick, setTick] = useState(0);
  const run = useRef(0);
  useEffect(() => {
    const id = ++run.current;
    setState((s) => ({ loading: true, data: s.data, error: null }));
    fn().then(
      (data) => { if (id === run.current) setState({ loading: false, data, error: null }); },
      (error) => { if (id === run.current) setState({ loading: false, data: undefined, error: error instanceof Error ? error : new Error(String(error)) }); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}

// ---------------------------------------------------------------- hash routing
// The app is a static site under a subpath (GitHub Pages). Routes live in the URL hash, so a
// reload or a shared link always asks the server for the same index.html.

export interface Route { path: string[]; query: URLSearchParams }

function parseHash(): Route {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const [p, q = ""] = raw.split("?");
  return { path: p.split("/").filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(q) };
}

export function navigate(to: string, replace = false) {
  const hash = "#" + (to.startsWith("/") ? to : "/" + to);
  if (replace) window.location.replace(hash);
  else window.location.hash = hash;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

// ---------------------------------------------------------------- small utilities

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return online;
}

export function useStored(key: string, initial: string): [string, (v: string) => void] {
  const [value, setValue] = useState(() => {
    try { return window.localStorage.getItem(key) ?? initial; } catch { return initial; }
  });
  const set = useCallback((v: string) => {
    setValue(v);
    try { window.localStorage.setItem(key, v); } catch { /* private mode: keep it in memory */ }
  }, [key]);
  return [value, set];
}

export function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** The current time, refreshed once a minute, so "today" and the check-in notice stay true. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}
