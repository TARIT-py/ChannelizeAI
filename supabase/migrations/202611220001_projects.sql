begin;

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  legacy_id text check (length(legacy_id) <= 250),
  document jsonb not null check (jsonb_typeof(document) = 'object' and octet_length(document::text) <= 700000),
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, legacy_id)
);
create index projects_owner_modified on public.projects (owner_id, updated_at desc, id);
create table public.project_versions (
  project_id uuid not null references public.projects(id) on delete cascade,
  version integer not null,
  document jsonb not null,
  created_at timestamptz not null default now(),
  primary key (project_id, version)
);

alter table public.projects enable row level security;
alter table public.project_versions enable row level security;
create policy own_projects on public.projects for all to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy own_versions on public.project_versions for select to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.owner_id = (select auth.uid())));

revoke all on public.projects, public.project_versions from anon, authenticated, public;
grant select, delete on public.projects to authenticated;
grant insert (document, legacy_id, owner_id) on public.projects to authenticated;
grant update (document) on public.projects to authenticated;
grant select on public.project_versions to authenticated;

create function public.set_project_version() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    new.version := old.version + 1;
    new.updated_at := clock_timestamp();
  end if;
  return new;
end;
$$;

create function public.record_project_version() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.project_versions (project_id, version, document)
  values (new.id, new.version, new.document);
  return new;
end;
$$;
create trigger set_project_version before update on public.projects
  for each row execute function public.set_project_version();
create trigger record_project_version after insert or update on public.projects
  for each row execute function public.record_project_version();
revoke all on function public.record_project_version() from public, anon, authenticated;

create table public.generation_usage (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  stage text not null check (stage in ('research','outline','generate','revise')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  succeeded boolean
);
create index generation_usage_owner_time on public.generation_usage (owner_id, started_at desc);
alter table public.generation_usage enable row level security;
revoke all on public.generation_usage from public, anon, authenticated;

create function public.reserve_generation(request_id uuid, stage_name text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  account uuid := auth.uid();
begin
  if account is null or stage_name not in ('research','outline','generate','revise') then
    raise exception 'Unauthorized';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(account::text, 0));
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

create function public.finish_generation(request_id uuid, succeeded boolean) returns void
language sql security definer set search_path = '' as $$
  update public.generation_usage g set finished_at = now(), succeeded = $2
  where g.id = $1 and owner_id = auth.uid() and finished_at is null;
$$;

revoke execute on function public.reserve_generation(uuid, text), public.finish_generation(uuid, boolean) from public, anon;
grant execute on function public.reserve_generation(uuid, text), public.finish_generation(uuid, boolean) to authenticated;

commit;
