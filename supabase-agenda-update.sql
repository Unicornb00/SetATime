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
