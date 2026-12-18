-- =====================================================================
-- SetATime: full hangouts and full days
--   * A hangout that reached its maximum guests can't be joined until someone cancels.
--   * A day that reached the "Max guests" its owner set can't take more people
--     (joining their hangouts, or asking them for a moment).
-- Run once in Supabase > SQL Editor. Safe to run again.
--
-- Time zone: "which day is it" is worked out in Europe/Amsterdam time.
-- To use another time zone, change the name in app_local_date() below.
-- =====================================================================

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
