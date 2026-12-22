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
