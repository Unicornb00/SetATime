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
