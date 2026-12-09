-- Social profiles are tied to authenticated MinLauncher accounts. The name
-- shown in search always comes from the private registered nickname registry.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table public.minlauncher_social_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  username text not null check (username ~ '^[A-Za-z0-9_]{3,16}$'),
  created_at timestamptz not null default now()
);

create unique index minlauncher_social_profiles_username_lower_idx
  on public.minlauncher_social_profiles (lower(username));

create or replace function private.enforce_minlauncher_social_username()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  registered_nickname text;
begin
  if (select auth.uid()) is not null
    and (select auth.uid()) is distinct from new.user_id then
    raise exception 'social profile must belong to the authenticated user';
  end if;

  select nickname into registered_nickname
  from public.minlauncher_nicknames
  where owner_kind = 'registered'
    and user_id = new.user_id;

  if registered_nickname is null then
    raise exception 'a registered MinLauncher nickname is required';
  end if;

  new.username := registered_nickname;
  return new;
end;
$$;

revoke all on function private.enforce_minlauncher_social_username() from public, anon, authenticated;

create trigger minlauncher_social_profiles_canonical_name
before insert or update of username, user_id
on public.minlauncher_social_profiles
for each row execute function private.enforce_minlauncher_social_username();

create or replace function private.sync_minlauncher_social_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.owner_kind = 'registered' and old.user_id is not null then
      delete from public.minlauncher_social_profiles where user_id = old.user_id;
    end if;
    return old;
  end if;

  if new.owner_kind = 'registered' and new.user_id is not null then
    insert into public.minlauncher_social_profiles (user_id, username)
    values (new.user_id, new.nickname)
    on conflict (user_id) do update set username = excluded.username;
  elsif tg_op = 'UPDATE'
    and old.owner_kind = 'registered'
    and old.user_id is not null then
    delete from public.minlauncher_social_profiles where user_id = old.user_id;
  end if;
  return new;
end;
$$;

revoke all on function private.sync_minlauncher_social_profile() from public, anon, authenticated;

create trigger minlauncher_social_profile_from_registered_nickname
after insert or update or delete on public.minlauncher_nicknames
for each row execute function private.sync_minlauncher_social_profile();

insert into public.minlauncher_social_profiles (user_id, username)
select user_id, nickname
from public.minlauncher_nicknames
where owner_kind = 'registered' and user_id is not null
on conflict (user_id) do update set username = excluded.username;

alter table public.minlauncher_social_profiles enable row level security;
revoke all on public.minlauncher_social_profiles from anon, authenticated;
grant select (user_id, username) on public.minlauncher_social_profiles to authenticated;
grant insert (user_id, username) on public.minlauncher_social_profiles to authenticated;
grant update (user_id, username) on public.minlauncher_social_profiles to authenticated;

create policy "social profiles are searchable by authenticated players"
  on public.minlauncher_social_profiles for select to authenticated
  using (true);

create policy "players create their own social profile"
  on public.minlauncher_social_profiles for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "players update their own social profile"
  on public.minlauncher_social_profiles for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create table public.minlauncher_friendships (
  requester_id uuid not null references public.minlauncher_social_profiles (user_id) on delete cascade,
  addressee_id uuid not null references public.minlauncher_social_profiles (user_id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  primary key (requester_id, addressee_id),
  check (requester_id <> addressee_id)
);

create index minlauncher_friendships_addressee_idx
  on public.minlauncher_friendships (addressee_id, status);

alter table public.minlauncher_friendships enable row level security;
revoke all on public.minlauncher_friendships from anon, authenticated;
grant select on public.minlauncher_friendships to authenticated;
grant insert (requester_id, addressee_id) on public.minlauncher_friendships to authenticated;
grant update (status) on public.minlauncher_friendships to authenticated;
grant delete on public.minlauncher_friendships to authenticated;

create policy "players read their own friendships"
  on public.minlauncher_friendships for select to authenticated
  using ((select auth.uid()) in (requester_id, addressee_id));

create policy "players send their own friend requests"
  on public.minlauncher_friendships for insert to authenticated
  with check (
    requester_id = (select auth.uid())
    and requester_id <> addressee_id
    and status = 'pending'
  );

create policy "recipients respond to pending requests"
  on public.minlauncher_friendships for update to authenticated
  using (addressee_id = (select auth.uid()) and status = 'pending')
  with check (addressee_id = (select auth.uid()) and status in ('accepted', 'declined'));

create policy "participants remove friendships"
  on public.minlauncher_friendships for delete to authenticated
  using ((select auth.uid()) in (requester_id, addressee_id));

create table public.minlauncher_presence (
  user_id uuid primary key references public.minlauncher_social_profiles (user_id) on delete cascade,
  instance_id text,
  instance_name text,
  game_version text not null,
  updated_at timestamptz not null default now()
);

create or replace function private.touch_minlauncher_presence()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function private.touch_minlauncher_presence() from public, anon, authenticated;

create trigger minlauncher_presence_server_timestamp
before insert or update on public.minlauncher_presence
for each row execute function private.touch_minlauncher_presence();

alter table public.minlauncher_presence enable row level security;
revoke all on public.minlauncher_presence from anon, authenticated;
grant select on public.minlauncher_presence to authenticated;
grant insert (user_id, instance_id, instance_name, game_version) on public.minlauncher_presence to authenticated;
grant update (user_id, instance_id, instance_name, game_version) on public.minlauncher_presence to authenticated;
grant delete on public.minlauncher_presence to authenticated;

create policy "players read their own and friends presence"
  on public.minlauncher_presence for select to authenticated
  using (
    user_id = (select auth.uid())
    or exists (
      select 1 from public.minlauncher_friendships f
      where f.status = 'accepted'
        and (
          (f.requester_id = (select auth.uid()) and f.addressee_id = minlauncher_presence.user_id)
          or (f.addressee_id = (select auth.uid()) and f.requester_id = minlauncher_presence.user_id)
        )
    )
  );

create policy "players publish their own presence"
  on public.minlauncher_presence for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "players update their own presence"
  on public.minlauncher_presence for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "players clear their own presence"
  on public.minlauncher_presence for delete to authenticated
  using (user_id = (select auth.uid()));

create table public.minlauncher_game_invites (
  id uuid primary key default gen_random_uuid(),
  from_id uuid not null references public.minlauncher_social_profiles (user_id) on delete cascade,
  to_id uuid not null references public.minlauncher_social_profiles (user_id) on delete cascade,
  instance_id text,
  instance_name text not null,
  game_version text not null,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  sent_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '5 minutes'),
  check (from_id <> to_id)
);

create index minlauncher_game_invites_recipient_idx
  on public.minlauncher_game_invites (to_id, sent_at desc);

alter table public.minlauncher_game_invites enable row level security;
revoke all on public.minlauncher_game_invites from anon, authenticated;
grant select on public.minlauncher_game_invites to authenticated;
grant insert (from_id, to_id, instance_id, instance_name, game_version) on public.minlauncher_game_invites to authenticated;
grant update (status) on public.minlauncher_game_invites to authenticated;

create policy "players read invitations they participate in"
  on public.minlauncher_game_invites for select to authenticated
  using ((select auth.uid()) in (from_id, to_id));

create policy "friends send game invitations"
  on public.minlauncher_game_invites for insert to authenticated
  with check (
    from_id = (select auth.uid())
    and from_id <> to_id
    and exists (
      select 1 from public.minlauncher_friendships f
      where f.status = 'accepted'
        and (
          (f.requester_id = from_id and f.addressee_id = to_id)
          or (f.addressee_id = from_id and f.requester_id = to_id)
        )
    )
  );

create policy "recipients respond to unexpired invitations"
  on public.minlauncher_game_invites for update to authenticated
  using (to_id = (select auth.uid()) and status = 'pending' and expires_at > now())
  with check (to_id = (select auth.uid()) and status in ('accepted', 'declined'));

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'minlauncher_friendships'
  ) then
    alter publication supabase_realtime add table public.minlauncher_friendships;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'minlauncher_presence'
  ) then
    alter publication supabase_realtime add table public.minlauncher_presence;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'minlauncher_game_invites'
  ) then
    alter publication supabase_realtime add table public.minlauncher_game_invites;
  end if;
end;
$$;
