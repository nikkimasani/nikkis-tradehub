-- Make TradeLab's cloud storage private to each signed-in account.
--
-- Before: public.user_data had no owner column and an "Allow all" policy, so
-- anyone with the app's public key could read or change every row, and the
-- app's own saves failed because they send a user_id.
--
-- After: every row belongs to one account and only that account can reach it.
-- Safe to run more than once. Run it AFTER the matching app version is live.

begin;

alter table public.user_data
  add column if not exists user_id uuid references auth.users (id) on delete cascade;

-- Rows saved without an owner cannot be matched to an account. They were
-- publicly readable, so any API key in them must be replaced, not kept.
delete from public.user_data where user_id is null;

alter table public.user_data alter column user_id set not null;

alter table public.user_data drop constraint if exists user_data_pkey;
alter table public.user_data add constraint user_data_pkey primary key (user_id, key);

alter table public.user_data enable row level security;

-- Policies combine with OR, so remove every existing one, whatever its name.
do $$
declare p record;
begin
  for p in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'user_data'
  loop
    execute format('drop policy %I on public.user_data', p.policyname);
  end loop;
end $$;

create policy user_data_owner_only on public.user_data
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.user_data from anon, public;
revoke all on public.user_data from authenticated;
grant select, insert, update, delete on public.user_data to authenticated;

commit;
