create table public.minlauncher_beta_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  telegram_user_id bigint not null check (telegram_user_id > 0),
  comment text not null default '' check (char_length(comment) <= 500),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  decided_at timestamptz,
  check (decided_at is null or decided_at >= created_at)
);

create unique index minlauncher_beta_requests_one_pending
  on public.minlauncher_beta_requests (user_id)
  where status = 'pending';

alter table public.minlauncher_beta_requests enable row level security;

revoke all on table public.minlauncher_beta_requests from public, anon, authenticated;
grant all on table public.minlauncher_beta_requests to service_role;

create or replace function public.minlauncher_beta_request_create(
  p_user_id uuid,
  p_telegram_user_id bigint,
  p_comment text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_comment text := coalesce(p_comment, '');
begin
  if p_user_id is null
    or p_telegram_user_id is null
    or p_telegram_user_id <= 0
    or char_length(v_comment) > 500 then
    return 'invalid';
  end if;

  if not exists (
    select 1
    from public.minlauncher_telegram_links
    where user_id = p_user_id
      and telegram_user_id = p_telegram_user_id
  ) then
    return 'not_linked';
  end if;

  if exists (
    select 1
    from public.minlauncher_beta_requests
    where user_id = p_user_id
      and status = 'pending'
  ) then
    return 'duplicate';
  end if;

  insert into public.minlauncher_beta_requests (user_id, telegram_user_id, comment)
  values (p_user_id, p_telegram_user_id, v_comment);

  return 'created';
exception
  when unique_violation then
    return 'duplicate';
end;
$$;

create or replace function public.minlauncher_beta_request_decide(
  p_request_id uuid,
  p_decision text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.minlauncher_beta_requests%rowtype;
begin
  if p_request_id is null
    or (p_decision is null or (p_decision <> 'approved' and p_decision <> 'rejected')) then
    return jsonb_build_object('result', 'invalid');
  end if;

  select * into v_row
  from public.minlauncher_beta_requests
  where id = p_request_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_row.status <> 'pending' then
    return jsonb_build_object(
      'result', v_row.status,
      'telegram_user_id', v_row.telegram_user_id,
      'comment', v_row.comment
    );
  end if;

  update public.minlauncher_beta_requests
  set status = p_decision,
      decided_at = pg_catalog.clock_timestamp()
  where id = p_request_id;

  return jsonb_build_object(
    'result', p_decision,
    'telegram_user_id', v_row.telegram_user_id,
    'comment', v_row.comment
  );
end;
$$;

revoke all on function public.minlauncher_beta_request_create(uuid, bigint, text)
  from public, anon, authenticated;
revoke all on function public.minlauncher_beta_request_decide(uuid, text)
  from public, anon, authenticated;
grant execute on function public.minlauncher_beta_request_create(uuid, bigint, text) to service_role;
grant execute on function public.minlauncher_beta_request_decide(uuid, text) to service_role;
