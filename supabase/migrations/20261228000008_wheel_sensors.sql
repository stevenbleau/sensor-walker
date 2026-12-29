-- Sensor walker, milestone 4: a walker has one or two wheel sensors (Steven, 2026-12-28).
--
-- Plan section 5: distance = average of the wheels' counts x distance per count. With two sensors
-- that is (lc + rc) / 2. A walker with ONE sensor sends the other count as 0, so the same formula
-- would halve its distance. The number of sensors is now a per-walker setting and distance is
-- (lc + rc) / wheel_sensors x distance per count.
--
-- Default 2: every existing walker, the simulator and the earlier tests keep their numbers.

alter table public.walkers
  add column wheel_sensors smallint not null default 2 check (wheel_sensors in (1, 2));

comment on column public.walkers.wheel_sensors is
  'How many front wheels have a sensor: 1 or 2. Distance divides the summed counts by this.';

-- The web app works out distance per second for the Latest view, so it must be able to read it.
grant select (wheel_sensors) on public.walkers to authenticated;

-- Same function as in 20261228000003_summaries.sql. The only change: both distance sums divide by
-- the walker's wheel_sensors instead of by 2.
create or replace function public.rebuild_summaries(p_walker uuid, p_from timestamptz, p_to timestamptz)
returns void
language plpgsql set search_path = '' as $$
declare
  c public.app_config;
  v_dpc double precision;
  v_wheels numeric;
  v_reach_flags interval;
  v_m_from timestamptz;
  v_m_to timestamptz;
  v_reach interval;
  v_lo timestamptz := p_from;
  v_hi timestamptz := p_to;
  v_next timestamptz;
begin
  select * into strict c from public.app_config;
  select w.distance_per_count_mm, w.wheel_sensors into strict v_dpc, v_wheels
  from public.walkers w where w.id = p_walker;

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
         sum(f.lc + f.rc) / v_wheels * v_dpc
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
         sum(g.lc + g.rc) / v_wheels * v_dpc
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
