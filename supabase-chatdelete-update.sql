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
