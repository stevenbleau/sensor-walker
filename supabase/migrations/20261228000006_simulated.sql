-- Sensor walker, milestone 2: labeling and removing simulated data.
-- Simulated data is always labeled and easy to delete (BRIEF.md, AGENTS.md).

-- The label. Only the owner (service role or direct database access) can set it.
-- Nothing in ingest_batch reads or writes it, so a walker cannot change it through an upload.
alter table public.walkers
  add column is_simulated boolean not null default false;

comment on column public.walkers.is_simulated is
  'True for walkers made by simulator/. The web app shows a "Simulated data" label for them.';

-- Logged-in users may read the flag for walkers they can already see (Row Level Security still applies).
grant select (is_simulated) on public.walkers to authenticated;

-- One call removes every simulated walker. Every table that holds walker data references
-- walkers with ON DELETE CASCADE, so its samples, summaries, walks, events, commands, goals,
-- baselines and access rows go with it. Unflagged walkers are not touched.
create function public.delete_simulated_walkers()
returns integer
language plpgsql set search_path = '' as $$
declare
  v_count integer;
begin
  delete from public.walkers w where w.is_simulated;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- Retention for one walker or for all. Replaces the milestone 1 function of the same name:
-- `purge_old_samples()` still purges every walker; `purge_old_samples('<walker id>')` purges one.
-- The simulator uses the one-walker form so that loading a simulated year never deletes a real walker's samples.
drop function public.purge_old_samples();

create function public.purge_old_samples(p_walker uuid default null)
returns bigint
language plpgsql set search_path = '' as $$
declare
  v_days integer;
  v_count bigint;
begin
  select sample_retention_days into strict v_days from public.app_config;
  delete from public.samples s
  where s.t < now() - make_interval(days => v_days)
    and (p_walker is null or s.walker_id = p_walker);
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- Service role only, like the other maintenance functions.
revoke all on function public.delete_simulated_walkers() from public, anon, authenticated;
revoke all on function public.purge_old_samples(uuid) from public, anon, authenticated;
grant execute on function public.delete_simulated_walkers() to service_role;
grant execute on function public.purge_old_samples(uuid) to service_role;
