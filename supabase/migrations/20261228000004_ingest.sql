-- Called only by the ingest Edge Function (service role). One call = one transaction.
-- Returns null when the token hash matches no walker.
create function public.ingest_batch(p_token_hash text, p_body jsonb)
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

-- Retention (plan section 7): deletes per-second samples older than sample_retention_days.
-- Summaries and walks are kept. Not scheduled: run it by hand or schedule it later.
create function public.purge_old_samples()
returns bigint
language plpgsql set search_path = '' as $$
declare
  v_days integer;
  v_count bigint;
begin
  select sample_retention_days into strict v_days from public.app_config;
  delete from public.samples s where s.t < now() - make_interval(days => v_days);
  get diagnostics v_count = row_count;
  return v_count;
end $$;
