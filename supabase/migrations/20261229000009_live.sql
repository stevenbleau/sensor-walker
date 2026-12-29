-- Sensor walker, live feed (Steven, 2026-12-29: "a main page that shows live feed ... have the device
-- ping every second so we can see").
--
-- An upload may now carry `now`: the walker's CURRENT reading. It is not a sample. Only the newest
-- one per walker is kept, in walker_live (one row per walker). It never touches samples, summaries
-- or walks. Uploads without `now` (older firmware, the year generator) work exactly as before.

create table public.walker_live (
  walker_id uuid primary key references public.walkers (id) on delete cascade,
  t timestamptz not null,                 -- the walker's own time of this reading (UTC)
  l real not null,                        -- left back leg, pounds, signed, as measured
  r real not null,
  lc smallint not null check (lc >= 0),   -- wheel counts in that second
  rc smallint not null check (rc >= 0),
  in_use boolean not null,                -- plan section 5, as the walker worked it out
  moving boolean not null,
  sleeping boolean not null,              -- true: this was sent as the walker went to sleep, or from a check-in while asleep
  asleep_since timestamptz,               -- the reading time of the first `sleeping` upload of this sleep; null while awake
  received_at timestamptz not null default now()   -- the server's clock, for "how old is this"
);

comment on table public.walker_live is
  'The newest current reading of each walker (the `now` object of an upload). One row per walker. Written only by ingest.';

alter table public.walker_live enable row level security;

-- Nothing by default (20261228000005_security.sql). Logged-in users read the row of a walker they
-- have access to. Only the service role (ingest) writes.
revoke all on public.walker_live from public, anon, authenticated;
grant all on public.walker_live to service_role;
grant select on public.walker_live to authenticated;

create policy walker_live_read on public.walker_live
  for select to authenticated using (
    exists (select 1 from public.walker_access a
            where a.walker_id = walker_live.walker_id and a.user_id = (select auth.uid())));

-- Same function as in 20261228000004_ingest.sql, plus the `now` block near the end.
create or replace function public.ingest_batch(p_token_hash text, p_body jsonb)
returns jsonb
language plpgsql set search_path = '' as $$
declare
  c public.app_config;
  v_walker uuid;
  v_from timestamptz;
  v_to timestamptz;
  v_commands jsonb;
begin
  select w.id into v_walker from public.walkers w where w.token_hash = p_token_hash;
  if v_walker is null then
    return null;
  end if;
  select * into strict c from public.app_config;

  -- One upload per walker at a time.
  perform pg_advisory_xact_lock(hashtextextended('ingest:' || v_walker::text, 0));

  -- Samples already stored are skipped, so a resend changes nothing.
  -- Samples older than the retention period (less a day's margin) are not stored:
  -- their raw neighbours may already be purged, and a rebuild would damage kept summaries.
  with ins as (
    insert into public.samples (walker_id, t, l, r, lc, rc)
    select v_walker, date_trunc('second', x.t), x.l, x.r, x.lc, x.rc
    from jsonb_to_recordset(coalesce(p_body -> 'samples', '[]'::jsonb))
           as x(t timestamptz, l real, r real, lc smallint, rc smallint)
    where x.t >= now() - make_interval(days => c.sample_retention_days - 1)
    on conflict (walker_id, t) do nothing
    returning t
  )
  select min(t), max(t) into v_from, v_to from ins;

  insert into public.events (walker_id, t, type, data)
  select v_walker, x.t, x.type, coalesce(x.data, '{}'::jsonb)
  from jsonb_to_recordset(coalesce(p_body -> 'events', '[]'::jsonb))
         as x(t timestamptz, type text, data jsonb)
  on conflict (walker_id, t, type) do nothing;

  -- A result is recorded once; repeats and unknown IDs are ignored.
  update public.commands k
  set status = x.status, result = x.result, completed_at = now()
  from jsonb_to_recordset(coalesce(p_body -> 'command_results', '[]'::jsonb))
         as x(id uuid, status text, result jsonb)
  where k.id = x.id and k.walker_id = v_walker and k.status in ('pending', 'sent');

  if v_from is not null then
    perform public.rebuild_summaries(v_walker, v_from, v_to);
  end if;

  -- The current reading. Newest wins: an upload that arrives late (a retry, a backlog) never puts
  -- an older reading back. `asleep_since` is kept across the check-ins of one sleep.
  if jsonb_typeof(p_body -> 'now') = 'object' then
    insert into public.walker_live as v (walker_id, t, l, r, lc, rc, in_use, moving, sleeping, asleep_since, received_at)
    select v_walker, x.t, x.l, x.r, x.lc, x.rc, x.in_use, x.moving, x.sleeping,
           case when x.sleeping then x.t end, now()
    from jsonb_to_record(p_body -> 'now')
           as x(t timestamptz, l real, r real, lc smallint, rc smallint, in_use boolean, moving boolean, sleeping boolean)
    on conflict (walker_id) do update
      set t = excluded.t, l = excluded.l, r = excluded.r, lc = excluded.lc, rc = excluded.rc,
          in_use = excluded.in_use, moving = excluded.moving, sleeping = excluded.sleeping,
          asleep_since = case when excluded.sleeping
                              then coalesce(case when v.sleeping then v.asleep_since end, excluded.t) end,
          received_at = now()
      where excluded.t >= v.t;
  end if;

  update public.walkers w
  set last_seen_at = now(),
      firmware_version = coalesce(p_body ->> 'firmware', w.firmware_version)
  where w.id = v_walker;

  -- A command is handed out at every upload until the walker reports its result,
  -- because the walker may miss a reply.
  update public.commands k
  set status = 'sent', sent_at = coalesce(k.sent_at, now())
  where k.walker_id = v_walker and k.status in ('pending', 'sent');

  select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'type', k.type) order by k.created_at, k.id), '[]'::jsonb)
  into v_commands
  from public.commands k
  where k.walker_id = v_walker and k.status = 'sent';

  return jsonb_build_object(
    'accepted', jsonb_array_length(coalesce(p_body -> 'samples', '[]'::jsonb)),
    'commands', v_commands
  );
end $$;

revoke all on function public.ingest_batch(text, jsonb) from public, anon, authenticated;
grant execute on function public.ingest_batch(text, jsonb) to service_role;

-- Everything the Live page shows, in one read a second. It runs with the caller's rights, so Row
-- Level Security decides what comes back: null for a walker the caller has no access to.
--   server_now   the database clock, so the page never trusts the browser's clock for "how old"
--   live         the walker_live row, or null when the walker never sent `now`
--   samples      stored per-second samples of the last p_seconds, after p_after when given
--   walk         the walker's most recent walk (the page decides whether it is still going)
--   today        sums for the walker's local day so far (sums and walking seconds: divide last)
create function public.live_feed(p_walker uuid, p_after timestamptz default null, p_seconds integer default 120)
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

revoke all on function public.live_feed(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.live_feed(uuid, timestamptz, integer) to authenticated, service_role;
