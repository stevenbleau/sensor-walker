-- Plan section 7, security. Runs last so it covers everything created above.
--   anonymous: nothing
--   logged in: read only walkers listed for them in walker_access;
--              create commands, goals and baselines only for those walkers
--   service role (ingest function only): full access

alter table public.app_config       enable row level security;
alter table public.walkers          enable row level security;
alter table public.walker_access    enable row level security;
alter table public.goals            enable row level security;
alter table public.baselines        enable row level security;
alter table public.samples          enable row level security;
alter table public.minute_summaries enable row level security;
alter table public.walks            enable row level security;
alter table public.events           enable row level security;
alter table public.commands         enable row level security;

-- Start from nothing, whatever the platform defaults are.
revoke all on all tables    in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
alter default privileges in schema public revoke all on tables    from public, anon, authenticated;
alter default privileges in schema public revoke all on sequences from public, anon, authenticated;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;

grant usage on schema public to service_role;
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- Logged-in users. The token hash column is deliberately not readable.
grant select (id, label, time_zone, distance_per_count_mm, height_setting, weight_display_factor,
              firmware_version, last_seen_at, created_at)
  on public.walkers to authenticated;
grant select on public.app_config, public.walker_access, public.goals, public.baselines, public.samples,
                public.minute_summaries, public.walks, public.events, public.commands,
                public.daily_summaries
  to authenticated;
grant insert (walker_id, start_date, end_date, target_lb, direction) on public.goals to authenticated;
grant insert (walker_id, name, start_date, end_date, is_active) on public.baselines to authenticated;
grant update (name, start_date, end_date, is_active) on public.baselines to authenticated;
grant delete on public.baselines to authenticated;
grant insert (walker_id, type) on public.commands to authenticated;

create policy app_config_read on public.app_config
  for select to authenticated using (true);

create policy walker_access_read_own on public.walker_access
  for select to authenticated using (user_id = (select auth.uid()));

create policy walkers_read on public.walkers
  for select to authenticated using (
    exists (select 1 from public.walker_access a
            where a.walker_id = walkers.id and a.user_id = (select auth.uid())));

create policy samples_read on public.samples
  for select to authenticated using (
    exists (select 1 from public.walker_access a
            where a.walker_id = samples.walker_id and a.user_id = (select auth.uid())));

create policy minute_summaries_read on public.minute_summaries
  for select to authenticated using (
    exists (select 1 from public.walker_access a
            where a.walker_id = minute_summaries.walker_id and a.user_id = (select auth.uid())));

create policy walks_read on public.walks
  for select to authenticated using (
    exists (select 1 from public.walker_access a
            where a.walker_id = walks.walker_id and a.user_id = (select auth.uid())));

create policy events_read on public.events
  for select to authenticated using (
    exists (select 1 from public.walker_access a
            where a.walker_id = events.walker_id and a.user_id = (select auth.uid())));

create policy goals_read on public.goals
  for select to authenticated using (
    exists (select 1 from public.walker_access a
            where a.walker_id = goals.walker_id and a.user_id = (select auth.uid())));

create policy goals_create on public.goals
  for insert to authenticated with check (
    created_by = (select auth.uid())
    and exists (select 1 from public.walker_access a
                where a.walker_id = goals.walker_id and a.user_id = (select auth.uid())));

create policy baselines_read on public.baselines
  for select to authenticated using (
    exists (select 1 from public.walker_access a
            where a.walker_id = baselines.walker_id and a.user_id = (select auth.uid())));

create policy baselines_create on public.baselines
  for insert to authenticated with check (
    created_by = (select auth.uid())
    and exists (select 1 from public.walker_access a
                where a.walker_id = baselines.walker_id and a.user_id = (select auth.uid())));

-- The plan's web app lets a user turn a baseline off, edit it or delete it (section 8).
create policy baselines_edit on public.baselines
  for update to authenticated using (
    exists (select 1 from public.walker_access a
            where a.walker_id = baselines.walker_id and a.user_id = (select auth.uid())))
  with check (
    exists (select 1 from public.walker_access a
            where a.walker_id = baselines.walker_id and a.user_id = (select auth.uid())));

create policy baselines_delete on public.baselines
  for delete to authenticated using (
    exists (select 1 from public.walker_access a
            where a.walker_id = baselines.walker_id and a.user_id = (select auth.uid())));

create policy commands_read on public.commands
  for select to authenticated using (
    exists (select 1 from public.walker_access a
            where a.walker_id = commands.walker_id and a.user_id = (select auth.uid())));

create policy commands_create on public.commands
  for insert to authenticated with check (
    created_by = (select auth.uid())
    and status = 'pending'
    and exists (select 1 from public.walker_access a
                where a.walker_id = commands.walker_id and a.user_id = (select auth.uid())));
