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
