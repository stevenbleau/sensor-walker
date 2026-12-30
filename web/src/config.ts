// Every value the web app assumes, in one place (plan section 2, item 4). Nothing here is secret.
// Values the database owns (enough data minutes, sample retention, the moving window) are read from
// public.app_config at run time and are not repeated here.

export const config = {
  /** Weeks run Monday to Sunday. Plan section 8: "On a Wednesday, compare Monday to Wednesday". [assumed] */
  weekStartsOn: 1 as 0 | 1,
  /** Plan section 8: no check-in for over 2 hours shows the notice. */
  staleAfterHours: 2,
  /** Plan section 8: a custom range charts by month when it is longer than 3 months. */
  customMonthlyAboveDays: 92,
  /** Decimals for pounds. One decimal, so a week's change on this walker is visible. [assumed] */
  weightDecimals: 1,
  speedDecimals: 1,
  /** Distances under this many feet are shown in feet, longer ones in miles. [assumed] */
  feetBelow: 1000,
  /**
   * Latest view, speed chart: each point is the speed over this many seconds centered on it.
   * One wheel count is about 50 mm, so plain per-second speed moves in coarse steps. [assumed]
   */
  latestSpeedWindowSeconds: 5,
  /** Which number leads each view when the URL names none. Steven, 2026-12-28: distance. */
  defaultMetric: "distance" as "distance" | "speed" | "weight" | "activity",
  /**
   * Activity (Steven, 2026-12-29): one stored walk is called a session on the Activity views.
   * The word lives here only, so it can change in one line. The rule for what a walk is belongs to
   * the database (app_config: walk_gap_seconds, min_walk_seconds). [assumed]
   */
  sessionWord: { one: "session", many: "sessions" },
  /** Activity chart: walking time for each bucket is drawn in minutes until the largest bucket reaches this many minutes, then in hours. [assumed] */
  activityHoursFromMinutes: 120,
  /** Distance by bucket is a dot matrix up to this many buckets (a week, a year by month); beyond it, the running total alone. [assumed] */
  dotMatrixMaxBuckets: 12,
  /**
   * One dot of the dot matrix is a round number (1, 2, 2.5 or 5 times a power of ten), chosen so the
   * tallest column is as near to this many dots as round numbers allow: 7 to 13 in practice. [assumed]
   */
  dotMatrixMinDots: 8,
  dotMatrixMaxDots: 12,
  /** A goal's dates default to next week (plan section 8). */
  goalDefault: "next_week" as const,
  /** The recent average shown beside the goal input covers this many days up to today. [assumed] */
  recentAverageDays: 14,
  /** How often the Zero card looks for the walker's answer while a command is waiting. */
  commandPollSeconds: 20,
  /** Live page: how often it reads the newest reading while the tab is in view. The walker sends one a second. [assumed] */
  livePollSeconds: 1,
  /** Live page: a reading older than this is no longer shown as current; it is marked as the last known reading. [assumed] */
  liveFreshSeconds: 5,
  /** Live page: the rolling chart covers this many seconds. Steven, 2026-12-29: the last two minutes. */
  liveWindowSeconds: 120,
  /** Live page: every this many seconds the whole window is read again, so samples that arrived late and out of order are picked up. [assumed] */
  liveFullReadSeconds: 15,
  /** Live page: speed is the distance over this many seconds up to now, divided by the walking seconds in them. [assumed] */
  liveSpeedWindowSeconds: 5,
  /** Live page: the smallest top of the chart axes, so a few pounds or a slow step do not fill the chart. [assumed] */
  liveChartMinLb: 20,
  liveChartMinMph: 1,
  liveChartMinFt: 30,
  /**
   * Plan section 5, normal variation: measured in the repeatability test (milestone 7).
   * Null until the owner supplies it; then shown as a note by the weight.
   */
  normalVariationLb: null as number | null,
  mmPerFoot: 304.8,
  feetPerMile: 5280,
};
