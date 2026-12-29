-- Sensor walker, milestone 3: the final result of a goal (plan section 8, goals).
-- "At the end, record the final average and whether the goal was met. If there was not enough
-- walking, say so instead."
--
-- Logged-in users still cannot update goals. The only way to write these columns is
-- record_goal_result(), which works the numbers out here from minute_summaries. A caller cannot
-- pass in an average or a result, cannot record before the period has ended, cannot change a
-- result once recorded, and cannot touch a goal on a walker they have no access to.

alter table public.goals
  add column final_avg_lb double precision,       -- weight sum / walking seconds over the goal's dates; null with no walking
  add column final_walking_seconds integer,
  add column result text check (result in ('met', 'not_met', 'not_enough_walking')),
  add column recorded_at timestamptz,
  add constraint goals_result_recorded_together
    check ((result is null) = (recorded_at is null) and (result is null) = (final_walking_seconds is null));

comment on column public.goals.result is
  'Set once by record_goal_result() after the end date: met, not_met or not_enough_walking.';

create function public.record_goal_result(p_goal uuid)
returns public.goals
language plpgsql security definer set search_path = '' as $$
declare
  g public.goals;
  v_zone text;
  v_enough_seconds integer;
  v_seconds bigint;
  v_sum double precision;
  v_avg double precision;
  v_result text;
begin
  select * into g from public.goals where id = p_goal for update;
  -- The same answer for "no such goal" and "not your walker", so IDs cannot be probed.
  if not found or not exists (
    select 1 from public.walker_access a
    where a.walker_id = g.walker_id and a.user_id = (select auth.uid())
  ) then
    raise exception 'goal not found' using errcode = '42501';
  end if;
  if g.result is not null then
    return g;                                     -- recorded once, never rewritten
  end if;

  select w.time_zone into strict v_zone from public.walkers w where w.id = g.walker_id;
  if (now() at time zone v_zone)::date <= g.end_date then
    raise exception 'the goal period has not ended' using errcode = '22023';
  end if;

  -- Sums and walking seconds over the walker's local days, then divide (never average averages).
  select coalesce(sum(m.walking_seconds), 0),
         coalesce(sum(m.weight_sum_left_lb + m.weight_sum_right_lb), 0)
    into v_seconds, v_sum
  from public.minute_summaries m
  where m.walker_id = g.walker_id
    and m.minute_start >= (g.start_date::timestamp at time zone v_zone)
    and m.minute_start <  ((g.end_date + 1)::timestamp at time zone v_zone);

  select enough_data_minutes * 60 into strict v_enough_seconds from public.app_config;
  v_avg := case when v_seconds > 0 then v_sum / v_seconds end;
  v_result := case
    when v_seconds < v_enough_seconds or v_seconds = 0 then 'not_enough_walking'
    when g.direction = 'at_or_under' and v_avg <= g.target_lb::double precision then 'met'
    when g.direction = 'at_least'    and v_avg >= g.target_lb::double precision then 'met'
    else 'not_met'
  end;

  update public.goals
     set final_avg_lb = v_avg, final_walking_seconds = v_seconds, result = v_result, recorded_at = now()
   where id = g.id
   returning * into g;
  return g;
end $$;

revoke all on function public.record_goal_result(uuid) from public, anon, authenticated;
grant execute on function public.record_goal_result(uuid) to authenticated, service_role;
