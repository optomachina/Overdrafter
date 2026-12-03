-- CAD package import records (OVD-1205, slice S3): SOLIDWORKS Pack and Go zips
-- and single assembly STEP files become PDM items, versions and assembly BOM
-- lines. The worker task (cad_package_import) is S4; the upload path that
-- requests imports is S5.
--
-- Blaine's approved defaults that this schema carries:
--   1. Reuse an item on a part-number match anywhere in the organization, or a
--      filename match in the same project; changed bytes add a new version;
--      geometry-only matches are recorded as suggestions, never merged.
--   2. Toolbox / McMaster hardware is a Purchased part: counted in the BOM,
--      never quoted for machining. A Toolbox file missing from the zip becomes
--      a list-only item version (no file).
--   3. The last-saved configuration builds the BOM lines; the other
--      configurations are kept on the version for the picker; suppressed and
--      excluded components go in the import report.
--   4. A multi-body STEP part stays one item; the split is a later user action.
--
-- Attempts: every request or retry of an import is a numbered attempt. The
-- queue task carries {cad_import_id, attempt}; every worker function takes the
-- attempt and refuses a stale one (cad_import_stale_attempt), and a retry
-- cancels the queued task of the previous attempt, so an old worker can never
-- write into, or close, a newer attempt.
--
-- Locks: every writer that can create an item takes pdm_lock_identity (one
-- advisory lock per identity key, part number and file basename in one
-- namespace, sorted) first: pdm_record_upload is redefined here to do so.
-- Then item rows (pdm_record_upload FOR UPDATE, imports FOR NO KEY UPDATE),
-- then the pdm-item-version advisory lock (pdm_assign_version_number). NO KEY
-- UPDATE does not conflict with the KEY SHARE that inserting a version takes
-- on its item.
--
-- Rollback: supabase/rollbacks/20261203062130_cad_package_imports.rollback.sql
-- drops the functions, cad_imports and the added columns. The enum value
-- cad_package_import stays (Postgres cannot drop enum values); nothing queues
-- it until the worker supports it.

set local lock_timeout = '5s';

alter type public.queue_task_type add value if not exists 'cad_package_import';

alter table public.items
  add column is_purchased boolean not null default false,
  add column purchase_source text,
  add constraint items_purchase_source_check check (
    purchase_source is null
    or purchase_source in ('toolbox', 'vendor_property', 'catalog_part_number', 'user')
  );

alter table public.items
  add column recorded_part_number text,
  add constraint items_recorded_part_number_check check (
    recorded_part_number is null or (part_number is null and char_length(btrim(recorded_part_number)) between 1 and 200)
  );

comment on column public.items.recorded_part_number is
  'Part number learned from a CAD import for an item created without one (part_number is immutable). Lookups by part number match it too.';

create index items_recorded_part_number_idx
  on public.items (organization_id, lower(btrim(recorded_part_number)))
  where recorded_part_number is not null;

comment on column public.items.is_purchased is
  'Purchased (bought) part: counted in assembly BOMs, never sent for machining quotes.';

alter table public.item_versions
  add column cad_configurations jsonb not null default '[]'::jsonb,
  add column geometry_signature text,
  add constraint item_versions_cad_configurations_check check (
    jsonb_typeof(cad_configurations) = 'array'
    and pg_column_size(cad_configurations) <= 262144
  ),
  add constraint item_versions_geometry_signature_check check (
    geometry_signature is null or geometry_signature ~ '^[0-9a-f]{64}$'
  );

comment on column public.item_versions.cad_configurations is
  'Configurations read from the CAD file, for the configuration picker. configuration_name is the one the BOM lines were built from.';
comment on column public.item_versions.geometry_signature is
  'Unit-aware geometry hash from the STEP reader. Equal signatures are only suggested as duplicates, never merged.';

create index item_versions_geometry_signature_idx
  on public.item_versions (organization_id, geometry_signature)
  where geometry_signature is not null;

create table public.cad_imports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  job_id uuid not null references public.jobs(id) on delete cascade,
  source_job_file_id uuid not null unique references public.job_files(id) on delete cascade,
  source_kind text not null,
  status text not null default 'queued',
  attempt integer not null default 1,
  root_item_version_id uuid references public.item_versions(id) on delete set null,
  configuration_name text,
  parts_total integer not null default 0,
  parts_done integer not null default 0,
  report jsonb not null default '{}'::jsonb,
  error text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  completed_at timestamptz,
  constraint cad_imports_source_kind_check check (source_kind in ('packgo_zip', 'step_assembly')),
  constraint cad_imports_status_check check (status in ('queued', 'running', 'succeeded', 'partial', 'failed')),
  constraint cad_imports_attempt_check check (attempt >= 1),
  constraint cad_imports_counts_check check (parts_total >= 0 and parts_done between 0 and parts_total),
  constraint cad_imports_report_check check (
    jsonb_typeof(report) = 'object' and pg_column_size(report) <= 1048576
  ),
  constraint cad_imports_error_check check (error is null or char_length(error) <= 2000),
  constraint cad_imports_configuration_check check (
    configuration_name is null or char_length(configuration_name) between 1 and 200
  ),
  constraint cad_imports_completed_check check ((status in ('succeeded', 'partial', 'failed')) = (completed_at is not null))
);

comment on table public.cad_imports is
  'One import of a Pack and Go zip or an assembly STEP. report holds missing references, suppressed or excluded components, geometry-match suggestions and per-file outcomes.';

create index cad_imports_job_idx on public.cad_imports (job_id, created_at desc);

create trigger touch_cad_imports_updated_at
before update on public.cad_imports
for each row execute function public.touch_updated_at();

alter table public.cad_imports enable row level security;
alter table public.cad_imports force row level security;
create policy cad_imports_select_accessible on public.cad_imports
for select to authenticated
using (public.user_can_access_job(job_id));
revoke all on public.cad_imports from public, anon, authenticated;
grant select on public.cad_imports to authenticated;
grant all on public.cad_imports to service_role;

-- One advisory lock per identity key an item lookup can match on (the part
-- number and the file basename share one namespace, because either becomes
-- items.identity_key), per organization, in sorted order. Every writer that
-- can create an item (pdm_record_upload, cad_import_resolve_item) takes these
-- before any item row lock.
create function public.pdm_lock_identity(p_organization_id uuid, p_part_key text, p_file_key text)
returns void
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_key text;
begin
  for v_key in
    select distinct key from unnest(array[p_part_key, p_file_key]) key where key is not null order by key
  loop
    perform pg_advisory_xact_lock(hashtextextended('pdm-identity:' || p_organization_id::text || ':' || v_key, 0));
  end loop;
end;
$$;

revoke all on function public.pdm_lock_identity(uuid, text, text) from public, anon;
grant execute on function public.pdm_lock_identity(uuid, text, text) to authenticated, service_role;

create or replace function public.pdm_record_upload(
  p_organization_id uuid,
  p_project_id uuid,
  p_job_id uuid,
  p_kind text,
  p_part_number text,
  p_filename text,
  p_display_name text,
  p_job_file_id uuid,
  p_comment text,
  p_created_by uuid
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_key text;
  v_part_key text;
  v_file_key text;
  v_item_id uuid;
  v_part_item_id uuid;
  v_file_item_id uuid;
  v_version_id uuid;
  v_created_by uuid;
  v_candidate record;
begin
  if p_kind not in ('part', 'assembly') then
    raise exception 'pdm_item_kind' using errcode = 'P0001';
  end if;
  if p_project_id is null and p_job_id is null then
    raise exception 'pdm_item_scope_required' using errcode = 'P0001';
  end if;
  v_key := public.pdm_identity_key(p_part_number, p_filename);
  if v_key is null then
    raise exception 'pdm_identity_required' using errcode = 'P0001';
  end if;
  if auth.uid() is not null and not public.pdm_item_editable(p_organization_id, p_project_id, p_job_id) then
    raise exception 'pdm_item_write_denied' using errcode = 'P0001';
  end if;

  v_created_by := case when auth.uid() is not null then auth.uid() else p_created_by end;
  v_part_key := nullif(lower(btrim(p_part_number)), '');
  v_file_key := nullif(public.normalize_file_basename(p_filename), '');

  -- OVD-1205: the same per-identity locks as cad_import_resolve_item, taken
  -- before any item row lock, so an upload and an import of one file cannot
  -- both create an item.
  perform public.pdm_lock_identity(p_organization_id, v_part_key, v_file_key);

  for v_candidate in
    select item.id, item.part_number, item.identity_key, item.filename, item.recorded_part_number
    from public.items item
    where item.organization_id = p_organization_id
      and (
        (p_project_id is not null and item.project_id = p_project_id)
        or (p_project_id is null and item.project_id is null and item.job_id = p_job_id)
      )
      and (
        (
          v_part_key is not null
          and (
            item.identity_key = v_part_key
            or lower(btrim(item.part_number)) = v_part_key
            or lower(btrim(item.recorded_part_number)) = v_part_key
          )
        )
        or (
          v_file_key is not null
          and (
            (
              item.part_number is null
              -- OVD-1205: an item that learned another part number through
              -- an import is not this file's item, as in
              -- cad_import_resolve_item.
              and (v_part_key is null or item.recorded_part_number is null or lower(btrim(item.recorded_part_number)) = v_part_key)
              and (
                item.identity_key = v_file_key
                or public.normalize_file_basename(item.filename) = v_file_key
              )
            )
            -- OVD-1205: a file without a part number matches any item with
            -- that file name, as cad_import_resolve_item does.
            or (v_part_key is null and public.normalize_file_basename(item.filename) = v_file_key)
          )
        )
      )
    order by item.id
    for update
  loop
    if v_part_key is not null and (
      v_candidate.identity_key = v_part_key
      or lower(btrim(v_candidate.part_number)) = v_part_key
      or lower(btrim(v_candidate.recorded_part_number)) = v_part_key
    ) then
      if v_part_item_id is not null and v_part_item_id is distinct from v_candidate.id then
        raise exception 'pdm_identity_conflict' using errcode = 'P0001';
      end if;
      v_part_item_id := v_candidate.id;
    end if;
    if v_file_key is not null
      and (
        (
          v_candidate.part_number is null
          and (v_part_key is null or v_candidate.recorded_part_number is null or lower(btrim(v_candidate.recorded_part_number)) = v_part_key)
          and (
            v_candidate.identity_key = v_file_key
            or public.normalize_file_basename(v_candidate.filename) = v_file_key
          )
        )
        or (v_part_key is null and public.normalize_file_basename(v_candidate.filename) = v_file_key)
      )
    then
      if v_file_item_id is not null and v_file_item_id is distinct from v_candidate.id then
        raise exception 'pdm_identity_conflict' using errcode = 'P0001';
      end if;
      v_file_item_id := v_candidate.id;
    end if;
  end loop;

  if v_part_item_id is not null and v_file_item_id is not null
    and v_part_item_id is distinct from v_file_item_id
  then
    raise exception 'pdm_identity_conflict' using errcode = 'P0001';
  end if;
  v_item_id := coalesce(v_part_item_id, v_file_item_id);

  -- OVD-1205: a file-name-only item matched by an upload that carries a part
  -- number learns it, as cad_import_resolve_item does.
  if v_item_id is not null and v_part_key is not null then
    update public.items item
    set recorded_part_number = left(btrim(p_part_number), 200)
    where item.id = v_item_id and item.part_number is null and item.recorded_part_number is null;
  end if;

  if v_item_id is null then
    begin
      insert into public.items (
        organization_id, project_id, job_id, kind, part_number, filename, display_name, created_by
      ) values (
        p_organization_id, p_project_id,
        case when p_project_id is null then p_job_id else null end,
        p_kind, nullif(btrim(p_part_number), ''),
        nullif(btrim(p_filename), ''), p_display_name, v_created_by
      )
      returning id into v_item_id;
    exception
      when unique_violation then
        if p_project_id is not null then
          select item.id into v_item_id
          from public.items item
          where item.organization_id = p_organization_id
            and item.project_id = p_project_id
            and item.identity_key = v_key;
        else
          select item.id into v_item_id
          from public.items item
          where item.organization_id = p_organization_id
            and item.project_id is null
            and item.job_id = p_job_id
            and item.identity_key = v_key;
        end if;
        if v_item_id is null then
          raise;
        end if;
    end;
  end if;

  insert into public.item_versions (
    item_id, organization_id, comment, job_file_id, created_by
  ) values (
    v_item_id, p_organization_id, p_comment, p_job_file_id, v_created_by
  )
  returning id into v_version_id;
  return v_version_id;
end;
$$;

-- Request an import of an uploaded file. Editors of the file's job, or the
-- service role, may call it. Idempotent per source file.
create function public.cad_import_request(p_job_file_id uuid, p_source_kind text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_file public.job_files%rowtype;
  v_project_id uuid;
  v_import_id uuid;
  v_attempt integer := 1;
begin
  if p_source_kind is null or p_source_kind not in ('packgo_zip', 'step_assembly') then
    raise exception 'cad_import_source_kind' using errcode = 'P0001';
  end if;
  select file.* into v_file from public.job_files file where file.id = p_job_file_id;
  if auth.uid() is not null then
    -- A missing file and a file the caller cannot edit answer the same, so
    -- the function is not an existence oracle for job_file ids.
    if v_file.id is null or not public.user_can_edit_job(v_file.job_id) then
      raise exception 'cad_import_write_denied' using errcode = 'P0001';
    end if;
  elsif auth.role() is distinct from 'service_role' then
    raise exception 'cad_import_write_denied' using errcode = 'P0001';
  elsif v_file.id is null then
    raise exception 'cad_import_file_not_found' using errcode = 'P0001';
  end if;
  if v_file.file_kind is distinct from 'cad' or v_file.derived_from_job_file_id is not null then
    raise exception 'cad_import_file_kind' using errcode = 'P0001';
  end if;
  if (p_source_kind = 'packgo_zip' and lower(v_file.original_name) !~ '\.zip$')
    or (p_source_kind = 'step_assembly' and lower(v_file.original_name) !~ '\.(step|stp)$')
  then
    raise exception 'cad_import_file_kind' using errcode = 'P0001';
  end if;

  select job.project_id into v_project_id from public.jobs job where job.id = v_file.job_id;

  insert into public.cad_imports (organization_id, project_id, job_id, source_job_file_id, source_kind, created_by)
  values (v_file.organization_id, v_project_id, v_file.job_id, v_file.id, p_source_kind, auth.uid())
  on conflict (source_job_file_id) do nothing
  returning id into v_import_id;

  if v_import_id is null then
    -- Already requested: a failed or partial import, or one left queued or
    -- running with no progress for an hour (a worker that stopped, or a task
    -- that ran out of retries before it could close the import), is queued
    -- again as a new attempt; a recent queued or running one, or a succeeded
    -- one, is returned as is.
    update public.cad_imports import
    set status = 'queued', attempt = import.attempt + 1, error = null, completed_at = null,
      parts_total = 0, parts_done = 0, report = '{}'::jsonb, root_item_version_id = null, configuration_name = null
    where import.source_job_file_id = v_file.id
      and import.source_kind = p_source_kind
      and (
        import.status in ('failed', 'partial')
        or (import.status in ('queued', 'running') and import.updated_at < timezone('utc', now()) - interval '1 hour')
      )
    returning import.id, import.attempt into v_import_id, v_attempt;
    if v_import_id is null then
      select import.id into v_import_id
      from public.cad_imports import
      where import.source_job_file_id = v_file.id and import.source_kind = p_source_kind;
      if v_import_id is null then
        raise exception 'cad_import_source_kind' using errcode = 'P0001';
      end if;
      return v_import_id;
    end if;
    -- Retire the previous attempt's task if no worker took it yet; a worker
    -- that did is fenced by the attempt number.
    update public.work_queue task
    set status = 'cancelled', last_error = 'superseded by attempt ' || v_attempt
    where task.task_type::text = 'cad_package_import'
      and task.payload ->> 'cad_import_id' = v_import_id::text
      and task.status = 'queued';
  end if;

  insert into public.work_queue (organization_id, job_id, task_type, payload)
  values (
    v_file.organization_id, v_file.job_id, 'cad_package_import'::text::public.queue_task_type,
    jsonb_build_object('cad_import_id', v_import_id, 'attempt', v_attempt)
  );
  return v_import_id;
end;
$$;

-- Worker: mark the import running and record progress.
create function public.cad_import_progress(p_import_id uuid, p_attempt integer, p_parts_total integer, p_parts_done integer)
returns void
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_import public.cad_imports%rowtype;
begin
  select import.* into v_import from public.cad_imports import where import.id = p_import_id for update;
  if v_import.id is null then
    raise exception 'cad_import_not_open' using errcode = 'P0001';
  end if;
  if v_import.attempt is distinct from p_attempt then
    raise exception 'cad_import_stale_attempt' using errcode = 'P0001';
  end if;
  if v_import.status not in ('queued', 'running') then
    raise exception 'cad_import_not_open' using errcode = 'P0001';
  end if;
  -- Progress never goes backwards within an attempt.
  update public.cad_imports
  set status = 'running',
    parts_total = greatest(p_parts_total, parts_done, p_parts_done),
    parts_done = greatest(parts_done, p_parts_done)
  where id = p_import_id;
end;
$$;

-- Worker: register one file taken out of the package (a Pack and Go member,
-- or a part extracted from an assembly STEP) as a job file derived from the
-- package, after the worker uploaded it to the package's bucket. The path is
-- content addressed (<job>/cad-imports/<import>/<sha256>/<name>), so a retry
-- returns the same row. Derived files are skipped by the native conversion
-- trigger and by job_part_file_set, and keep the package's normalized name,
-- so they never become job parts of their own.
create function public.cad_import_add_member_file(
  p_import_id uuid,
  p_attempt integer,
  p_storage_path text,
  p_original_name text,
  p_content_sha256 text,
  p_size_bytes bigint
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_import public.cad_imports%rowtype;
  v_source public.job_files%rowtype;
  v_file public.job_files%rowtype;
  v_file_id uuid;
begin
  select import.* into v_import from public.cad_imports import where import.id = p_import_id for update;
  if v_import.id is null then
    raise exception 'cad_import_not_open' using errcode = 'P0001';
  end if;
  if v_import.attempt is distinct from p_attempt then
    raise exception 'cad_import_stale_attempt' using errcode = 'P0001';
  end if;
  if v_import.status <> 'running' then
    raise exception 'cad_import_not_open' using errcode = 'P0001';
  end if;
  if p_content_sha256 is null or p_content_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'cad_import_hash' using errcode = 'P0001';
  end if;
  if p_size_bytes is null or p_size_bytes <= 0 then
    raise exception 'cad_import_member_file' using errcode = 'P0001';
  end if;
  if p_original_name is null or char_length(p_original_name) not between 1 and 255
    or p_original_name ~ '[/\\[:cntrl:]]' or p_original_name in ('.', '..')
  then
    raise exception 'cad_import_member_file' using errcode = 'P0001';
  end if;
  if p_storage_path is null
    or left(p_storage_path, char_length(v_import.job_id::text || '/cad-imports/' || v_import.id::text || '/' || p_content_sha256 || '/'))
      <> v_import.job_id::text || '/cad-imports/' || v_import.id::text || '/' || p_content_sha256 || '/'
    or p_storage_path !~ '^[0-9a-f-]{36}/cad-imports/[0-9a-f-]{36}/[0-9a-f]{64}/[A-Za-z0-9][A-Za-z0-9._-]{0,199}$'
  then
    raise exception 'cad_import_member_file' using errcode = 'P0001';
  end if;

  select file.* into strict v_source from public.job_files file where file.id = v_import.source_job_file_id;

  select file.* into v_file
  from public.job_files file
  where file.derived_from_job_file_id = v_source.id
    and file.storage_bucket = v_source.storage_bucket
    and file.storage_path = p_storage_path;
  if v_file.id is not null then
    if v_file.content_sha256 is distinct from p_content_sha256 then
      raise exception 'cad_import_member_file' using errcode = 'P0001';
    end if;
    return v_file.id;
  end if;

  insert into public.job_files (job_id, organization_id, uploaded_by, file_kind, original_name, normalized_name,
    storage_bucket, storage_path, content_sha256, size_bytes, derived_from_job_file_id)
  values (v_source.job_id, v_source.organization_id, v_source.uploaded_by, 'cad', p_original_name,
    v_source.normalized_name, v_source.storage_bucket, p_storage_path, p_content_sha256, p_size_bytes, v_source.id)
  returning id into v_file_id;
  return v_file_id;
end;
$$;

-- Worker: find or create the item for one file of the import and return the
-- version the BOM should point at.
--   outcome created       new item and first version
--   outcome new_version   existing item, bytes differ from its latest version
--   outcome reused        existing item, same bytes (or a list-only row) -> latest version
-- Part-number matches are searched organization-wide (same project first):
-- a part number is one item across the organization (approved default 1), so
-- an unambiguous match in another project is that item, and changed bytes add
-- a version to it when this job's files may be that item's versions (the job
-- is linked to its project); otherwise the file is refused with
-- cad_import_part_number_other_project, never made a second item. Several matches in other projects and none in this scope
-- are ambiguous and raise pdm_identity_conflict rather than merge by guesswork
-- or add a third item. Ambiguous identities in the project raise
-- pdm_identity_conflict too.
-- An assembly version holds one configuration's BOM, so an assembly is
-- reused only from a version with the same bytes and the same configuration;
-- the same file in another configuration gets a version of its own.
-- elsewhere_item_id is the item when it was found in another project (step
-- 2), so the report can say so; otherwise null.
create function public.cad_import_resolve_item(
  p_import_id uuid,
  p_attempt integer,
  p_kind text,
  p_part_number text,
  p_filename text,
  p_display_name text,
  p_job_file_id uuid,
  p_content_sha256 text,
  p_is_purchased boolean,
  p_purchase_source text,
  p_configuration_name text,
  p_cad_configurations jsonb,
  p_geometry_signature text
)
returns table (item_id uuid, item_version_id uuid, outcome text, elsewhere_item_id uuid)
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_import public.cad_imports%rowtype;
  v_part_key text;
  v_file_key text;
  v_item public.items%rowtype;
  v_latest public.item_versions%rowtype;
  v_match public.item_versions%rowtype;
  v_elsewhere uuid;
  v_elsewhere_count integer;
  v_version_id uuid;
  v_list_only boolean;
  v_lock_key text;
begin
  select import.* into v_import from public.cad_imports import where import.id = p_import_id for update;
  if v_import.id is null then
    raise exception 'cad_import_not_open' using errcode = 'P0001';
  end if;
  if v_import.attempt is distinct from p_attempt then
    raise exception 'cad_import_stale_attempt' using errcode = 'P0001';
  end if;
  if v_import.status <> 'running' then
    raise exception 'cad_import_not_open' using errcode = 'P0001';
  end if;
  if p_kind is null or p_kind not in ('part', 'assembly') then
    raise exception 'pdm_item_kind' using errcode = 'P0001';
  end if;
  v_list_only := p_job_file_id is null;
  if v_list_only <> (p_content_sha256 is null) then
    raise exception 'cad_import_file_and_hash_together' using errcode = 'P0001';
  end if;
  if p_content_sha256 is not null and p_content_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'cad_import_hash' using errcode = 'P0001';
  end if;
  if v_list_only and p_kind <> 'part' then
    raise exception 'cad_import_list_only_part' using errcode = 'P0001';
  end if;
  if not v_list_only and not exists (
    select 1 from public.job_files file
    where file.id = p_job_file_id and file.job_id = v_import.job_id and file.organization_id = v_import.organization_id
  ) then
    raise exception 'cad_import_file_scope' using errcode = 'P0001';
  end if;

  v_part_key := nullif(lower(btrim(p_part_number)), '');
  v_file_key := nullif(public.normalize_file_basename(p_filename), '');
  if v_part_key is null and v_file_key is null then
    raise exception 'pdm_identity_required' using errcode = 'P0001';
  end if;

  -- Serialize resolution per organization and identity so no two writers
  -- (imports or pdm_record_upload) can create the same item twice.
  perform public.pdm_lock_identity(v_import.organization_id, v_part_key, v_file_key);

  -- 1. Part number in this import's scope (project, or job when unscoped).
  if v_part_key is not null then
    select item.* into v_item
    from public.items item
    where item.organization_id = v_import.organization_id
      and (
        (v_import.project_id is not null and item.project_id = v_import.project_id)
        or (v_import.project_id is null and item.project_id is null and item.job_id = v_import.job_id)
      )
      and lower(btrim(coalesce(item.part_number, item.recorded_part_number))) = v_part_key
    order by item.created_at, item.id
    limit 1
    for no key update;
    -- A file-name-only item already holds this key in the scope; the unique
    -- identity index allows one of them, so refuse rather than merge.
    if v_item.id is null and exists (
      select 1 from public.items item
      where item.organization_id = v_import.organization_id
        and (
          (v_import.project_id is not null and item.project_id = v_import.project_id)
          or (v_import.project_id is null and item.project_id is null and item.job_id = v_import.job_id)
        )
        and item.part_number is null
        and item.recorded_part_number is null
        and item.identity_key = v_part_key
    ) then
      raise exception 'pdm_identity_conflict' using errcode = 'P0001';
    end if;
  end if;

  -- 2. Part number elsewhere in the organization: one match is the same item
  -- (reused for the same bytes, a new version for changed bytes, below);
  -- several are ambiguous.
  if v_item.id is null and v_part_key is not null then
    select count(*), min(item.id::text)::uuid into v_elsewhere_count, v_elsewhere
    from public.items item
    where item.organization_id = v_import.organization_id
      and lower(btrim(coalesce(item.part_number, item.recorded_part_number))) = v_part_key;
    if v_elsewhere_count > 1 then
      raise exception 'pdm_identity_conflict' using errcode = 'P0001',
        detail = 'part number matches several items in other projects';
    end if;
    if v_elsewhere_count = 1 then
      select item.* into v_item from public.items item where item.id = v_elsewhere for no key update;
    end if;
  end if;

  -- 3. Filename in the same scope. A file with a part number only matches
  -- items without one; a file without a part number matches any item with
  -- that file name. Two candidates are a conflict, never a guess.
  if v_item.id is null and v_file_key is not null then
    if (
      select count(*) from public.items item
      where item.organization_id = v_import.organization_id
        and (
          (v_import.project_id is not null and item.project_id = v_import.project_id)
          or (v_import.project_id is null and item.project_id is null and item.job_id = v_import.job_id)
        )
        and (
          v_part_key is null
          or (item.part_number is null and (item.recorded_part_number is null or lower(btrim(item.recorded_part_number)) = v_part_key))
        )
        and (
          (item.part_number is null and item.identity_key = v_file_key)
          or public.normalize_file_basename(item.filename) = v_file_key
        )
    ) > 1 then
      raise exception 'pdm_identity_conflict' using errcode = 'P0001';
    end if;
    select item.* into v_item
    from public.items item
    where item.organization_id = v_import.organization_id
      and (
        (v_import.project_id is not null and item.project_id = v_import.project_id)
        or (v_import.project_id is null and item.project_id is null and item.job_id = v_import.job_id)
      )
      and (
          v_part_key is null
          or (item.part_number is null and (item.recorded_part_number is null or lower(btrim(item.recorded_part_number)) = v_part_key))
        )
      and (
        (item.part_number is null and item.identity_key = v_file_key)
        or public.normalize_file_basename(item.filename) = v_file_key
      )
    for no key update;
  end if;

  if v_item.id is not null and v_item.kind is distinct from p_kind then
    raise exception 'cad_import_kind_conflict' using errcode = 'P0001';
  end if;

  -- A file-name-only item reused by a file that carries a part number learns
  -- that part number (part_number itself is immutable), so the next import of
  -- the part under another file name finds it by part number.
  if v_item.id is not null and v_part_key is not null and v_item.part_number is null
    and v_item.recorded_part_number is null
  then
    update public.items set recorded_part_number = left(btrim(p_part_number), 200) where id = v_item.id
    returning * into v_item;
  end if;

  if v_item.id is null then
    -- Another item in the scope already holds the identity this one would
    -- take (for example a file named like another item's part number): a
    -- conflict, never a raw unique-key error.
    if exists (
      select 1 from public.items item
      where item.organization_id = v_import.organization_id
        and (
          (v_import.project_id is not null and item.project_id = v_import.project_id)
          or (v_import.project_id is null and item.project_id is null and item.job_id = v_import.job_id)
        )
        and item.identity_key = coalesce(v_part_key, v_file_key)
    ) then
      raise exception 'pdm_identity_conflict' using errcode = 'P0001';
    end if;
    begin
      insert into public.items (organization_id, project_id, job_id, kind, part_number, filename, display_name, created_by,
        is_purchased, purchase_source)
      values (
        v_import.organization_id, v_import.project_id,
        case when v_import.project_id is null then v_import.job_id else null end,
        p_kind, nullif(btrim(p_part_number), ''), nullif(btrim(p_filename), ''),
        left(coalesce(nullif(btrim(p_display_name), ''), nullif(btrim(p_part_number), ''), btrim(p_filename)), 300),
        v_import.created_by,
        coalesce(p_is_purchased, false), case when coalesce(p_is_purchased, false) then p_purchase_source end
      )
      returning * into v_item;
    exception
      when unique_violation then
        raise exception 'pdm_identity_conflict' using errcode = 'P0001';
    end;
    outcome := 'created';
  else
    if coalesce(p_is_purchased, false) and not v_item.is_purchased then
      update public.items set is_purchased = true, purchase_source = p_purchase_source where id = v_item.id;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('pdm-item-version:' || v_item.id::text, 0));
    select version.* into v_latest
    from public.item_versions version
    where version.item_id = v_item.id
    order by version.version_number desc
    limit 1;
    if p_kind = 'assembly' then
      -- One configuration's BOM per assembly version: the latest version with
      -- these bytes and this configuration, if any.
      select version.* into v_match
      from public.item_versions version
      where version.item_id = v_item.id
        and version.content_sha256 = p_content_sha256
        and version.configuration_name is not distinct from p_configuration_name
      order by version.version_number desc
      limit 1;
    elsif v_latest.id is not null and (v_list_only or v_latest.content_sha256 = p_content_sha256) then
      v_match := v_latest;
    end if;
    if v_match.id is not null then
      item_id := v_item.id;
      item_version_id := v_match.id;
      outcome := 'reused';
      elsewhere_item_id := v_elsewhere;
      return next;
      return;
    end if;
    outcome := case when v_latest.id is null then 'created' else 'new_version' end;
  end if;

  begin
    insert into public.item_versions (item_id, organization_id, comment, configuration_name, job_file_id, content_sha256,
      cad_configurations, geometry_signature, created_by)
    values (
      v_item.id, v_import.organization_id, 'Imported from ' || v_import.source_kind,
      p_configuration_name, p_job_file_id, p_content_sha256,
      coalesce(p_cad_configurations, '[]'::jsonb), p_geometry_signature, v_import.created_by
    )
    returning id into v_version_id;
  exception
    when sqlstate 'P0001' then
      -- The organization's item with this part number lives in a project this
      -- job's files are not part of, so the changed file cannot become its
      -- version (pdm_assert_version_files). Refuse the file instead of
      -- creating a second item with the same part number.
      if sqlerrm = 'pdm_version_file_scope' and v_elsewhere is not null then
        raise exception 'cad_import_part_number_other_project' using errcode = 'P0001',
          detail = 'item ' || v_elsewhere::text || ' holds this part number in a project this job is not linked to';
      end if;
      raise;
  end;

  item_id := v_item.id;
  item_version_id := v_version_id;
  elsewhere_item_id := v_elsewhere;
  return next;
end;
$$;

-- The BOM lines of one version in a comparable form (used by write_bom).
create function public.cad_import_bom_signature(p_item_version_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'child', line.child_item_version_id, 'quantity', line.quantity, 'path', line.instance_path,
      'bought', line.is_bought_part, 'configuration', line.configuration_name,
      'transform', coalesce(line.transform, 'null'::jsonb))
    order by line.instance_path), '[]'::jsonb)
  from public.assembly_bom_lines line
  where line.assembly_item_version_id = p_item_version_id;
$$;

-- Worker: write the BOM lines of one assembly version (the active
-- configuration). Lines are an object array:
--   {child_item_version_id, quantity, instance_path, transform?, is_bought_part?}
-- Returns the version that holds exactly these lines, and how:
--   written      the version had no lines; they were written to it
--   unchanged    the version, or the latest version of the item with the same
--                bytes and configuration, already holds these lines
--   new_version  the version already held other lines (a BOM is history and is
--                never rewritten), so a new version of the item with the same
--                file and configuration was added to hold these lines
-- The caller points parents and the import's root at the returned version.
create function public.cad_import_write_bom(p_import_id uuid, p_attempt integer, p_assembly_item_version_id uuid, p_lines jsonb)
returns table (item_version_id uuid, outcome text)
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_import public.cad_imports%rowtype;
  v_version public.item_versions%rowtype;
  v_sibling public.item_versions%rowtype;
  v_existing jsonb;
  v_incoming jsonb;
  v_target uuid;
begin
  select import.* into v_import from public.cad_imports import where import.id = p_import_id for update;
  if v_import.id is null then
    raise exception 'cad_import_not_open' using errcode = 'P0001';
  end if;
  if v_import.attempt is distinct from p_attempt then
    raise exception 'cad_import_stale_attempt' using errcode = 'P0001';
  end if;
  if v_import.status <> 'running' then
    raise exception 'cad_import_not_open' using errcode = 'P0001';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0
    or jsonb_array_length(p_lines) > 5000
  then
    raise exception 'cad_import_bom_lines' using errcode = 'P0001';
  end if;
  -- Lock the parent version so two imports cannot both see it without lines.
  select version.* into v_version from public.item_versions version where version.id = p_assembly_item_version_id for update;
  if v_version.id is null or v_version.organization_id is distinct from v_import.organization_id then
    raise exception 'pdm_bom_organization_mismatch' using errcode = 'P0001';
  end if;

  v_existing := public.cad_import_bom_signature(v_version.id);

  select coalesce(jsonb_agg(jsonb_build_object(
      'child', (entry ->> 'child_item_version_id')::uuid, 'quantity', (entry ->> 'quantity')::integer,
      'path', entry ->> 'instance_path', 'bought', coalesce((entry ->> 'is_bought_part')::boolean, false),
      'configuration', v_version.configuration_name,
      'transform', coalesce(entry -> 'transform', 'null'::jsonb))
    order by entry ->> 'instance_path'), '[]'::jsonb)
  into v_incoming
  from jsonb_array_elements(p_lines) entry;

  v_target := v_version.id;
  outcome := 'written';
  if jsonb_array_length(v_existing) > 0 then
    if v_existing = v_incoming then
      item_version_id := v_version.id;
      outcome := 'unchanged';
      return next;
      return;
    end if;
    -- The version's BOM is history. Serialize with pdm_assign_version_number,
    -- then use the latest sibling (same item, bytes and configuration) when it
    -- already holds these lines (a retry), or add a version for them.
    perform pg_advisory_xact_lock(hashtextextended('pdm-item-version:' || v_version.item_id::text, 0));
    select version.* into v_sibling
    from public.item_versions version
    where version.item_id = v_version.item_id
      and version.id <> v_version.id
      and version.content_sha256 is not distinct from v_version.content_sha256
      and version.configuration_name is not distinct from v_version.configuration_name
    order by version.version_number desc
    limit 1;
    if v_sibling.id is not null and public.cad_import_bom_signature(v_sibling.id) = v_incoming then
      item_version_id := v_sibling.id;
      outcome := 'unchanged';
      return next;
      return;
    end if;
    insert into public.item_versions (item_id, organization_id, comment, configuration_name, job_file_id, content_sha256,
      cad_configurations, geometry_signature, created_by)
    values (
      v_version.item_id, v_version.organization_id, 'Imported from ' || v_import.source_kind || ': BOM changed',
      v_version.configuration_name, v_version.job_file_id, v_version.content_sha256,
      v_version.cad_configurations, v_version.geometry_signature, v_import.created_by
    )
    returning id into v_target;
    outcome := 'new_version';
  end if;

  insert into public.assembly_bom_lines (assembly_item_version_id, child_item_version_id, organization_id, quantity,
    instance_path, transform, is_bought_part, configuration_name)
  select v_target, (entry ->> 'child_item_version_id')::uuid, v_import.organization_id,
    (entry ->> 'quantity')::integer, entry ->> 'instance_path', nullif(entry -> 'transform', 'null'::jsonb),
    coalesce((entry ->> 'is_bought_part')::boolean, false), v_version.configuration_name
  from jsonb_array_elements(p_lines) entry;
  item_version_id := v_target;
  return next;
end;
$$;

-- Worker: close the import.
create function public.cad_import_finish(
  p_import_id uuid,
  p_attempt integer,
  p_status text,
  p_root_item_version_id uuid,
  p_configuration_name text,
  p_report jsonb,
  p_error text
)
returns void
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_import public.cad_imports%rowtype;
begin
  if p_status is null or p_status not in ('succeeded', 'partial', 'failed') then
    raise exception 'cad_import_status' using errcode = 'P0001';
  end if;
  select import.* into v_import from public.cad_imports import where import.id = p_import_id for update;
  if v_import.id is null then
    raise exception 'cad_import_not_open' using errcode = 'P0001';
  end if;
  if v_import.attempt is distinct from p_attempt then
    raise exception 'cad_import_stale_attempt' using errcode = 'P0001';
  end if;
  if v_import.status not in ('queued', 'running') then
    raise exception 'cad_import_not_open' using errcode = 'P0001';
  end if;
  if p_root_item_version_id is not null and not exists (
    select 1 from public.item_versions version
    where version.id = p_root_item_version_id and version.organization_id = v_import.organization_id
  ) then
    raise exception 'pdm_version_organization_mismatch' using errcode = 'P0001';
  end if;
  update public.cad_imports
  set status = p_status,
    root_item_version_id = p_root_item_version_id,
    configuration_name = p_configuration_name,
    -- A report too large to keep is replaced by a marker instead of failing
    -- the check constraint and leaving the import running.
    report = case
      when p_report is null or jsonb_typeof(p_report) <> 'object' then '{}'::jsonb
      when pg_column_size(p_report) > 1048576 then jsonb_build_object('truncated', true, 'bytes', pg_column_size(p_report))
      else p_report
    end,
    error = left(p_error, 2000),
    parts_done = case when p_status = 'succeeded' then parts_total else parts_done end,
    completed_at = timezone('utc', now())
  where id = p_import_id;
end;
$$;

revoke all on function public.cad_import_request(uuid, text) from public, anon;
revoke all on function public.cad_import_progress(uuid, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.cad_import_add_member_file(uuid, integer, text, text, text, bigint) from public, anon, authenticated;
revoke all on function public.cad_import_resolve_item(uuid, integer, text, text, text, text, uuid, text, boolean, text, text, jsonb, text)
  from public, anon, authenticated;
revoke all on function public.cad_import_write_bom(uuid, integer, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.cad_import_bom_signature(uuid) from public, anon, authenticated;
revoke all on function public.cad_import_finish(uuid, integer, text, uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.cad_import_request(uuid, text) to authenticated, service_role;
grant execute on function public.cad_import_progress(uuid, integer, integer, integer) to service_role;
grant execute on function public.cad_import_add_member_file(uuid, integer, text, text, text, bigint) to service_role;
grant execute on function public.cad_import_resolve_item(uuid, integer, text, text, text, text, uuid, text, boolean, text, text, jsonb, text)
  to service_role;
grant execute on function public.cad_import_write_bom(uuid, integer, uuid, jsonb) to service_role;
grant execute on function public.cad_import_bom_signature(uuid) to service_role;
grant execute on function public.cad_import_finish(uuid, integer, text, uuid, text, jsonb, text) to service_role;
