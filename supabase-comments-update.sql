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
