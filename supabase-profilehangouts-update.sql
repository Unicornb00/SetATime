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
