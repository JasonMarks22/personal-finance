-- Applied to the Supabase project. Raises the account limit from 1 to 10.
-- Each person's data stays private to them through the row-level security policies in 001.

create or replace function public.only_one_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Serialize sign-ups so two at the same moment can't both take the last place.
  perform pg_advisory_xact_lock(hashtext('finance_account_limit'));
  if (select count(*) from auth.users where id <> new.id) >= 10 then
    raise exception 'Sign-ups are closed for this app.';
  end if;
  return new;
end;
$$;

comment on function public.only_one_account() is 'Allows at most 10 accounts; later sign-ups are refused.';
