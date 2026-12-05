-- Native CAD conversion queue. Rollback: restore job_part_file_set from the
-- preceding migration, drop the queue trigger/functions and table, then drop
-- job_files.derived_from_job_file_id (after removing derived files if desired).
alter table public.job_files add column derived_from_job_file_id uuid references public.job_files(id) on delete cascade;
create index job_files_derived_from_idx on public.job_files (derived_from_job_file_id);

create table public.native_cad_conversions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  source_job_file_id uuid not null unique references public.job_files(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'claimed', 'succeeded', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  claimed_by text,
  lease_expires_at timestamptz,
  error text check (char_length(error) <= 2000),
  output_step_path text,
  output_job_file_id uuid references public.job_files(id) on delete set null,
  sw_version text,
  missing_references jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index native_cad_conversions_claim_idx on public.native_cad_conversions (created_at) where status in ('queued', 'claimed');
create trigger touch_native_cad_conversions_updated_at before update on public.native_cad_conversions
for each row execute function public.touch_updated_at();
alter table public.native_cad_conversions enable row level security;
alter table public.native_cad_conversions force row level security;
create policy native_cad_conversions_select on public.native_cad_conversions for select to authenticated
using (public.user_can_access_job(job_id));
revoke all on public.native_cad_conversions from public, anon, authenticated;
grant select on public.native_cad_conversions to authenticated;
grant all on public.native_cad_conversions to service_role;

create function public.native_conversion_enqueue() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.file_kind = 'cad' and lower(new.original_name) ~ '\.(sldprt|sldasm)$'
    and new.derived_from_job_file_id is null then
    insert into public.native_cad_conversions (organization_id, job_id, source_job_file_id)
    values (new.organization_id, new.job_id, new.id) on conflict (source_job_file_id) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function public.native_conversion_enqueue() from public, anon, authenticated;
grant execute on function public.native_conversion_enqueue() to service_role;
create trigger native_conversion_enqueue after insert on public.job_files
for each row execute function public.native_conversion_enqueue();
insert into public.native_cad_conversions (organization_id, job_id, source_job_file_id)
select organization_id, job_id, id from public.job_files
where file_kind = 'cad' and lower(original_name) ~ '\.(sldprt|sldasm)$' and derived_from_job_file_id is null
on conflict (source_job_file_id) do nothing;

create function public.native_conversion_claim(p_worker text) returns setof public.native_cad_conversions
language plpgsql security definer set search_path = '' as $$
begin
  if p_worker is null or btrim(p_worker) = '' then raise exception 'worker required'; end if;
  return query
  update public.native_cad_conversions c
  set status = 'claimed', claimed_by = p_worker, lease_expires_at = now() + interval '10 minutes'
  where c.id = (
    select q.id from public.native_cad_conversions q
    where (q.status = 'queued' or (q.status = 'claimed' and q.lease_expires_at < now())) and q.attempts < 3
    order by q.created_at, q.id for update skip locked limit 1
  ) returning c.*;
end;
$$;

create function public.native_conversion_complete(p_id uuid, p_worker text, p_step_path text, p_step_sha256 text, p_step_bytes bigint, p_sw_version text, p_missing jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_conversion public.native_cad_conversions%rowtype; v_source public.job_files%rowtype; v_file_id uuid;
begin
  select * into v_conversion from public.native_cad_conversions where id = p_id for update;
  if not found or v_conversion.status <> 'claimed' or v_conversion.claimed_by is distinct from p_worker or p_worker is null then
    raise exception 'conversion not claimed by worker';
  end if;
  if p_step_path is null or left(p_step_path, length('derived/' || p_id::text || '/')) <> 'derived/' || p_id::text || '/'
    or p_step_path !~ '\.step$' or p_step_path like '%..%'
    or p_step_sha256 is null or p_step_sha256 !~ '^[0-9a-f]{64}$' or p_step_bytes is null or p_step_bytes <= 0
    or p_missing is null or jsonb_typeof(p_missing) <> 'array' then
    raise exception 'invalid conversion output';
  end if;
  select * into strict v_source from public.job_files where id = v_conversion.source_job_file_id;
  insert into public.job_files (job_id, organization_id, uploaded_by, file_kind, original_name, normalized_name,
    storage_bucket, storage_path, content_sha256, size_bytes, derived_from_job_file_id)
  values (v_source.job_id, v_source.organization_id, v_source.uploaded_by, 'cad',
    regexp_replace(v_source.original_name, '\.[^.]+$', '') || '.step', v_source.normalized_name,
    v_source.storage_bucket, p_step_path, p_step_sha256, p_step_bytes, v_source.id)
  returning id into v_file_id;
  update public.native_cad_conversions set status = 'succeeded', output_step_path = p_step_path,
    output_job_file_id = v_file_id, sw_version = p_sw_version, missing_references = p_missing,
    error = null, claimed_by = null, lease_expires_at = null where id = p_id;
  return v_file_id;
end;
$$;

create function public.native_conversion_fail(p_id uuid, p_worker text, p_error text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_status text;
begin
  update public.native_cad_conversions set attempts = attempts + 1,
    status = case when attempts + 1 < 3 then 'queued' else 'failed' end,
    error = left(p_error, 2000), claimed_by = null, lease_expires_at = null
  where id = p_id and status = 'claimed' and claimed_by = p_worker and p_worker is not null
  returning status into v_status;
  if not found then raise exception 'conversion not claimed by worker'; end if;
  return v_status;
end;
$$;
revoke all on function public.native_conversion_claim(text) from public, anon, authenticated;
revoke all on function public.native_conversion_complete(uuid, text, text, text, bigint, text, jsonb) from public, anon, authenticated;
revoke all on function public.native_conversion_fail(uuid, text, text) from public, anon, authenticated;
grant execute on function public.native_conversion_claim(text) to service_role;
grant execute on function public.native_conversion_complete(uuid, text, text, text, bigint, text, jsonb) to service_role;
grant execute on function public.native_conversion_fail(uuid, text, text) to service_role;

create or replace function public.job_part_file_set(p_job_id uuid)
returns table (
  normalized_name text,
  cad_file_id uuid,
  drawing_file_id uuid
)
language sql
stable
set search_path = public
as $$
  with normalized_keys as (
    select distinct file.normalized_name
    from public.job_files file
    where file.job_id = p_job_id
      and file.file_kind in ('cad', 'drawing')
  ),
  preferred_cad as (
    select distinct on (file.normalized_name)
      file.normalized_name,
      file.id as cad_file_id
    from public.job_files file
    where file.job_id = p_job_id
      and file.file_kind = 'cad'
      and file.derived_from_job_file_id is null
    order by
      file.normalized_name,
      (lower(file.original_name) ~ '\.(step|stp)$') desc,
      file.created_at desc,
      file.id desc
  ),
  latest_drawing as (
    select distinct on (file.normalized_name)
      file.normalized_name,
      file.id as drawing_file_id
    from public.job_files file
    where file.job_id = p_job_id
      and file.file_kind = 'drawing'
    order by file.normalized_name, file.created_at desc, file.id desc
  )
  select
    keyset.normalized_name,
    cad.cad_file_id,
    drawing.drawing_file_id
  from normalized_keys keyset
  left join preferred_cad cad
    on cad.normalized_name = keyset.normalized_name
  left join latest_drawing drawing
    on drawing.normalized_name = keyset.normalized_name;
$$;
