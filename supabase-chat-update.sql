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
