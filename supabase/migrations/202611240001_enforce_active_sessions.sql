begin;

create or replace function public.draftforge_session_active() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from auth.sessions s
      where s.id = case
        when (auth.jwt() ->> 'session_id') ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        then (auth.jwt() ->> 'session_id')::uuid
      end
      and s.user_id = auth.uid()
      and (s.not_after is null or s.not_after > pg_catalog.statement_timestamp())
  );
$$;

-- Restrictive policies are ANDed with the existing ownership policies.
create policy active_project_session on public.projects
as restrictive for all to authenticated
using ((select public.draftforge_session_active()))
with check ((select public.draftforge_session_active()));

create policy active_version_session on public.project_versions
as restrictive for select to authenticated
using ((select public.draftforge_session_active()));

-- These SECURITY DEFINER functions bypass table RLS, so check explicitly.
create or replace function public.reserve_generation(request_id uuid, stage_name text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  account uuid := auth.uid();
begin
  if account is null or stage_name not in ('research','outline','generate','revise') then
    raise exception 'Unauthorized';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(account::text, 0));
  if not public.draftforge_session_active() then
    raise exception 'Active session required' using errcode = '42501';
  end if;
  if exists (select 1 from public.generation_usage where owner_id = account and finished_at is null
    and started_at > now() - interval '115 seconds') then return 'busy'; end if;
  if (select count(*) from public.generation_usage where owner_id = account and started_at > now() - interval '1 minute') >= 6
    or (select count(*) from public.generation_usage where owner_id = account and started_at > now() - interval '24 hours') >= 60 then
    return 'limited';
  end if;
  insert into public.generation_usage (id, owner_id, stage) values (request_id, account, stage_name);
  return 'allowed';
end;
$$;

create or replace function public.finish_generation(request_id uuid, succeeded boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.draftforge_session_active() then
    raise exception 'Active session required' using errcode = '42501';
  end if;
  update public.generation_usage g set finished_at = now(), succeeded = $2
  where g.id = $1 and owner_id = auth.uid() and finished_at is null;
end;
$$;

commit;
