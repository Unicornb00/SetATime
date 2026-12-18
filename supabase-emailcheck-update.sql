-- SetATime: lets the sign-in screen tell people whether an email already has an account.
-- Run once in Supabase > SQL Editor. Safe to run again.
-- It only answers yes/no for an email address. It never returns any other account data.

create or replace function public.email_has_account(p_email text)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1 from auth.users
    where lower(email) = lower(trim(p_email))
  );
$$;

revoke all on function public.email_has_account(text) from public;
grant execute on function public.email_has_account(text) to anon, authenticated;

notify pgrst, 'reload schema';
