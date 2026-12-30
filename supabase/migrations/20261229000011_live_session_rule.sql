-- Sensor walker, live feed: one meaning of "session" everywhere (Steven, 2026-12-29: asked whether
-- the Live page's "This session" should use the same session rule as Activity, "Yes, same rule").
--
-- Until now `session` in live_feed was one stretch of the walker being AWAKE. Activity's session
-- is one stored walk (public.walks). From here on `session` is the walker's current or most recent
-- session under the rule of public.walks, with the same values of app_config (never copied here):
--   walking seconds whose distance apart is at most walk_gap_seconds are one session; a longer
--   break ends it; fewer than min_walk_seconds walking seconds are not a session
--   (rebuild_summaries, 20261228000008_wheel_sensors.sql).
--
-- The stored walk is read as it is: `ingest` rebuilds the walks around every upload that brings a
-- sample, in the same transaction, so with one upload a second the latest row of public.walks is
-- at most that second behind the walker. Reading the row, not re-deriving it, is what makes the
-- Live page and the Activity list show the same start and the same distance.
--
--   session.started_at        the first walking second
--   session.ended_at          null while a walking second now would still join it (now is at most
--                             walk_gap_seconds after its last walking second): "this session".
--                             After that, its last walking second: "last session"
--   session.distance_mm       the stored walk's distance
--   session.walking_seconds   its length: the stored walk's walking seconds          (new key)
--   session.counted           true for a stored walk                                 (new key)
--
-- The first seconds of a walk are not a stored walk yet (under min_walk_seconds). So that the
-- number does not stay on the previous session while someone is walking, that stretch is returned
-- too, marked `counted: false`: the walking seconds since the last break of over walk_gap_seconds,
-- grouped exactly as rebuild_summaries groups them, with distance by the same formula over the
-- same samples. When it reaches min_walk_seconds it is the stored walk, with the same start and
-- the same distance, so the number never steps back. If the gap passes first it was not a
-- session, and `session` is the last stored walk again.
--
-- Only live_feed changes. `server_now`, `walk_gap_seconds`, `last_seen_at`, `live`, `samples`,
-- `walk`, `session` (started_at, ended_at, distance_mm) and `today` keep their names and shapes,
-- so a web app built before this still works. It still runs with the caller's rights: Row Level
-- Security decides, and a walker the caller has no access to gives null. The signature, the
-- grants, `ingest` and the upload contract are unchanged.

create or replace function public.live_feed(p_walker uuid, p_after timestamptz default null, p_seconds integer default 120)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'server_now', now(),
    'walk_gap_seconds', c.walk_gap_seconds,
    'last_seen_at', w.last_seen_at,
    'live', (select to_jsonb(v) - 'walker_id' from public.walker_live v where v.walker_id = w.id),
    'samples', coalesce((
      select jsonb_agg(jsonb_build_object('t', s.t, 'l', s.l, 'r', s.r, 'lc', s.lc, 'rc', s.rc) order by s.t)
      from public.samples s
      where s.walker_id = w.id
        and s.t > now() - make_interval(secs => least(greatest(coalesce(p_seconds, 120), 1), 600))
        and (p_after is null or s.t > p_after)), '[]'::jsonb),
    'walk', case when k.started_at is not null then
      jsonb_build_object('started_at', k.started_at, 'ended_at', k.ended_at,
                         'walking_seconds', k.walking_seconds, 'distance_mm', k.distance_mm) end,
    'session', case
      -- Walking that is not a stored walk yet, and could still become one.
      when p.started_at is not null
       and p.walking_seconds < c.min_walk_seconds
       and now() - p.ended_at <= make_interval(secs => c.walk_gap_seconds)
       and (k.ended_at is null or p.started_at - k.ended_at > make_interval(secs => c.walk_gap_seconds))
      then jsonb_build_object('started_at', p.started_at, 'ended_at', null,
                              'distance_mm', p.counts / w.wheel_sensors::numeric * w.distance_per_count_mm,
                              'walking_seconds', p.walking_seconds, 'counted', false)
      -- The latest stored walk: going on while a walking second now would still join it.
      when k.started_at is not null
      then jsonb_build_object('started_at', k.started_at,
                              'ended_at', case when now() - k.ended_at <= make_interval(secs => c.walk_gap_seconds)
                                               then null else k.ended_at end,
                              'distance_mm', k.distance_mm,
                              'walking_seconds', k.walking_seconds, 'counted', true)
      end,
    'today', (
      select jsonb_build_object(
        'date', d.day::text,
        'active_seconds', coalesce(sum(m.active_seconds), 0),
        'walking_seconds', coalesce(sum(m.walking_seconds), 0),
        'weight_sum_left_lb', coalesce(sum(m.weight_sum_left_lb), 0),
        'weight_sum_right_lb', coalesce(sum(m.weight_sum_right_lb), 0),
        'distance_mm', coalesce(sum(m.distance_mm), 0))
      from (select (now() at time zone w.time_zone)::date as day) d
      left join public.minute_summaries m
        on m.walker_id = w.id
       and m.minute_start >= (d.day::timestamp at time zone w.time_zone)
       and m.minute_start < ((d.day + 1)::timestamp at time zone w.time_zone)
      group by d.day)
  )
  from public.walkers w
  cross join public.app_config c
  -- The latest stored walk.
  left join lateral (
    select x.started_at, x.ended_at, x.walking_seconds, x.distance_mm
    from public.walks x where x.walker_id = w.id order by x.started_at desc limit 1
  ) k on true
  -- The newest group of walking seconds, grouped as rebuild_summaries groups them. Only looked at
  -- when it has fewer than min_walk_seconds: such a group has at most min_walk_seconds - 1 steps
  -- of at most walk_gap_seconds each, so it lies wholly inside the last
  -- (min_walk_seconds + 2) x walk_gap_seconds and nothing of it is cut off by where this starts.
  left join lateral (
    select min(g.t) as started_at, max(g.t) as ended_at, count(*)::integer as walking_seconds,
           sum(g.lc + g.rc) as counts
    from (
      select n.t, n.lc, n.rc, sum(n.new_walk) over (order by n.t) as grp
      from (
        select f.t, f.lc, f.rc,
               case when f.t - lag(f.t) over (order by f.t) <= make_interval(secs => c.walk_gap_seconds)
                    then 0 else 1 end as new_walk
        from (
          -- A walking second: a wheel counted in it or in the (moving_window_seconds - 1) before it,
          -- as in sample_flags.
          select s.t, s.lc, s.rc,
                 bool_or(s.lc > 0 or s.rc > 0) over (
                   order by s.t
                   range between make_interval(secs => c.moving_window_seconds - 1) preceding and current row) as moving
          from public.samples s
          where s.walker_id = w.id
            and s.t >= now() - make_interval(secs => (c.min_walk_seconds + 2) * c.walk_gap_seconds + c.moving_window_seconds)
        ) f
        where f.moving
      ) n
    ) g
    group by g.grp
    order by max(g.t) desc
    limit 1
  ) p on true
  where w.id = p_walker;
$$;

-- The grants of 20261229000009_live.sql stay as they are (create or replace keeps them); stated
-- again so this file reads on its own.
revoke all on function public.live_feed(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.live_feed(uuid, timestamptz, integer) to authenticated, service_role;
