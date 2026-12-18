-- =====================================================================
-- SetATime: week + month planner
-- Lets people set a status for one specific date (on top of their usual
-- week). Friends can read it under the same rule as the weekly availability
-- (Settings > "Who can see my weekly availability").
-- =====================================================================

create table if not exists public.availability_days (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  status text not null check (status in ('not_available','available','after_work','private')),
  guest_limit integer not null default 0 check (guest_limit between 0 and 50),
  primary key (user_id, day)
);

alter table public.availability_days enable row level security;

drop policy if exists "Users manage own availability days" on public.availability_days;
create policy "Users manage own availability days" on public.availability_days
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "Friends can view availability days" on public.availability_days;
create policy "Friends can view availability days" on public.availability_days
  for select to authenticated using (public.can_view_agenda_of(user_id));

grant select, insert, update, delete on public.availability_days to authenticated;

-- Optional time from which friends may ask to hang out (empty = any time)
alter table public.availability
  add column if not exists available_from text
  check (available_from is null or available_from ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
alter table public.availability_days
  add column if not exists available_from text
  check (available_from is null or available_from ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

notify pgrst, 'reload schema';
