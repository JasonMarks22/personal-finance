-- Applied to the Supabase project. Kept here as a record of the database setup.

-- One private document of finance data per user.
create table public.finance_data (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  version bigint not null default 1,
  updated_at timestamptz not null default now(),
  constraint finance_data_size check (pg_column_size(data) < 20000000)
);

alter table public.finance_data enable row level security;

create policy "Users read their own data" on public.finance_data
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users create their own data" on public.finance_data
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users update their own data" on public.finance_data
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users delete their own data" on public.finance_data
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.finance_data from anon, public;
grant select, insert, update, delete on public.finance_data to authenticated;

-- Bump version on every save so two devices can't silently overwrite each other.
create function public.finance_data_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.version := old.version + 1;
  new.updated_at := now();
  new.user_id := old.user_id;
  return new;
end;
$$;
create trigger finance_data_touch before update on public.finance_data
  for each row execute function public.finance_data_touch();
revoke execute on function public.finance_data_touch() from public, anon, authenticated;

-- Only one account may ever exist: the owner's. Every later sign-up is refused.
create function public.only_one_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from auth.users where id <> new.id) then
    raise exception 'Sign-ups are closed for this app.';
  end if;
  return new;
end;
$$;
create trigger only_one_account before insert on auth.users
  for each row execute function public.only_one_account();
revoke execute on function public.only_one_account() from public, anon, authenticated;

-- Read-only view of transactions as rows, handy in pgAdmin / SQL editor. RLS still applies.
create view public.my_transactions with (security_invoker = true) as
select f.user_id,
       (t ->> 'date')::date as date,
       t ->> 'desc' as description,
       (t ->> 'amount')::numeric(14, 2) as amount,
       t ->> 'category' as category,
       t ->> 'account' as account
from public.finance_data f
cross join lateral jsonb_array_elements(coalesce(f.data -> 'transactions', '[]'::jsonb)) t;

revoke all on public.my_transactions from anon, public;
grant select on public.my_transactions to authenticated;
