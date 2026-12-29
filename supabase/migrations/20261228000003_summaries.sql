-- Summary rebuilds, using the definitions in plan section 5 and the values in app_config.

-- Per-second flags for one walker over [p_from, p_to).
--   moving  = either wheel counted in this second or the (moving_window_seconds - 1) before it
--   in_use  = either leg over in_use_min_lb, or a wheel counted within in_use_window_seconds
create function public.sample_flags(p_walker uuid, p_from timestamptz, p_to timestamptz)
returns table (t timestamptz, l real, r real, lc smallint, rc smallint, moving boolean, in_use boolean)
language plpgsql stable set search_path = '' as $$
#variable_conflict use_column
declare
  c public.app_config;
  v_move interval;
  v_use interval;
begin
  select * into strict c from public.app_config;
  v_move := make_interval(secs => c.moving_window_seconds - 1);
  v_use := make_interval(secs => c.in_use_window_seconds - 1);
  return query
    select x.t, x.l, x.r, x.lc, x.rc, x.moving, x.in_use
    from (
      select s.t, s.l, s.r, s.lc, s.rc,
             bool_or(s.lc > 0 or s.rc > 0) over (order by s.t range between v_move preceding and current row) as moving,
             (s.l > c.in_use_min_lb or s.r > c.in_use_min_lb
              or bool_or(s.lc > 0 or s.rc > 0) over (order by s.t range between v_use preceding and current row)) as in_use
      from public.samples s
      where s.walker_id = p_walker
        and s.t >= p_from - greatest(v_move, v_use)
        and s.t < p_to
    ) x
    where x.t >= p_from;
end $$;

-- Rebuild every minute and walk that samples in [p_from, p_to] can affect.
-- Safe to run any number of times: it deletes and recomputes from the raw samples.
create function public.rebuild_summaries(p_walker uuid, p_from timestamptz, p_to timestamptz)
returns void
language plpgsql set search_path = '' as $$
declare
  c public.app_config;
  v_dpc double precision;
  v_reach_flags interval;
  v_m_from timestamptz;
  v_m_to timestamptz;
  v_reach interval;
  v_lo timestamptz := p_from;
  v_hi timestamptz := p_to;
  v_next timestamptz;
begin
  select * into strict c from public.app_config;
  select w.distance_per_count_mm into strict v_dpc from public.walkers w where w.id = p_walker;

  -- Minutes. A sample changes the flags of samples up to (window - 1) seconds after it.
  v_reach_flags := make_interval(secs => greatest(c.moving_window_seconds, c.in_use_window_seconds) - 1);
  v_m_from := date_trunc('minute', p_from, 'UTC');
  v_m_to := date_trunc('minute', p_to + v_reach_flags, 'UTC') + interval '1 minute';

  delete from public.minute_summaries m
  where m.walker_id = p_walker and m.minute_start >= v_m_from and m.minute_start < v_m_to;

  insert into public.minute_summaries
    (walker_id, minute_start, active_seconds, walking_seconds,
     weight_sum_left_lb, weight_sum_right_lb, peak_weight_lb, distance_mm)
  select p_walker,
         date_trunc('minute', f.t, 'UTC'),
         count(*) filter (where f.in_use),
         count(*) filter (where f.moving),
         coalesce(sum(greatest(f.l, 0)::double precision) filter (where f.moving), 0),
         coalesce(sum(greatest(f.r, 0)::double precision) filter (where f.moving), 0),
         max(greatest(f.l, 0) + greatest(f.r, 0)) filter (where f.moving),
         sum(f.lc + f.rc) / 2.0 * v_dpc
  from public.sample_flags(p_walker, v_m_from, v_m_to) f
  group by 2;

  -- Walks. Widen the range until it is bounded on both sides by a real break in walking,
  -- so a late batch can join, extend or split the walks around it.
  v_reach := make_interval(secs => c.walk_gap_seconds + c.moving_window_seconds);
  loop
    select min(s.t) into v_next from public.samples s
    where s.walker_id = p_walker and s.t < v_lo and s.t >= v_lo - v_reach and (s.lc > 0 or s.rc > 0);
    exit when v_next is null;
    v_lo := v_next;
  end loop;
  loop
    select max(s.t) into v_next from public.samples s
    where s.walker_id = p_walker and s.t > v_hi and s.t <= v_hi + v_reach and (s.lc > 0 or s.rc > 0);
    exit when v_next is null;
    v_hi := v_next;
  end loop;
  v_hi := v_hi + make_interval(secs => c.moving_window_seconds);

  delete from public.walks k
  where k.walker_id = p_walker and k.started_at >= v_lo and k.started_at < v_hi;

  insert into public.walks
    (walker_id, started_at, ended_at, walking_seconds, weight_sum_lb, peak_weight_lb, distance_mm)
  select p_walker, min(g.t), max(g.t), count(*),
         sum((greatest(g.l, 0) + greatest(g.r, 0))::double precision),
         max(greatest(g.l, 0) + greatest(g.r, 0)),
         sum(g.lc + g.rc) / 2.0 * v_dpc
  from (
    select n.*, sum(n.new_walk) over (order by n.t) as grp
    from (
      -- Gap = seconds with no walking between two walking seconds. Under walk_gap_seconds: same walk.
      select f.t, f.l, f.r, f.lc, f.rc,
             case when f.t - lag(f.t) over (order by f.t) <= make_interval(secs => c.walk_gap_seconds)
                  then 0 else 1 end as new_walk
      from public.sample_flags(p_walker, v_lo, v_hi) f
      where f.moving
    ) n
  ) g
  group by g.grp
  having count(*) >= c.min_walk_seconds;
end $$;

-- Days in the walker's own time zone, daylight saving included. Sums first, then divide.
create view public.daily_summaries with (security_invoker = true) as
select m.walker_id,
       (m.minute_start at time zone w.time_zone)::date as day,
       sum(m.active_seconds)::integer as active_seconds,
       sum(m.walking_seconds)::integer as walking_seconds,
       sum(m.weight_sum_left_lb) as weight_sum_left_lb,
       sum(m.weight_sum_right_lb) as weight_sum_right_lb,
       max(m.peak_weight_lb) as peak_weight_lb,
       sum(m.distance_mm) as distance_mm,
       (sum(m.weight_sum_left_lb) + sum(m.weight_sum_right_lb)) / nullif(sum(m.walking_seconds), 0) as avg_weight_lb,
       sum(m.distance_mm) / nullif(sum(m.walking_seconds), 0) as avg_speed_mm_per_s,
       sum(m.walking_seconds) >= c.enough_data_minutes * 60 as enough_data
from public.minute_summaries m
join public.walkers w on w.id = m.walker_id
cross join public.app_config c
group by m.walker_id, (m.minute_start at time zone w.time_zone)::date, c.enough_data_minutes;
