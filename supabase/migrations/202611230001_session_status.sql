begin;

-- Supabase access JWTs can remain valid after logout. Require the underlying
-- Auth session to exist for this token's verified user.
create function public.draftforge_session_active() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from auth.sessions s
      where s.id = case
        when (auth.jwt() ->> 'session_id') ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        then (auth.jwt() ->> 'session_id')::uuid
      end
      and s.user_id = auth.uid()
  );
$$;
revoke execute on function public.draftforge_session_active() from public, anon;
grant execute on function public.draftforge_session_active() to authenticated;

commit;
