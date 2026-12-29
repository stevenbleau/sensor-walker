-- Sensor walker, milestone 1.
-- The one place for every value the plan marks [assumed] (plan sections 5, 7 and 8).
-- Change a value with an UPDATE on this single row, then rebuild summaries (see docs/database.md).

create table public.app_config (
  id boolean primary key default true check (id),            -- exactly one row
  -- Moving: either wheel counted within the last N seconds. [assumed] 2
  moving_window_seconds integer not null default 2 check (moving_window_seconds >= 1),
  -- In use: either back leg over this many pounds, or a wheel moved in the last N seconds (plan section 5).
  in_use_min_lb real not null default 4 check (in_use_min_lb >= 0),
  in_use_window_seconds integer not null default 10 check (in_use_window_seconds >= 1),
  -- Walk: consecutive walking with gaps under N seconds, lasting at least M seconds. [assumed] 60 and 10
  walk_gap_seconds integer not null default 60 check (walk_gap_seconds >= 1),
  min_walk_seconds integer not null default 10 check (min_walk_seconds >= 1),
  -- Enough data: at least N minutes of walking in the period. [assumed] 10
  enough_data_minutes integer not null default 10 check (enough_data_minutes >= 0),
  -- Per-second samples are kept this many days; summaries are kept forever. [assumed] 90
  sample_retention_days integer not null default 90 check (sample_retention_days >= 2),
  -- Only one goal can cover a given day. [assumed] true
  one_goal_per_day boolean not null default true
);

comment on table public.app_config is
  'Single row holding every [assumed] value from the plan. Not secret. Read-only for logged-in users.';

insert into public.app_config default values;
