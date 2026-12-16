-- Harmless ping used by a scheduled GitHub Action so the free project isn't paused for inactivity.
-- Reads no user data.
create function public.keepalive() returns timestamptz
language sql stable security invoker set search_path = '' as $$ select now() $$;
revoke execute on function public.keepalive() from public;
grant execute on function public.keepalive() to anon, authenticated;
