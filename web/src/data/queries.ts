// Every database read and write the app makes (I/O). No arithmetic here: rows go to lib/aggregate.ts.
// The local and hosted APIs cap a response at 1000 rows, so list reads go through `all()`.

import type { DailyRow, Goal, MinuteRow, SampleRow, WalkRow, Direction } from "../lib/aggregate";
import type { LiveFeed } from "../lib/live";
import type { Range } from "../lib/periods";
import { dayEndUtc, dayStartUtc } from "../lib/tz";
import { supabase } from "./supabase";

const PAGE = 1000;

interface Page<T> { data: T[] | null; error: { message: string } | null }

async function all<T>(page: (from: number, to: number) => PromiseLike<Page<T>>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

function one<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}

const iso = (ms: number) => new Date(ms).toISOString();

export interface Walker {
  id: string;
  label: string;
  time_zone: string;
  distance_per_count_mm: number;
  /** 1 or 2: how many front wheels have a sensor. Distance divides the summed counts by this. */
  wheel_sensors: number;
  height_setting: string | null;
  weight_display_factor: number;
  firmware_version: string | null;
  last_seen_at: string | null;
  is_simulated: boolean;
}

// token_hash is not readable, so the columns are named (docs/database.md).
const WALKER_COLUMNS = "id,label,time_zone,distance_per_count_mm,wheel_sensors,height_setting,weight_display_factor,firmware_version,last_seen_at,is_simulated";

export async function fetchWalkers(): Promise<Walker[]> {
  return one(await supabase.from("walkers").select(WALKER_COLUMNS).order("label"));
}

export interface AppConfig { enough_data_minutes: number; sample_retention_days: number; moving_window_seconds: number; min_walk_seconds: number }

export async function fetchAppConfig(): Promise<AppConfig> {
  return one(await supabase.from("app_config").select("enough_data_minutes,sample_retention_days,moving_window_seconds,min_walk_seconds").single());
}

const SUMS = "active_seconds,walking_seconds,weight_sum_left_lb,weight_sum_right_lb,peak_weight_lb,distance_mm";

export function fetchDaily(walkerId: string, range: Range): Promise<DailyRow[]> {
  return all<DailyRow>((from, to) =>
    supabase.from("daily_summaries").select(`day,${SUMS}`).eq("walker_id", walkerId)
      .gte("day", range.start).lte("day", range.end).order("day").range(from, to));
}

/** Minute rows of one local day of the walker. */
export function fetchMinutes(walkerId: string, date: string, timeZone: string): Promise<MinuteRow[]> {
  return all<MinuteRow>((from, to) =>
    supabase.from("minute_summaries").select(`minute_start,${SUMS}`).eq("walker_id", walkerId)
      .gte("minute_start", iso(dayStartUtc(date, timeZone))).lt("minute_start", iso(dayEndUtc(date, timeZone)))
      .order("minute_start").range(from, to));
}

const WALK_COLUMNS = "id,started_at,ended_at,walking_seconds,weight_sum_lb,peak_weight_lb,distance_mm";

/** Walks that started on one local day of the walker. */
export function fetchWalks(walkerId: string, date: string, timeZone: string): Promise<WalkRow[]> {
  return all<WalkRow>((from, to) =>
    supabase.from("walks").select(WALK_COLUMNS).eq("walker_id", walkerId)
      .gte("started_at", iso(dayStartUtc(date, timeZone))).lt("started_at", iso(dayEndUtc(date, timeZone)))
      .order("started_at").range(from, to));
}

/**
 * Walks that started on any local day of a range (the Activity views: a walk is one session).
 * A year of walks is a few thousand small rows, read a thousand at a time.
 */
export function fetchWalksInRange(walkerId: string, range: Range, timeZone: string): Promise<WalkRow[]> {
  return all<WalkRow>((from, to) =>
    supabase.from("walks").select(WALK_COLUMNS).eq("walker_id", walkerId)
      .gte("started_at", iso(dayStartUtc(range.start, timeZone))).lt("started_at", iso(dayEndUtc(range.end, timeZone)))
      .order("started_at").range(from, to));
}

export async function fetchLatestWalk(walkerId: string): Promise<WalkRow | null> {
  const rows = one(await supabase.from("walks").select(WALK_COLUMNS).eq("walker_id", walkerId)
    .order("started_at", { ascending: false }).limit(1)) as WalkRow[];
  return rows[0] ?? null;
}

/** Per-second samples of one walk. Empty once they are older than the retention period. */
export function fetchSamples(walkerId: string, startIso: string, endIso: string): Promise<SampleRow[]> {
  return all<SampleRow>((from, to) =>
    supabase.from("samples").select("t,l,r,lc,rc").eq("walker_id", walkerId)
      .gte("t", startIso).lte("t", endIso).order("t").range(from, to));
}

const GOAL_COLUMNS = "id,walker_id,start_date,end_date,target_lb,direction,created_at,final_avg_lb,final_walking_seconds,result,recorded_at";

export function fetchGoals(walkerId: string): Promise<Goal[]> {
  return all<Goal>((from, to) =>
    supabase.from("goals").select(GOAL_COLUMNS).eq("walker_id", walkerId).order("start_date", { ascending: false }).range(from, to));
}

export async function createGoal(walkerId: string, range: Range, targetLb: number, direction: Direction): Promise<void> {
  const { error } = await supabase.from("goals")
    .insert({ walker_id: walkerId, start_date: range.start, end_date: range.end, target_lb: targetLb, direction });
  if (error) {
    // 23P01: the database's one-goal-per-day rule.
    throw new Error(error.code === "23P01" ? "Another goal already covers some of these dates. Only one goal can cover a day." : error.message);
  }
}

/** Asks the database to work out and store a finished goal's result. Users cannot write it themselves. */
export async function recordGoalResult(goalId: string): Promise<void> {
  const { error } = await supabase.rpc("record_goal_result", { p_goal: goalId });
  if (error) throw new Error(error.message);
}

export interface Baseline { id: string; walker_id: string; name: string; start_date: string; end_date: string; is_active: boolean }
const BASELINE_COLUMNS = "id,walker_id,name,start_date,end_date,is_active";

export async function fetchBaselines(walkerId: string): Promise<Baseline[]> {
  return one(await supabase.from("baselines").select(BASELINE_COLUMNS).eq("walker_id", walkerId).order("created_at"));
}

export async function saveBaseline(walkerId: string, b: { id?: string; name: string; start_date: string; end_date: string; is_active: boolean }): Promise<void> {
  const fields = { name: b.name, start_date: b.start_date, end_date: b.end_date, is_active: b.is_active };
  const { error } = b.id
    ? await supabase.from("baselines").update(fields).eq("id", b.id)
    : await supabase.from("baselines").insert({ walker_id: walkerId, ...fields });
  if (error) throw new Error(error.message);
}

export async function deleteBaseline(id: string): Promise<void> {
  const { error } = await supabase.from("baselines").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

export interface Command {
  id: string;
  type: string;
  status: "pending" | "sent" | "done" | "failed";
  result: Record<string, unknown> | null;
  created_at: string;
  completed_at: string | null;
}

export async function fetchLatestCommand(walkerId: string): Promise<Command | null> {
  const rows = one(await supabase.from("commands").select("id,type,status,result,created_at,completed_at")
    .eq("walker_id", walkerId).eq("type", "zero").order("created_at", { ascending: false }).limit(1)) as Command[];
  return rows[0] ?? null;
}

export async function requestZero(walkerId: string): Promise<void> {
  const { error } = await supabase.from("commands").insert({ walker_id: walkerId, type: "zero" });
  if (error) throw new Error(error.message);
}

export interface HeightChange { t: string; data: { old?: string | null; new?: string | null } }

/** Height setting changes, marked on charts because pounds before and after may not compare (plan section 7). */
export async function fetchHeightChanges(walkerId: string, range: Range, timeZone: string): Promise<HeightChange[]> {
  return one(await supabase.from("events").select("t,data").eq("walker_id", walkerId).eq("type", "height_change")
    .gte("t", iso(dayStartUtc(range.start, timeZone))).lt("t", iso(dayEndUtc(range.end, timeZone))).order("t").limit(50));
}

/**
 * Everything the Live page shows, in one read: the newest reading, the last seconds of samples,
 * the latest walk and today's sums, with the database's own clock (public.live_feed).
 * `after`: only samples newer than this time (the page already holds the earlier ones).
 */
export async function fetchLiveFeed(walkerId: string, after: string | null, seconds: number): Promise<LiveFeed | null> {
  return one(await supabase.rpc("live_feed", { p_walker: walkerId, p_after: after, p_seconds: seconds })) as LiveFeed | null;
}
