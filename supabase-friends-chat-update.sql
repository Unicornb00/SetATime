-- =====================================================================
-- SetATime: friends, privacy settings and chat  (UPDATE / FIX)
-- ---------------------------------------------------------------------
-- Run this ONCE in the Supabase SQL Editor if you already ran the old
-- supabase-setup.sql. It is safe to run again later.
--
-- Why it is needed: the old script created friend tables and functions
-- that the app never calls (different table shape, different function
-- names/arguments), and it had no chat tables at all. This script makes
-- the database match what app.js / api-supabase.js actually use.
-- =====================================================================

-- 1) Profile settings used by the Settings page -----------------------
alter table public.profiles
  add column if not exists bio text check (bio is null or char_length(bio) <= 160),
  add column if not exists bg_color text,
  add column if not exists accent_color text,
  add column if not exists profile_visibility text not null default 'friends'
    check (profile_visibility in ('friends','everyone')),
  add column if not exists friends_visibility text not null default 'friends'
    check (friends_visibility in ('friends','everyone','only_me'));

-- 2) Remove the old friend objects that did not match the app ---------
drop function if exists public.send_friend_request(uuid);
drop function if exists public.respond_friend_request(uuid, boolean);
drop table if exists public.friend_requests;

do $$
begin
  -- Old shape was friendships(user_id, friend_id). The app never used it.
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'friendships' and column_name = 'user_id'
  ) then
    drop table public.friendships cascade;
  end if;
end $$;

-- 3) Tables ------------------------------------------------------------
create table if not exists public.friendships (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references auth.users(id) on delete cascade,
  addressee_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted')),
  invited_email text,
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  check (requester_id <> addressee_id)
);
-- One row per pair of people, whichever way round.
create unique index if not exists friendships_pair_unique
  on public.friendships (least(requester_id, addressee_id), greatest(requester_id, addressee_id));
create index if not exists friendships_requester_idx on public.friendships (requester_id);
create index if not exists friendships_addressee_idx on public.friendships (addressee_id);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('direct','group')),
  title text check (title is null or char_length(title) between 1 and 60),
  direct_key text unique,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.conversation_members (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('admin','member')),
  joined_at timestamptz not null default now(),
  last_read_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);
create index if not exists conversation_members_user_idx on public.conversation_members (user_id);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists messages_conversation_idx on public.messages (conversation_id, created_at desc);

alter table public.friendships enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;

-- 4) Helper functions (security definer so policies cannot loop) -------
create or replace function public.are_friends(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and ((f.requester_id = a and f.addressee_id = b) or (f.requester_id = b and f.addressee_id = a))
  );
$$;

create or replace function public.is_conversation_member(cid uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.conversation_members m
    where m.conversation_id = cid and m.user_id = auth.uid()
  );
$$;

create or replace function public.shares_chat(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
    from public.conversation_members m1
    join public.conversation_members m2 on m2.conversation_id = m1.conversation_id
    where m1.user_id = a and m2.user_id = b
  );
$$;

-- Can the signed-in person see this profile? (mirrors the Settings choices)
create or replace function public.can_view_profile(target uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select auth.uid() is not null and (
    target = auth.uid()
    or exists (select 1 from public.profiles p where p.id = target and p.profile_visibility = 'everyone')
    or public.are_friends(auth.uid(), target)
    or exists (
      select 1 from public.friendships f
      where f.status = 'pending' and f.requester_id = target and f.addressee_id = auth.uid()
    )
    or public.shares_chat(auth.uid(), target)
  );
$$;

create or replace function public.can_view_friends_of(target uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select auth.uid() is not null and (
    target = auth.uid()
    or (
      public.can_view_profile(target)
      and exists (
        select 1 from public.profiles p
        where p.id = target
          and (p.friends_visibility = 'everyone'
               or (p.friends_visibility = 'friends' and public.are_friends(auth.uid(), target)))
      )
    )
  );
$$;

-- Direct chats need an accepted friendship; group chats just need membership.
create or replace function public.can_post_in(cid uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select public.is_conversation_member(cid) and exists (
    select 1 from public.conversations c
    where c.id = cid
      and (
        c.kind = 'group'
        or exists (
          select 1 from public.conversation_members m
          where m.conversation_id = cid and m.user_id <> auth.uid()
            and public.are_friends(auth.uid(), m.user_id)
        )
      )
  );
$$;

-- 5) Row-level security policies --------------------------------------
drop policy if exists "Profiles visible to authenticated users" on public.profiles;
drop policy if exists "Profiles visible by privacy settings" on public.profiles;
create policy "Profiles visible by privacy settings" on public.profiles
  for select to authenticated using (public.can_view_profile(id));

drop policy if exists "Users view their friendships" on public.friendships;
drop policy if exists "Users remove their friendships" on public.friendships;
drop policy if exists "Friendships visible to the people involved" on public.friendships;
drop policy if exists "Friendships can be removed by the people involved" on public.friendships;
create policy "Friendships visible to the people involved" on public.friendships
  for select to authenticated using (
    requester_id = auth.uid() or addressee_id = auth.uid()
    or (status = 'accepted'
        and (public.can_view_friends_of(requester_id) or public.can_view_friends_of(addressee_id)))
  );
-- Creating and answering requests only happens through the functions below.
create policy "Friendships can be removed by the people involved" on public.friendships
  for delete to authenticated using (requester_id = auth.uid() or addressee_id = auth.uid());

drop policy if exists "Members see their conversations" on public.conversations;
create policy "Members see their conversations" on public.conversations
  for select to authenticated using (public.is_conversation_member(id));

drop policy if exists "Members see chat members" on public.conversation_members;
drop policy if exists "People can leave chats" on public.conversation_members;
create policy "Members see chat members" on public.conversation_members
  for select to authenticated using (public.is_conversation_member(conversation_id));
create policy "People can leave chats" on public.conversation_members
  for delete to authenticated using (user_id = auth.uid());

drop policy if exists "Members read messages" on public.messages;
drop policy if exists "Members send messages" on public.messages;
create policy "Members read messages" on public.messages
  for select to authenticated using (public.is_conversation_member(conversation_id));
create policy "Members send messages" on public.messages
  for insert to authenticated with check (sender_id = auth.uid() and public.can_post_in(conversation_id));

-- Delete a chat once the last person has left it.
create or replace function public.cleanup_empty_conversation()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if not exists (select 1 from public.conversation_members where conversation_id = old.conversation_id) then
    delete from public.conversations where id = old.conversation_id;
  end if;
  return old;
end;
$$;
drop trigger if exists conversation_members_cleanup on public.conversation_members;
create trigger conversation_members_cleanup
  after delete on public.conversation_members
  for each row execute function public.cleanup_empty_conversation();

-- 6) The functions the app calls ---------------------------------------

-- Send a friend invite by email. Returns: sent | accepted | self | already_friends | already_pending
-- Unknown emails also return 'sent' so nobody can use this to find out who has an account.
create or replace function public.send_friend_request(p_target_email text)
returns text language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  clean text := lower(trim(coalesce(p_target_email, '')));
  target uuid;
  existing public.friendships%rowtype;
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if clean !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Please enter a valid email address.';
  end if;

  select u.id into target from auth.users u where lower(u.email) = clean limit 1;
  if target is not null and target = me then return 'self'; end if;

  if (select count(*) from public.friendships where requester_id = me and status = 'pending') >= 50 then
    raise exception 'You have too many pending friend requests. Wait for some replies first.';
  end if;

  if target is null then return 'sent'; end if;

  select * into existing from public.friendships f
  where (f.requester_id = me and f.addressee_id = target)
     or (f.requester_id = target and f.addressee_id = me);

  if found then
    if existing.status = 'accepted' then return 'already_friends'; end if;
    if existing.requester_id = me then return 'already_pending'; end if;
    -- They already invited me: sending an invite back just accepts it.
    update public.friendships
       set status = 'accepted', responded_at = now(), invited_email = null
     where id = existing.id;
    return 'accepted';
  end if;

  insert into public.friendships (requester_id, addressee_id, invited_email)
  values (me, target, clean);
  return 'sent';
end;
$$;

create or replace function public.respond_friend_request(p_request_id uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;

  if p_accept then
    update public.friendships
       set status = 'accepted', responded_at = now(), invited_email = null
     where id = p_request_id and addressee_id = auth.uid() and status = 'pending';
  else
    delete from public.friendships
     where id = p_request_id and addressee_id = auth.uid() and status = 'pending';
  end if;

  if not found then raise exception 'That friend request is no longer available.'; end if;
end;
$$;

create or replace function public.start_direct_chat(p_friend_id uuid)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  key text;
  cid uuid;
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if p_friend_id is null or p_friend_id = me or not public.are_friends(me, p_friend_id) then
    raise exception 'You can only message friends.';
  end if;

  key := least(me::text, p_friend_id::text) || ':' || greatest(me::text, p_friend_id::text);

  insert into public.conversations (kind, direct_key, created_by)
  values ('direct', key, me)
  on conflict (direct_key) do nothing;

  select c.id into cid from public.conversations c where c.direct_key = key;

  insert into public.conversation_members (conversation_id, user_id)
  values (cid, me), (cid, p_friend_id)
  on conflict do nothing;

  return cid;
end;
$$;

create or replace function public.create_group_chat(p_title text, p_member_ids uuid[])
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  name text := trim(coalesce(p_title, ''));
  ids uuid[];
  cid uuid;
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if name = '' or char_length(name) > 60 then
    raise exception 'Give your group chat a name (up to 60 characters).';
  end if;

  select coalesce(array_agg(distinct x), '{}') into ids
  from unnest(coalesce(p_member_ids, '{}')) as x where x <> me;

  if coalesce(array_length(ids, 1), 0) < 2 then
    raise exception 'Pick at least two friends for a group chat.';
  end if;
  if array_length(ids, 1) > 49 then raise exception 'Group chats are limited to 50 people.'; end if;
  if exists (select 1 from unnest(ids) as x where not public.are_friends(me, x)) then
    raise exception 'You can only add your friends.';
  end if;

  insert into public.conversations (kind, title, created_by)
  values ('group', name, me) returning id into cid;

  insert into public.conversation_members (conversation_id, user_id, role) values (cid, me, 'admin');
  insert into public.conversation_members (conversation_id, user_id)
  select cid, x from unnest(ids) as x;

  return cid;
end;
$$;

create or replace function public.add_chat_members(p_conversation_id uuid, p_member_ids uuid[])
returns void language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  ids uuid[];
begin
  if me is null then raise exception 'Please sign in first.'; end if;

  if not exists (
    select 1
    from public.conversations c
    join public.conversation_members m on m.conversation_id = c.id and m.user_id = me
    where c.id = p_conversation_id and c.kind = 'group' and m.role = 'admin'
  ) then
    raise exception 'Only group admins can add people.';
  end if;

  select coalesce(array_agg(distinct x), '{}') into ids
  from unnest(coalesce(p_member_ids, '{}')) as x where x <> me;

  if exists (select 1 from unnest(ids) as x where not public.are_friends(me, x)) then
    raise exception 'You can only add your friends.';
  end if;
  if (select count(*) from public.conversation_members where conversation_id = p_conversation_id)
       + coalesce(array_length(ids, 1), 0) > 50 then
    raise exception 'Group chats are limited to 50 people.';
  end if;

  insert into public.conversation_members (conversation_id, user_id)
  select p_conversation_id, x from unnest(ids) as x
  on conflict do nothing;
end;
$$;

create or replace function public.mark_conversation_read(p_conversation_id uuid)
returns void language sql security definer set search_path = public
as $$
  update public.conversation_members
     set last_read_at = now()
   where conversation_id = p_conversation_id and user_id = auth.uid();
$$;

-- 7) Permissions: signed-in users only ---------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'are_friends(uuid,uuid)', 'is_conversation_member(uuid)', 'shares_chat(uuid,uuid)',
    'can_view_profile(uuid)', 'can_view_friends_of(uuid)', 'can_post_in(uuid)',
    'send_friend_request(text)', 'respond_friend_request(uuid,boolean)',
    'start_direct_chat(uuid)', 'create_group_chat(text,uuid[])',
    'add_chat_members(uuid,uuid[])', 'mark_conversation_read(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- 8) Live updates (new messages and friend requests show up instantly) -
do $$
declare t text;
begin
  foreach t in array array['messages', 'friendships', 'conversation_members'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception
      when duplicate_object then null;   -- already added
      when undefined_object then null;   -- realtime not available
    end;
  end loop;
end $$;
