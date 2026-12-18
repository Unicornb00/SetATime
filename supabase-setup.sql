-- SetATime starter schema for Supabase
-- Run this in Supabase SQL Editor. Then create two public storage buckets:
-- profile-photos and group-images. Keep the Supabase service_role key secret.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Friend',
  avatar_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 50),
  description text,
  image_url text,
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.group_members (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','admin','member')),
  joined_at timestamptz not null default now(),
  primary key (group_id,user_id)
);

create table if not exists public.hangouts (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references auth.users(id) on delete cascade,
  group_id uuid references public.groups(id) on delete set null,
  title text not null check (char_length(title) between 1 and 70),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  guest_limit integer not null default 5 check (guest_limit between 1 and 50),
  privacy text not null default 'group' check (privacy in ('group','private')),
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create table if not exists public.hangout_invites (
  hangout_id uuid not null references public.hangouts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'invited' check (status in ('invited','going','declined')),
  invited_at timestamptz not null default now(),
  primary key (hangout_id,user_id)
);

create table if not exists public.availability (
  user_id uuid not null references auth.users(id) on delete cascade,
  day_of_week integer not null check (day_of_week between 0 and 6),
  status text not null default 'not_available' check (status in ('not_available','available','after_work','private')),
  guest_limit integer not null default 0 check (guest_limit between 0 and 50),
  primary key (user_id,day_of_week)
);

create or replace function public.is_group_member(target_group uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select exists(select 1 from public.group_members gm where gm.group_id=target_group and gm.user_id=auth.uid()); $$;

create or replace function public.can_view_hangout(target_hangout uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select exists(
  select 1 from public.hangouts h
  where h.id=target_hangout and (
    h.host_id=auth.uid()
    or exists(select 1 from public.hangout_invites i where i.hangout_id=h.id and i.user_id=auth.uid())
    or (h.privacy='group' and h.group_id is not null and public.is_group_member(h.group_id))
  )
); $$;

alter table public.profiles enable row level security;
alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.hangouts enable row level security;
alter table public.hangout_invites enable row level security;
alter table public.availability enable row level security;

create policy "Profiles visible to authenticated users" on public.profiles for select to authenticated using (true);
create policy "Users insert own profile" on public.profiles for insert to authenticated with check (id=auth.uid());
create policy "Users update own profile" on public.profiles for update to authenticated using (id=auth.uid()) with check (id=auth.uid());

create policy "Group members can view groups" on public.groups for select to authenticated using (owner_id=auth.uid() or public.is_group_member(id));
create policy "Authenticated users create groups" on public.groups for insert to authenticated with check (owner_id=auth.uid());
create policy "Owners update groups" on public.groups for update to authenticated using (owner_id=auth.uid()) with check (owner_id=auth.uid());
create policy "Owners delete groups" on public.groups for delete to authenticated using (owner_id=auth.uid());

create policy "Members can view group membership" on public.group_members for select to authenticated using (user_id=auth.uid() or public.is_group_member(group_id));
create policy "Group owner can add members" on public.group_members for insert to authenticated with check (
  user_id=auth.uid() and exists(select 1 from public.groups g where g.id=group_id and g.owner_id=auth.uid())
);
create policy "Users can leave groups" on public.group_members for delete to authenticated using (user_id=auth.uid());

create policy "Users can view relevant hangouts" on public.hangouts for select to authenticated using (
  host_id=auth.uid() or (privacy='group' and group_id is not null and public.is_group_member(group_id))
  or exists(select 1 from public.hangout_invites i where i.hangout_id=id and i.user_id=auth.uid())
);
create policy "Hosts create hangouts" on public.hangouts for insert to authenticated with check (host_id=auth.uid());
create policy "Hosts update hangouts" on public.hangouts for update to authenticated using (host_id=auth.uid()) with check (host_id=auth.uid());
create policy "Hosts delete hangouts" on public.hangouts for delete to authenticated using (host_id=auth.uid());

create policy "Users view own invitations or host views" on public.hangout_invites for select to authenticated using (
  user_id=auth.uid() or exists(select 1 from public.hangouts h where h.id=hangout_id and h.host_id=auth.uid())
);
create policy "Hosts invite group members" on public.hangout_invites for insert to authenticated with check (
  exists(select 1 from public.hangouts h where h.id=hangout_id and h.host_id=auth.uid())
);
create policy "Invitees update own RSVP" on public.hangout_invites for update to authenticated using (user_id=auth.uid()) with check (user_id=auth.uid());

create policy "Users manage own availability" on public.availability for all to authenticated using (user_id=auth.uid()) with check (user_id=auth.uid());

-- Storage buckets should be created as PUBLIC for simple avatar display.
-- Upload policies restrict each user's own folder. Public URLs are readable.
insert into storage.buckets (id,name,public) values ('profile-photos','profile-photos',true) on conflict (id) do nothing;
insert into storage.buckets (id,name,public) values ('group-images','group-images',true) on conflict (id) do nothing;

create policy "Public read profile photos" on storage.objects for select using (bucket_id='profile-photos');
create policy "Users upload own profile photos" on storage.objects for insert to authenticated with check (bucket_id='profile-photos' and (storage.foldername(name))[1]=auth.uid()::text);
create policy "Users update own profile photos" on storage.objects for update to authenticated using (bucket_id='profile-photos' and (storage.foldername(name))[1]=auth.uid()::text) with check (bucket_id='profile-photos' and (storage.foldername(name))[1]=auth.uid()::text);

create policy "Public read group images" on storage.objects for select using (bucket_id='group-images');
create policy "Users upload own group images" on storage.objects for insert to authenticated with check (bucket_id='group-images' and (storage.foldername(name))[1]=auth.uid()::text);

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
-- =====================================================================
-- SetATime: managing friend groups (add / remove / block members)
-- ---------------------------------------------------------------------
-- Run this in the Supabase SQL Editor AFTER supabase-friends-chat-update.sql.
-- Safe to run more than once.
--
-- What it does:
--  * The group owner is now stored as a member (so member lists and counts are right)
--  * Owner can add friends, remove people, and block people from a group
--  * Members can leave a group (the owner deletes the group instead)
--  * Chat admins can remove people from a group chat
--  * People who share a group can see each other's name and photo
-- =====================================================================

-- 1) The owner is a member of their own group --------------------------
create or replace function public.add_owner_as_member()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  insert into public.group_members (group_id, user_id, role)
  values (new.id, new.owner_id, 'owner')
  on conflict do nothing;
  return new;
end;
$$;

drop trigger if exists groups_add_owner on public.groups;
create trigger groups_add_owner
  after insert on public.groups
  for each row execute function public.add_owner_as_member();

-- Groups created before this update
insert into public.group_members (group_id, user_id, role)
select id, owner_id, 'owner' from public.groups
on conflict do nothing;

-- 2) People blocked from a group ---------------------------------------
create table if not exists public.group_blocks (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  blocked_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
alter table public.group_blocks enable row level security;

drop policy if exists "Owner sees group blocks" on public.group_blocks;
create policy "Owner sees group blocks" on public.group_blocks
  for select to authenticated using (
    exists (select 1 from public.groups g where g.id = group_id and g.owner_id = auth.uid())
  );
-- Blocking and unblocking only happen through the functions below.

-- 3) Members can leave, but the owner cannot (they delete the group) ----
drop policy if exists "Users can leave groups" on public.group_members;
create policy "Users can leave groups" on public.group_members
  for delete to authenticated using (user_id = auth.uid() and role <> 'owner');

-- 4) People who share a group can see each other's name and photo -------
create or replace function public.shares_group(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
    from public.group_members m1
    join public.group_members m2 on m2.group_id = m1.group_id
    where m1.user_id = a and m2.user_id = b
  );
$$;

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
    or public.shares_group(auth.uid(), target)
  );
$$;

-- 5) Functions the app calls --------------------------------------------
create or replace function public.add_group_members(p_group_id uuid, p_member_ids uuid[])
returns void language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  ids uuid[];
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if not exists (select 1 from public.groups where id = p_group_id and owner_id = me) then
    raise exception 'Only the group owner can add people.';
  end if;

  select coalesce(array_agg(distinct x), '{}') into ids
  from unnest(coalesce(p_member_ids, '{}')) as x where x is not null and x <> me;

  if coalesce(array_length(ids, 1), 0) = 0 then
    raise exception 'Pick at least one friend to add.';
  end if;
  if exists (select 1 from unnest(ids) as x where not public.are_friends(me, x)) then
    raise exception 'You can only add your friends.';
  end if;
  if exists (select 1 from public.group_blocks b where b.group_id = p_group_id and b.user_id = any(ids)) then
    raise exception 'Someone you picked is blocked from this group. Unblock them first.';
  end if;
  if (select count(*) from public.group_members where group_id = p_group_id)
       + coalesce(array_length(ids, 1), 0) > 50 then
    raise exception 'Groups are limited to 50 people.';
  end if;

  insert into public.group_members (group_id, user_id)
  select p_group_id, x from unnest(ids) as x
  on conflict do nothing;
end;
$$;

create or replace function public.remove_group_member(p_group_id uuid, p_user_id uuid, p_block boolean default false)
returns void language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if not exists (select 1 from public.groups where id = p_group_id and owner_id = me) then
    raise exception 'Only the group owner can remove people.';
  end if;
  if p_user_id = me then
    raise exception 'The owner cannot be removed. Delete the group instead.';
  end if;

  delete from public.group_members where group_id = p_group_id and user_id = p_user_id;
  if not found then raise exception 'That person is not in this group.'; end if;

  -- They also lose access to this group's hangouts they were invited to.
  delete from public.hangout_invites i
   using public.hangouts h
   where i.hangout_id = h.id and h.group_id = p_group_id and i.user_id = p_user_id;

  if p_block then
    insert into public.group_blocks (group_id, user_id, blocked_by)
    values (p_group_id, p_user_id, me)
    on conflict do nothing;
  end if;
end;
$$;

create or replace function public.unblock_group_member(p_group_id uuid, p_user_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  if not exists (select 1 from public.groups where id = p_group_id and owner_id = auth.uid()) then
    raise exception 'Only the group owner can unblock people.';
  end if;
  delete from public.group_blocks where group_id = p_group_id and user_id = p_user_id;
end;
$$;

create or replace function public.remove_chat_member(p_conversation_id uuid, p_user_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if not exists (
    select 1
    from public.conversations c
    join public.conversation_members m on m.conversation_id = c.id and m.user_id = me
    where c.id = p_conversation_id and c.kind = 'group' and m.role = 'admin'
  ) then
    raise exception 'Only group admins can remove people.';
  end if;
  if p_user_id = me then
    raise exception 'Use "Leave chat" to leave yourself.';
  end if;
  delete from public.conversation_members
   where conversation_id = p_conversation_id and user_id = p_user_id;
  if not found then raise exception 'That person is not in this chat.'; end if;
end;
$$;

-- 6) Permissions: signed-in users only -----------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'shares_group(uuid,uuid)', 'add_group_members(uuid,uuid[])',
    'remove_group_member(uuid,uuid,boolean)', 'unblock_group_member(uuid,uuid)',
    'remove_chat_member(uuid,uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- 7) Live updates for group membership -----------------------------------
do $$
begin
  begin
    alter publication supabase_realtime add table public.group_members;
  exception
    when duplicate_object then null;
    when undefined_object then null;
  end;
end $$;
-- =====================================================================
-- SetATime: friends can see your agenda + hangouts  (and a hangout fix)
-- ---------------------------------------------------------------------
-- Run this in the Supabase SQL Editor AFTER supabase-friends-chat-update.sql
-- and supabase-groups-update.sql. Safe to run more than once.
--
-- What it does:
--  * FIXES creating/listing hangouts, which failed with
--    "infinite recursion detected in policy" in the original setup
--  * New hangout visibility "All my friends"
--  * Friends can see your weekly availability (you can switch this off in Settings)
-- =====================================================================

-- 1) Settings column -----------------------------------------------------
alter table public.profiles
  add column if not exists agenda_visibility text not null default 'friends'
    check (agenda_visibility in ('friends','only_me'));

-- 2) Hangouts can be shared with all friends -------------------------------
alter table public.hangouts drop constraint if exists hangouts_privacy_check;
alter table public.hangouts
  add constraint hangouts_privacy_check check (privacy in ('group','private','friends'));

-- 3) Helpers (security definer so the policies below cannot loop) ---------
create or replace function public.is_hangout_host(hid uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.hangouts h where h.id = hid and h.host_id = auth.uid());
$$;

create or replace function public.is_hangout_invitee(hid uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.hangout_invites i where i.hangout_id = hid and i.user_id = auth.uid()
  );
$$;

create or replace function public.can_view_agenda_of(target uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select auth.uid() is not null and (
    target = auth.uid()
    or (
      public.are_friends(auth.uid(), target)
      and exists (
        select 1 from public.profiles p
        where p.id = target and p.agenda_visibility = 'friends'
      )
    )
  );
$$;

-- 4) Policies ---------------------------------------------------------------
drop policy if exists "Users can view relevant hangouts" on public.hangouts;
create policy "Users can view relevant hangouts" on public.hangouts
  for select to authenticated using (
    host_id = auth.uid()
    or (privacy = 'group' and group_id is not null and public.is_group_member(group_id))
    or (privacy = 'friends' and public.are_friends(auth.uid(), host_id))
    or public.is_hangout_invitee(id)
  );

drop policy if exists "Users view own invitations or host views" on public.hangout_invites;
create policy "Users view own invitations or host views" on public.hangout_invites
  for select to authenticated using (
    user_id = auth.uid() or public.is_hangout_host(hangout_id)
  );

drop policy if exists "Hosts invite group members" on public.hangout_invites;
create policy "Hosts invite group members" on public.hangout_invites
  for insert to authenticated with check (public.is_hangout_host(hangout_id));

-- The owner keeps full control of their own availability (existing policy).
-- Friends may read it unless the owner switched it to "only me".
drop policy if exists "Friends can view availability" on public.availability;
create policy "Friends can view availability" on public.availability
  for select to authenticated using (public.can_view_agenda_of(user_id));

-- 5) Permissions ---------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'is_hangout_host(uuid)', 'is_hangout_invitee(uuid)', 'can_view_agenda_of(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
-- =====================================================================
-- SetATime: group chats - everyone can add friends, admins can delete
-- ---------------------------------------------------------------------
-- Run this in the Supabase SQL Editor AFTER supabase-friends-chat-update.sql
-- and supabase-groups-update.sql. Safe to run more than once.
--
--  * Any member of a group chat can add THEIR OWN friends (not only admins)
--  * Admins can delete a group chat for everyone
--  * If the last admin leaves, the longest-standing member becomes admin
--    (so a chat can never get stuck without anyone to manage it)
-- =====================================================================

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
    where c.id = p_conversation_id and c.kind = 'group'
  ) then
    raise exception 'You can only add people to a group chat you are in.';
  end if;

  select coalesce(array_agg(distinct x), '{}') into ids
  from unnest(coalesce(p_member_ids, '{}')) as x where x is not null and x <> me;

  if coalesce(array_length(ids, 1), 0) = 0 then
    raise exception 'Pick at least one friend to add.';
  end if;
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

create or replace function public.delete_group_chat(p_conversation_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  if not exists (
    select 1
    from public.conversations c
    join public.conversation_members m on m.conversation_id = c.id and m.user_id = auth.uid()
    where c.id = p_conversation_id and c.kind = 'group' and m.role = 'admin'
  ) then
    raise exception 'Only group admins can delete a group chat.';
  end if;
  delete from public.conversations where id = p_conversation_id;
end;
$$;

-- After someone leaves or is removed: delete empty chats, keep an admin around.
create or replace function public.cleanup_empty_conversation()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if not exists (select 1 from public.conversation_members where conversation_id = old.conversation_id) then
    delete from public.conversations where id = old.conversation_id;
  elsif exists (select 1 from public.conversations c where c.id = old.conversation_id and c.kind = 'group')
    and not exists (
      select 1 from public.conversation_members
      where conversation_id = old.conversation_id and role = 'admin'
    )
  then
    update public.conversation_members m
       set role = 'admin'
     where m.conversation_id = old.conversation_id
       and m.user_id = (
         select user_id from public.conversation_members
          where conversation_id = old.conversation_id
          order by joined_at, user_id
          limit 1
       );
  end if;
  return old;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['add_chat_members(uuid,uuid[])', 'delete_group_chat(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
-- =====================================================================
-- SetATime: invite friends to a hangout (all friends or specific ones)
-- ---------------------------------------------------------------------
-- Run this in the Supabase SQL Editor AFTER supabase-agenda-update.sql.
-- Safe to run more than once.
--
--  * Hosts invite all their friends, specific friends, or a group's members
--  * Invited people (and friends who can see the hangout) answer
--    "Going" or "Can't make it". The guest limit is enforced.
--  * Everyone who can see a hangout can see who is going
-- =====================================================================

-- Anyone who may see a hangout (now also: it is shared with all friends)
create or replace function public.can_view_hangout(target_hangout uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.hangouts h
    where h.id = target_hangout and (
      h.host_id = auth.uid()
      or exists (select 1 from public.hangout_invites i where i.hangout_id = h.id and i.user_id = auth.uid())
      or (h.privacy = 'group' and h.group_id is not null and public.is_group_member(h.group_id))
      or (h.privacy = 'friends' and public.are_friends(auth.uid(), h.host_id))
    )
  );
$$;

-- Invitations and answers only happen through the functions below, so the
-- guest limit and "friends only" rules cannot be bypassed.
drop policy if exists "Invitees update own RSVP" on public.hangout_invites;
drop policy if exists "Hosts invite group members" on public.hangout_invites;

-- Invite people. Returns how many were newly invited.
create or replace function public.invite_to_hangout(p_hangout_id uuid, p_user_ids uuid[])
returns integer language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  h public.hangouts%rowtype;
  ids uuid[];
  added integer := 0;
begin
  if me is null then raise exception 'Please sign in first.'; end if;

  select * into h from public.hangouts where id = p_hangout_id and host_id = me;
  if not found then raise exception 'Only the host can invite people.'; end if;

  select coalesce(array_agg(distinct x), '{}') into ids
  from unnest(coalesce(p_user_ids, '{}')) as x where x is not null and x <> me;
  if coalesce(array_length(ids, 1), 0) = 0 then return 0; end if;

  if exists (
    select 1 from unnest(ids) as x
    where not public.are_friends(me, x)
      and not (
        h.group_id is not null
        and exists (select 1 from public.group_members gm where gm.group_id = h.group_id and gm.user_id = x)
      )
  ) then
    raise exception 'You can only invite your friends or members of this hangout''s group.';
  end if;

  if (select count(*) from public.hangout_invites where hangout_id = p_hangout_id)
       + array_length(ids, 1) > 100 then
    raise exception 'A hangout can have at most 100 invitations.';
  end if;

  insert into public.hangout_invites (hangout_id, user_id)
  select p_hangout_id, x from unnest(ids) as x
  on conflict do nothing;
  get diagnostics added = row_count;
  return added;
end;
$$;

-- Answer an invitation: 'going' or 'declined'.
create or replace function public.respond_to_hangout(p_hangout_id uuid, p_status text)
returns void language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  h public.hangouts%rowtype;
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if p_status not in ('going', 'declined') then
    raise exception 'Choose going or declined.';
  end if;

  select * into h from public.hangouts where id = p_hangout_id for update;
  if not found or not public.can_view_hangout(p_hangout_id) then
    raise exception 'That hangout is not available.';
  end if;
  if h.host_id = me then raise exception 'You are the host of this hangout.'; end if;
  if h.ends_at < now() then raise exception 'That hangout is already over.'; end if;

  if p_status = 'going'
     and not exists (
       select 1 from public.hangout_invites where hangout_id = p_hangout_id and user_id = me and status = 'going'
     )
     and (select count(*) from public.hangout_invites where hangout_id = p_hangout_id and status = 'going') >= h.guest_limit
  then
    raise exception 'This hangout is full.';
  end if;

  insert into public.hangout_invites (hangout_id, user_id, status)
  values (p_hangout_id, me, p_status)
  on conflict (hangout_id, user_id) do update set status = excluded.status;
end;
$$;

-- Who is coming. Hosts see every invitation; everyone else sees who is going
-- (plus their own answer).
create or replace function public.hangout_guests(p_hangout_id uuid)
returns table (user_id uuid, status text)
language sql stable security definer set search_path = public
as $$
  select i.user_id, i.status
  from public.hangout_invites i
  where i.hangout_id = p_hangout_id
    and public.can_view_hangout(p_hangout_id)
    and (i.status = 'going' or i.user_id = auth.uid() or public.is_hangout_host(p_hangout_id));
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'can_view_hangout(uuid)', 'invite_to_hangout(uuid,uuid[])',
    'respond_to_hangout(uuid,text)', 'hangout_guests(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- Live updates when someone is invited or answers
do $$
begin
  begin
    alter publication supabase_realtime add table public.hangout_invites;
  exception
    when duplicate_object then null;
    when undefined_object then null;
  end;
end $$;
-- =====================================================================
-- SetATime: optional comment with your hangout answer
-- ---------------------------------------------------------------------
-- Run this in the Supabase SQL Editor AFTER supabase-invites-update.sql.
-- Safe to run more than once.
--
--  * When answering "Going" or "Can't make it" you can add a short comment
--    (up to 200 characters). It is always optional.
--  * The host sees every comment. Other guests see the comments of people
--    who are going. Someone who can't make it only shares that comment
--    with the host.
-- =====================================================================

alter table public.hangout_invites
  add column if not exists comment text
    check (comment is null or char_length(comment) <= 200);

-- The old 2-argument version is replaced (keeping both would confuse the API)
drop function if exists public.respond_to_hangout(uuid, text);

create or replace function public.respond_to_hangout(
  p_hangout_id uuid, p_status text, p_comment text default null
)
returns void language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  h public.hangouts%rowtype;
  note text := nullif(btrim(coalesce(p_comment, '')), '');
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if p_status not in ('going', 'declined') then
    raise exception 'Choose going or declined.';
  end if;
  if note is not null and char_length(note) > 200 then
    raise exception 'Comments can be at most 200 characters.';
  end if;

  select * into h from public.hangouts where id = p_hangout_id for update;
  if not found or not public.can_view_hangout(p_hangout_id) then
    raise exception 'That hangout is not available.';
  end if;
  if h.host_id = me then raise exception 'You are the host of this hangout.'; end if;
  if h.ends_at < now() then raise exception 'That hangout is already over.'; end if;

  if p_status = 'going'
     and not exists (
       select 1 from public.hangout_invites where hangout_id = p_hangout_id and user_id = me and status = 'going'
     )
     and (select count(*) from public.hangout_invites where hangout_id = p_hangout_id and status = 'going') >= h.guest_limit
  then
    raise exception 'This hangout is full.';
  end if;

  insert into public.hangout_invites (hangout_id, user_id, status, comment)
  values (p_hangout_id, me, p_status, note)
  on conflict (hangout_id, user_id)
  do update set status = excluded.status, comment = excluded.comment;
end;
$$;

-- The return type changes (adds comment), so the function is recreated.
drop function if exists public.hangout_guests(uuid);

create or replace function public.hangout_guests(p_hangout_id uuid)
returns table (user_id uuid, status text, comment text)
language sql stable security definer set search_path = public
as $$
  select i.user_id, i.status, i.comment
  from public.hangout_invites i
  where i.hangout_id = p_hangout_id
    and public.can_view_hangout(p_hangout_id)
    and (i.status = 'going' or i.user_id = auth.uid() or public.is_hangout_host(p_hangout_id));
$$;

do $$
declare f text;
begin
  foreach f in array array['respond_to_hangout(uuid,text,text)', 'hangout_guests(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
-- =====================================================================
-- SetATime: request a moment with a friend (accept / decline / other time)
-- ---------------------------------------------------------------------
-- Run this in the Supabase SQL Editor AFTER supabase-comments-update.sql.
-- Safe to run more than once.
--
--  * From a friend's agenda you can ask for a moment on a day to come
--  * They can accept, decline, or suggest another time/day
--  * You can then accept or decline that new time, or suggest yet another
--  * When someone accepts, a private hangout is created for both of you
-- =====================================================================

create table if not exists public.moment_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'Hangout' check (char_length(title) between 1 and 70),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  note text check (note is null or char_length(note) <= 200),
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  -- who made the current proposal; the OTHER person is the one who answers
  proposed_by uuid not null references auth.users(id) on delete cascade,
  hangout_id uuid references public.hangouts(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check (requester_id <> recipient_id)
);
create index if not exists moment_requests_requester_idx on public.moment_requests (requester_id);
create index if not exists moment_requests_recipient_idx on public.moment_requests (recipient_id);

alter table public.moment_requests enable row level security;

drop policy if exists "Moment requests visible to both people" on public.moment_requests;
create policy "Moment requests visible to both people" on public.moment_requests
  for select to authenticated using (requester_id = auth.uid() or recipient_id = auth.uid());
-- Everything else happens through the functions below.
revoke all on public.moment_requests from anon;
revoke insert, update, delete on public.moment_requests from authenticated;

-- Shared checks for a proposed time
create or replace function public.check_moment_time(p_starts timestamptz, p_ends timestamptz)
returns void language plpgsql stable
as $$
begin
  if p_starts is null or p_ends is null then raise exception 'Pick a date and time.'; end if;
  if p_ends <= p_starts then raise exception 'The end time must be after the start time.'; end if;
  if p_starts <= now() then raise exception 'Pick a time in the future.'; end if;
  if p_starts > now() + interval '1 year' then raise exception 'Pick a time within the next year.'; end if;
  if p_ends - p_starts > interval '24 hours' then raise exception 'A moment can last at most 24 hours.'; end if;
end;
$$;

-- Ask a friend for a moment. Returns the request id.
create or replace function public.request_moment(
  p_recipient uuid, p_title text, p_starts timestamptz, p_ends timestamptz, p_note text default null
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  t text := coalesce(nullif(btrim(coalesce(p_title, '')), ''), 'Hangout');
  n text := nullif(btrim(coalesce(p_note, '')), '');
  new_id uuid;
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if p_recipient is null or p_recipient = me then raise exception 'Pick a friend.'; end if;
  if not public.are_friends(me, p_recipient) then
    raise exception 'You can only ask your friends.';
  end if;
  if char_length(t) > 70 then raise exception 'The title can be at most 70 characters.'; end if;
  if n is not null and char_length(n) > 200 then
    raise exception 'The message can be at most 200 characters.';
  end if;
  perform public.check_moment_time(p_starts, p_ends);
  if (select count(*) from public.moment_requests
       where requester_id = me and recipient_id = p_recipient and status = 'pending') >= 5 then
    raise exception 'You already have 5 open requests with this friend. Wait for an answer first.';
  end if;

  insert into public.moment_requests (requester_id, recipient_id, title, starts_at, ends_at, note, proposed_by)
  values (me, p_recipient, t, p_starts, p_ends, n, me)
  returning id into new_id;
  return new_id;
end;
$$;

-- Answer a request. p_action: 'accept' | 'decline' | 'counter' (suggest another
-- time) for the person who has to answer, 'cancel' for the person who proposed.
create or replace function public.respond_moment_request(
  p_id uuid, p_action text,
  p_starts timestamptz default null, p_ends timestamptz default null, p_note text default null
)
returns void language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  r public.moment_requests%rowtype;
  n text := nullif(btrim(coalesce(p_note, '')), '');
  new_hangout uuid;
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if p_action not in ('accept', 'decline', 'counter', 'cancel') then
    raise exception 'Unknown answer.';
  end if;
  if n is not null and char_length(n) > 200 then
    raise exception 'The message can be at most 200 characters.';
  end if;

  select * into r from public.moment_requests
   where id = p_id and (requester_id = me or recipient_id = me) for update;
  if not found then raise exception 'That request is not available.'; end if;
  if r.status <> 'pending' then raise exception 'This request has already been answered.'; end if;

  if p_action = 'cancel' then
    if r.proposed_by <> me then raise exception 'Only the person who asked can cancel. You can decline instead.'; end if;
    update public.moment_requests set status = 'cancelled', updated_at = now() where id = p_id;
    return;
  end if;

  if r.proposed_by = me then raise exception 'Waiting for the other person to answer.'; end if;

  if p_action = 'decline' then
    update public.moment_requests
       set status = 'declined', note = coalesce(n, note), updated_at = now()
     where id = p_id;

  elsif p_action = 'counter' then
    perform public.check_moment_time(p_starts, p_ends);
    update public.moment_requests
       set starts_at = p_starts, ends_at = p_ends, note = n,
           proposed_by = me, updated_at = now()
     where id = p_id;

  else -- accept: both people get a private hangout
    if r.starts_at <= now() then raise exception 'That time has already passed. Suggest another time instead.'; end if;
    insert into public.hangouts (host_id, title, starts_at, ends_at, guest_limit, privacy)
    values (r.requester_id, r.title, r.starts_at, r.ends_at, 5, 'private')
    returning id into new_hangout;
    -- The friend is always "going": they either accepted, or proposed this time themselves.
    insert into public.hangout_invites (hangout_id, user_id, status)
    values (new_hangout, r.recipient_id, 'going');
    update public.moment_requests
       set status = 'accepted', hangout_id = new_hangout, note = coalesce(n, note), updated_at = now()
     where id = p_id;
  end if;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'check_moment_time(timestamptz,timestamptz)',
    'request_moment(uuid,text,timestamptz,timestamptz,text)',
    'respond_moment_request(uuid,text,timestamptz,timestamptz,text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- Live updates
do $$
begin
  begin
    alter publication supabase_realtime add table public.moment_requests;
  exception
    when duplicate_object then null;
    when undefined_object then null;
  end;
end $$;
-- =====================================================================
-- SetATime: every friend group gets its own group chat
-- ---------------------------------------------------------------------
-- Run this in the Supabase SQL Editor AFTER supabase-moments-update.sql.
-- Safe to run more than once.
--
--  * A new group automatically gets a group chat (same name)
--  * People who join the group are added to the chat
--  * People who are removed from the group (or leave it) leave the chat
--  * Deleting a group also deletes its chat
--  * Existing groups get their chat now, with all their current members
--  * Group members can open the chat from the group window
-- =====================================================================

alter table public.conversations
  add column if not exists group_id uuid references public.groups(id) on delete set null;
create unique index if not exists conversations_group_id_idx
  on public.conversations (group_id) where group_id is not null;

-- The chat that belongs to a group (created when missing).
create or replace function public.ensure_group_chat(p_group_id uuid)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  cid uuid;
  g public.groups%rowtype;
begin
  select id into cid from public.conversations where group_id = p_group_id;
  if cid is not null then return cid; end if;
  select * into g from public.groups where id = p_group_id;
  if not found then return null; end if;
  begin
    insert into public.conversations (kind, title, created_by, group_id)
    values ('group', left(g.name, 60), g.owner_id, g.id)
    returning id into cid;
  exception when unique_violation then
    select id into cid from public.conversations where group_id = p_group_id;
  end;
  return cid;
end;
$$;

-- Put every current group member in the group's chat.
create or replace function public.sync_group_chat(p_group_id uuid)
returns uuid language plpgsql security definer set search_path = public
as $$
declare cid uuid;
begin
  cid := public.ensure_group_chat(p_group_id);
  if cid is null then return null; end if;
  insert into public.conversation_members (conversation_id, user_id, role)
  select cid, m.user_id, case when m.role = 'owner' then 'admin' else 'member' end
  from public.group_members m
  where m.group_id = p_group_id
  on conflict do nothing;
  return cid;
end;
$$;

-- Joining a group = joining its chat
create or replace function public.group_member_joined()
returns trigger language plpgsql security definer set search_path = public
as $$
declare cid uuid;
begin
  cid := public.ensure_group_chat(new.group_id);
  if cid is not null then
    insert into public.conversation_members (conversation_id, user_id, role)
    values (cid, new.user_id, case when new.role = 'owner' then 'admin' else 'member' end)
    on conflict do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists group_members_join_chat on public.group_members;
create trigger group_members_join_chat
  after insert on public.group_members
  for each row execute function public.group_member_joined();

-- Leaving or being removed from a group = leaving its chat
create or replace function public.group_member_left()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  delete from public.conversation_members cm
   using public.conversations c
   where c.group_id = old.group_id
     and cm.conversation_id = c.id
     and cm.user_id = old.user_id;
  return old;
end;
$$;

drop trigger if exists group_members_leave_chat on public.group_members;
create trigger group_members_leave_chat
  after delete on public.group_members
  for each row execute function public.group_member_left();

-- Renaming a group renames its chat
create or replace function public.group_renamed()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  update public.conversations set title = left(new.name, 60) where group_id = new.id;
  return new;
end;
$$;

drop trigger if exists groups_rename_chat on public.groups;
create trigger groups_rename_chat
  after update of name on public.groups
  for each row when (old.name is distinct from new.name)
  execute function public.group_renamed();

-- Deleting a group deletes its chat too (messages included)
create or replace function public.group_deleted()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  delete from public.conversations where group_id = old.id;
  return old;
end;
$$;

drop trigger if exists groups_delete_chat on public.groups;
create trigger groups_delete_chat
  before delete on public.groups
  for each row execute function public.group_deleted();

-- Open the group's chat (members only). Also gives the chat to groups that
-- were made before this update, or brings you back if you left the chat.
create or replace function public.open_group_chat(p_group_id uuid)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  cid uuid;
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  -- The owner always belongs to their own group, even if an older version
  -- of the app never stored that. Fix it here.
  if exists (select 1 from public.groups where id = p_group_id and owner_id = me) then
    insert into public.group_members (group_id, user_id, role)
    values (p_group_id, me, 'owner')
    on conflict do nothing;
  end if;
  if not exists (select 1 from public.group_members where group_id = p_group_id and user_id = me) then
    raise exception 'Only members of this group can open its chat.';
  end if;
  select id into cid from public.conversations where group_id = p_group_id;
  if cid is null then
    cid := public.sync_group_chat(p_group_id);
  else
    insert into public.conversation_members (conversation_id, user_id, role)
    values (cid, me, 'member')
    on conflict do nothing;
  end if;
  return cid;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['open_group_chat(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  -- internal helpers are not callable by app users
  foreach f in array array['ensure_group_chat(uuid)', 'sync_group_chat(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end $$;

-- Every owner is a member of their own group (older groups may lack that row)
insert into public.group_members (group_id, user_id, role)
select id, owner_id, 'owner' from public.groups
on conflict do nothing;

-- Groups that already exist get their chat now
do $$
declare g record;
begin
  for g in select id from public.groups loop
    perform public.sync_group_chat(g.id);
  end loop;
end $$;
-- =====================================================================
-- SetATime: remove chats (private chats and group chats)
-- ---------------------------------------------------------------------
-- Run this in the Supabase SQL Editor AFTER supabase-groupchat-update.sql.
-- Safe to run more than once.
--
--  * Either person can delete a private (1-on-1) chat; it disappears for both
--  * Group chats: anyone can leave, admins can delete for everyone (as before)
-- =====================================================================

create or replace function public.delete_chat(p_conversation_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  c public.conversations%rowtype;
begin
  if me is null then raise exception 'Please sign in first.'; end if;

  select * into c from public.conversations where id = p_conversation_id;
  if not found or not exists (
    select 1 from public.conversation_members
     where conversation_id = c.id and user_id = me
  ) then
    raise exception 'That chat is not available.';
  end if;

  if c.kind = 'group' and not exists (
    select 1 from public.conversation_members
     where conversation_id = c.id and user_id = me and role = 'admin'
  ) then
    raise exception 'Only group admins can delete a group chat.';
  end if;

  delete from public.conversations where id = c.id;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['delete_chat(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
-- =====================================================================
-- SetATime: a picture as your background
-- ---------------------------------------------------------------------
-- Run this in the Supabase SQL Editor (any time after the earlier updates).
-- Safe to run more than once.
--
-- Settings > Appearance lets you choose a picture. It is stored in your
-- existing "profile-photos" storage bucket, and only this one column is new.
-- =====================================================================

alter table public.profiles
  add column if not exists bg_image_url text;
-- =====================================================================
-- SetATime: a friend's profile shows hangouts they are going to
-- ---------------------------------------------------------------------
-- Run this in the Supabase SQL Editor AFTER supabase-chatdelete-update.sql
-- (any time after supabase-invites-update.sql works). Safe to run more than once.
--
-- A friend's agenda page used to list only hangouts THEY host. It now also
-- lists hangouts they are going to (for example one you planned together),
-- as long as you are allowed to see that hangout.
-- =====================================================================

create or replace function public.hangouts_of(p_user_id uuid)
returns table (
  id uuid, title text, starts_at timestamptz, ends_at timestamptz,
  privacy text, group_id uuid, guest_limit integer, host_id uuid
)
language sql stable security definer set search_path = public
as $$
  select h.id, h.title, h.starts_at, h.ends_at, h.privacy, h.group_id, h.guest_limit, h.host_id
  from public.hangouts h
  where auth.uid() is not null
    and h.ends_at >= now()
    and public.can_view_hangout(h.id)
    and (
      h.host_id = p_user_id
      or exists (
        select 1 from public.hangout_invites i
         where i.hangout_id = h.id and i.user_id = p_user_id and i.status = 'going'
      )
    )
  order by h.starts_at
  limit 20;
$$;

revoke all on function public.hangouts_of(uuid) from public, anon;
grant execute on function public.hangouts_of(uuid) to authenticated;

-- =====================================================================
-- SetATime: week + month planner
-- Lets people set a status for one specific date (on top of their usual
-- week). Friends can read it under the same rule as the weekly availability
-- (Settings > "Who can see my weekly availability").
-- =====================================================================

create table if not exists public.availability_days (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  status text not null check (status in ('not_available','available','after_work','private')),
  guest_limit integer not null default 0 check (guest_limit between 0 and 50),
  primary key (user_id, day)
);

alter table public.availability_days enable row level security;

drop policy if exists "Users manage own availability days" on public.availability_days;
create policy "Users manage own availability days" on public.availability_days
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "Friends can view availability days" on public.availability_days;
create policy "Friends can view availability days" on public.availability_days
  for select to authenticated using (public.can_view_agenda_of(user_id));

grant select, insert, update, delete on public.availability_days to authenticated;

-- Optional time from which friends may ask to hang out (empty = any time)
alter table public.availability
  add column if not exists available_from text
  check (available_from is null or available_from ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
alter table public.availability_days
  add column if not exists available_from text
  check (available_from is null or available_from ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

notify pgrst, 'reload schema';


-- ---------------------------------------------------------------------------
-- Sign-in screen: does this email already have an account? (yes/no only)
-- ---------------------------------------------------------------------------
create or replace function public.email_has_account(p_email text)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1 from auth.users
    where lower(email) = lower(trim(p_email))
  );
$$;

revoke all on function public.email_has_account(text) from public;
grant execute on function public.email_has_account(text) to anon, authenticated;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- Full hangouts and full days (see supabase-full-update.sql)
-- ---------------------------------------------------------------------------
create or replace function public.app_local_date(ts timestamptz)
returns date language sql immutable
as $$ select (ts at time zone 'Europe/Amsterdam')::date $$;

-- The "Max guests" someone set for one date (the date overrides the usual week). 0 = no limit.
create or replace function public.day_guest_limit(p_user uuid, p_day date)
returns integer language sql stable security definer set search_path = public
as $$
  select coalesce(
    (select d.guest_limit from public.availability_days d where d.user_id = p_user and d.day = p_day),
    (select a.guest_limit from public.availability a
       where a.user_id = p_user and a.day_of_week = extract(isodow from p_day)::int - 1),
    0
  );
$$;

-- How many different people are coming to p_user that day (not counting p_exclude):
-- guests who said "going" to their hangouts + friends whose request they accepted.
create or replace function public.day_guest_count(p_user uuid, p_day date, p_exclude uuid default null)
returns integer language sql stable security definer set search_path = public
as $$
  select count(distinct x.u)::int from (
    select i.user_id as u
      from public.hangout_invites i
      join public.hangouts h on h.id = i.hangout_id
     where h.host_id = p_user and i.status = 'going'
       and public.app_local_date(h.starts_at) = p_day
    union all
    select r.requester_id as u
      from public.moment_requests r
     where r.recipient_id = p_user and r.status = 'accepted' and r.hangout_id is not null
       and public.app_local_date(r.starts_at) = p_day
  ) x
  where x.u <> p_user and x.u is distinct from p_exclude;
$$;

revoke all on function public.day_guest_limit(uuid, date) from public, anon, authenticated;
revoke all on function public.day_guest_count(uuid, date, uuid) from public, anon, authenticated;

-- Joining a hangout: refuse when the hangout or the day is full.
create or replace function public.respond_to_hangout(
  p_hangout_id uuid, p_status text, p_comment text default null
)
returns void language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  h public.hangouts%rowtype;
  note text := nullif(btrim(coalesce(p_comment, '')), '');
  d date;
  lim integer;
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if p_status not in ('going', 'declined') then
    raise exception 'Choose going or declined.';
  end if;
  if note is not null and char_length(note) > 200 then
    raise exception 'Comments can be at most 200 characters.';
  end if;

  select * into h from public.hangouts where id = p_hangout_id for update;
  if not found or not public.can_view_hangout(p_hangout_id) then
    raise exception 'That hangout is not available.';
  end if;
  if h.host_id = me then raise exception 'You are the host of this hangout.'; end if;
  if h.ends_at < now() then raise exception 'That hangout is already over.'; end if;

  if p_status = 'going'
     and not exists (
       select 1 from public.hangout_invites where hangout_id = p_hangout_id and user_id = me and status = 'going'
     )
  then
    if h.guest_limit > 0
       and (select count(*) from public.hangout_invites where hangout_id = p_hangout_id and status = 'going') >= h.guest_limit
    then
      raise exception 'This hangout is full. You can join if someone cancels.';
    end if;
    d := public.app_local_date(h.starts_at);
    lim := public.day_guest_limit(h.host_id, d);
    if lim > 0 and public.day_guest_count(h.host_id, d, me) >= lim then
      raise exception 'That day is full. You can join if someone cancels.';
    end if;
  end if;

  insert into public.hangout_invites (hangout_id, user_id, status, comment)
  values (p_hangout_id, me, p_status, note)
  on conflict (hangout_id, user_id)
  do update set status = excluded.status, comment = excluded.comment;
end;
$$;

-- Asking for a moment: refuse a full day, and refuse accepting onto a full day.
create or replace function public.moment_day_guard()
returns trigger language plpgsql security definer set search_path = public
as $$
declare d date; lim integer;
begin
  if tg_op = 'INSERT' or (new.status = 'accepted' and old.status is distinct from 'accepted') then
    if new.status in ('pending', 'accepted') then
      d := public.app_local_date(new.starts_at);
      lim := public.day_guest_limit(new.recipient_id, d);
      if lim > 0 and public.day_guest_count(new.recipient_id, d, new.requester_id) >= lim then
        raise exception 'That day is full. Try another day.';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists moment_day_guard on public.moment_requests;
create trigger moment_day_guard
  before insert or update on public.moment_requests
  for each row execute function public.moment_day_guard();

-- For the app: how full are these hangouts? (only ones you may see)
create or replace function public.hangout_spots(p_ids uuid[])
returns table (hangout_id uuid, going integer, max_guests integer, hangout_full boolean, day_full boolean)
language sql stable security definer set search_path = public
as $$
  select h.id, g.going, h.guest_limit,
         (h.guest_limit > 0 and g.going >= h.guest_limit),
         (l.lim > 0 and public.day_guest_count(h.host_id, public.app_local_date(h.starts_at), auth.uid()) >= l.lim)
    from public.hangouts h
   cross join lateral (
     select count(*)::int as going from public.hangout_invites i
      where i.hangout_id = h.id and i.status = 'going') g
   cross join lateral (
     select public.day_guest_limit(h.host_id, public.app_local_date(h.starts_at)) as lim) l
   where h.id = any (p_ids) and public.can_view_hangout(h.id);
$$;

-- For the app: which of this friend's days in a range are full?
create or replace function public.full_days_of(p_user uuid, p_from date, p_to date)
returns setof date
language sql stable security definer set search_path = public
as $$
  select s.d::date
    from generate_series(p_from::timestamp, least(p_to, p_from + 62)::timestamp, interval '1 day') as s(d)
   where auth.uid() is not null
     and public.can_view_agenda_of(p_user)
     and public.day_guest_limit(p_user, s.d::date) > 0
     and public.day_guest_count(p_user, s.d::date, auth.uid()) >= public.day_guest_limit(p_user, s.d::date);
$$;

revoke all on function public.hangout_spots(uuid[]) from public, anon;
revoke all on function public.full_days_of(uuid, date, date) from public, anon;
grant execute on function public.hangout_spots(uuid[]) to authenticated;
grant execute on function public.full_days_of(uuid, date, date) to authenticated;

notify pgrst, 'reload schema';
