-- Tables from plan section 7. No user names and no health details anywhere:
-- walkers are identified by label or ID, people only by their auth user ID.

create table public.walkers (
  id uuid primary key default gen_random_uuid(),
  label text not null check (length(label) between 1 and 80),
  time_zone text not null default 'UTC',                    -- IANA name, e.g. America/New_York
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),  -- SHA-256 hex of the upload token
  distance_per_count_mm real not null default 50 check (distance_per_count_mm > 0),  -- about 50 mm until the 10 m walk
  height_setting text,                                      -- free text, e.g. a notch number
  weight_display_factor real not null default 1.0 check (weight_display_factor > 0),
  firmware_version text,                                    -- from the last upload
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);

create function public.walkers_check_time_zone() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.time_zone) then
    raise exception 'unknown time zone: %', new.time_zone using errcode = '22023';
  end if;
  return new;
end $$;

create trigger walkers_check_time_zone
  before insert or update of time_zone on public.walkers
  for each row execute function public.walkers_check_time_zone();

create table public.walker_access (
  user_id uuid not null references auth.users (id) on delete cascade,
  walker_id uuid not null references public.walkers (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, walker_id)
);
create index walker_access_walker_idx on public.walker_access (walker_id);

create table public.goals (
  id uuid primary key default gen_random_uuid(),
  walker_id uuid not null references public.walkers (id) on delete cascade,
  start_date date not null,
  end_date date not null,
  target_lb real not null check (target_lb > 0),
  direction text not null check (direction in ('at_or_under', 'at_least')),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);
create index goals_walker_dates_idx on public.goals (walker_id, start_date, end_date);

-- [assumed] one goal per day, switchable in app_config.
create function public.goals_check_overlap() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not (select one_goal_per_day from public.app_config) then
    return new;
  end if;
  -- One writer per walker at a time, so two overlapping goals cannot slip in together.
  perform pg_advisory_xact_lock(hashtextextended('goals:' || new.walker_id::text, 0));
  if exists (
    select 1 from public.goals g
    where g.walker_id = new.walker_id
      and g.id <> new.id
      and g.start_date <= new.end_date
      and g.end_date >= new.start_date
  ) then
    raise exception 'a goal already covers part of % to %', new.start_date, new.end_date
      using errcode = '23P01';
  end if;
  return new;
end $$;

create trigger goals_check_overlap
  before insert or update on public.goals
  for each row execute function public.goals_check_overlap();

create table public.baselines (
  id uuid primary key default gen_random_uuid(),
  walker_id uuid not null references public.walkers (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  start_date date not null,
  end_date date not null,
  is_active boolean not null default true,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);
-- At most one active baseline per walker.
create unique index baselines_one_active_idx on public.baselines (walker_id) where is_active;
create index baselines_walker_idx on public.baselines (walker_id);

-- One row per second. Left and right are raw signed pounds (negatives are kept).
create table public.samples (
  walker_id uuid not null references public.walkers (id) on delete cascade,
  t timestamptz not null check (t = date_trunc('second', t)),
  l real not null,
  r real not null,
  lc smallint not null check (lc >= 0),
  rc smallint not null check (rc >= 0),
  primary key (walker_id, t)                                -- makes uploads safe to repeat
);

-- Sums, never averages: divide weight sums by walking_seconds when reading.
create table public.minute_summaries (
  walker_id uuid not null references public.walkers (id) on delete cascade,
  minute_start timestamptz not null,
  active_seconds integer not null,                          -- seconds in use
  walking_seconds integer not null,
  weight_sum_left_lb double precision not null,             -- over walking seconds, negatives as zero
  weight_sum_right_lb double precision not null,
  peak_weight_lb real,                                      -- highest left + right in a walking second
  distance_mm double precision not null,
  primary key (walker_id, minute_start)
);

create table public.walks (
  id bigint generated always as identity primary key,
  walker_id uuid not null references public.walkers (id) on delete cascade,
  started_at timestamptz not null,                          -- first walking second
  ended_at timestamptz not null,                            -- last walking second
  walking_seconds integer not null,
  weight_sum_lb double precision not null,                  -- left + right over walking seconds
  peak_weight_lb real not null,
  distance_mm double precision not null,
  unique (walker_id, started_at)
);

create table public.events (
  id bigint generated always as identity primary key,
  walker_id uuid not null references public.walkers (id) on delete cascade,
  t timestamptz not null,
  type text not null check (type ~ '^[a-z][a-z0-9_]{0,39}$'),
  data jsonb not null default '{}'::jsonb,
  received_at timestamptz not null default now(),
  unique (walker_id, t, type)                               -- makes uploads safe to repeat
);

create table public.commands (
  id uuid primary key default gen_random_uuid(),
  walker_id uuid not null references public.walkers (id) on delete cascade,
  type text not null check (type in ('zero')),
  status text not null default 'pending' check (status in ('pending', 'sent', 'done', 'failed')),
  result jsonb,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  completed_at timestamptz
);
create index commands_walker_status_idx on public.commands (walker_id, status);

-- Plan section 7: log every change to the height setting.
create function public.walkers_log_height_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  insert into public.events (walker_id, t, type, data)
  values (new.id, clock_timestamp(), 'height_change',
          jsonb_build_object('old', old.height_setting, 'new', new.height_setting));
  return new;
end $$;

create trigger walkers_log_height_change
  after update of height_setting on public.walkers
  for each row when (old.height_setting is distinct from new.height_setting)
  execute function public.walkers_log_height_change();
