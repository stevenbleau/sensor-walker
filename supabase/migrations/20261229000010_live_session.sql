-- Sensor walker, live feed: the session (Steven, 2026-12-29: "also have it show distance in feet of
-- the current session").
--
-- A session is one stretch of the walker being awake. It can hold several walks and the pauses
-- between them.
--   It starts at the walker's latest `wake` or `boot` event since it last went to sleep; when it
--   sent no such event, at its first sample after the last `sleep` event (or its first sample ever).
--   It ends at the `sleep` event. Until then it has no end.
-- The walker is taken to be asleep when nothing (no sample, no `wake`, no `boot`) is newer than its
-- latest `sleep` event. Then `session` is the one that ended at that sleep: the last session.
--
-- Distance is the same rule as everywhere (plan section 5, 20261228000008_wheel_sensors.sql):
-- summed counts / the walker's wheel_sensors x distance per count, over the stored samples from the
-- start to the end. Sums first; nothing is averaged.
--
-- Only live_feed changes, by adding the `session` key. It still runs with the caller's rights, so
-- Row Level Security decides as before: null for a walker the caller has no access to. The
-- signature, the grants, ingest and the upload contract are unchanged.

create or replace function public.live_feed(p_walker uuid, p_after timestamptz default null, p_seconds integer default 120)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'server_now', now(),
    'walk_gap_seconds', (select c.walk_gap_seconds from public.app_config c),
    'last_seen_at', w.last_seen_at,
    'live', (select to_jsonb(v) - 'walker_id' from public.walker_live v where v.walker_id = w.id),
    'samples', coalesce((
      select jsonb_agg(jsonb_build_object('t', s.t, 'l', s.l, 'r', s.r, 'lc', s.lc, 'rc', s.rc) order by s.t)
      from public.samples s
      where s.walker_id = w.id
        and s.t > now() - make_interval(secs => least(greatest(coalesce(p_seconds, 120), 1), 600))
        and (p_after is null or s.t > p_after)), '[]'::jsonb),
    'walk', (
      select jsonb_build_object('started_at', k.started_at, 'ended_at', k.ended_at,
                                'walking_seconds', k.walking_seconds, 'distance_mm', k.distance_mm)
      from public.walks k where k.walker_id = w.id order by k.started_at desc limit 1),
    'session', (
      select case when x.started_at is not null then jsonb_build_object(
               'started_at', x.started_at,
               'ended_at', x.ended_at,
               'distance_mm', (
                 select coalesce(sum(s.lc + s.rc), 0) / w.wheel_sensors::numeric * w.distance_per_count_mm
                 from public.samples s
                 where s.walker_id = w.id and s.t >= x.started_at
                   and (x.ended_at is null or s.t <= x.ended_at))) end
      from (
        select b.ended_at,
               coalesce(
                 (select max(e.t) from public.events e
                  where e.walker_id = w.id and e.type in ('wake', 'boot')
                    and (b.after_sleep is null or e.t > b.after_sleep)
                    and (b.ended_at is null or e.t <= b.ended_at)),
                 (select min(s.t) from public.samples s
                  where s.walker_id = w.id
                    and (b.after_sleep is null or s.t > b.after_sleep)
                    and (b.ended_at is null or s.t <= b.ended_at))) as started_at
        from (
          -- Awake: the session runs from after the latest sleep and has no end.
          -- Asleep: it ran from after the sleep before the latest one, to the latest one.
          select case when o.awake then null else o.last_sleep end as ended_at,
                 case when o.awake then o.last_sleep
                      else (select max(e.t) from public.events e
                            where e.walker_id = w.id and e.type = 'sleep' and e.t < o.last_sleep) end as after_sleep
          from (
            select z.last_sleep,
                   (z.last_sleep is null
                    or exists (select 1 from public.samples s where s.walker_id = w.id and s.t > z.last_sleep)
                    or exists (select 1 from public.events e
                               where e.walker_id = w.id and e.type in ('wake', 'boot') and e.t > z.last_sleep)) as awake
            from (select (select max(e.t) from public.events e
                          where e.walker_id = w.id and e.type = 'sleep') as last_sleep) z
          ) o
        ) b
      ) x),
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
  where w.id = p_walker;
$$;

-- The grants of 20261229000009_live.sql stay as they are (create or replace keeps them); stated
-- again so this file reads on its own.
revoke all on function public.live_feed(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.live_feed(uuid, timestamptz, integer) to authenticated, service_role;
