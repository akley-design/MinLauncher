create table if not exists public.minlauncher_daily_game_stats (
  played_on date primary key,
  unique_installs integer not null default 0 check (unique_installs >= 0)
);

create table if not exists public.minlauncher_seen_install_days (
  played_on date not null,
  install_hash text not null check (install_hash ~ '^[a-f0-9]{64}$'),
  primary key (played_on, install_hash)
);

alter table public.minlauncher_daily_game_stats enable row level security;
alter table public.minlauncher_seen_install_days enable row level security;
revoke all on public.minlauncher_daily_game_stats from anon, authenticated;
revoke all on public.minlauncher_seen_install_days from anon, authenticated;
grant all on public.minlauncher_daily_game_stats to service_role;
grant all on public.minlauncher_seen_install_days to service_role;

create or replace function public.record_minlauncher_game_launch(
  p_install_hash text,
  p_played_on date
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := timezone('UTC', clock_timestamp())::date;
  v_inserted boolean := false;
begin
  if p_install_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid installation hash';
  end if;
  if p_played_on < v_today - 1 or p_played_on > v_today then
    raise exception 'invalid UTC launch date';
  end if;

  insert into public.minlauncher_seen_install_days (played_on, install_hash)
  values (p_played_on, p_install_hash)
  on conflict do nothing
  returning true into v_inserted;

  if v_inserted then
    insert into public.minlauncher_daily_game_stats (played_on, unique_installs)
    values (p_played_on, 1)
    on conflict (played_on) do update
      set unique_installs = public.minlauncher_daily_game_stats.unique_installs + 1;
  end if;

  return coalesce(v_inserted, false);
end;
$$;

create or replace function public.minlauncher_recent_game_stats()
returns table (played_on date, unique_installs integer)
language sql
stable
security definer
set search_path = ''
as $$
  with days as (
    select generate_series(
      timezone('UTC', now())::date - 29,
      timezone('UTC', now())::date,
      interval '1 day'
    )::date as played_on
  )
  select days.played_on, coalesce(stats.unique_installs, 0)::integer
  from days
  left join public.minlauncher_daily_game_stats as stats using (played_on)
  order by days.played_on;
$$;

revoke all on function public.record_minlauncher_game_launch(text, date) from public, anon, authenticated;
revoke all on function public.minlauncher_recent_game_stats() from public, anon, authenticated;
grant execute on function public.record_minlauncher_game_launch(text, date) to service_role;
grant execute on function public.minlauncher_recent_game_stats() to service_role;

create extension if not exists pg_cron;
do $$
declare
  v_job_id bigint;
begin
  select jobid into v_job_id
  from cron.job
  where jobname = 'minlauncher-cleanup-install-days';

  if v_job_id is not null then
    perform cron.unschedule(v_job_id);
  end if;

  perform cron.schedule(
    'minlauncher-cleanup-install-days',
    '15 3 * * *',
    $cleanup$
      delete from public.minlauncher_seen_install_days
      where played_on < timezone('UTC', now())::date - 35;
    $cleanup$
  );
end;
$$;
