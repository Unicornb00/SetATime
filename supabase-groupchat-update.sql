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
