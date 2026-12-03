-- CAD package import records (OVD-1205, slice S3): SOLIDWORKS Pack and Go zips
-- and single assembly STEP files become PDM items, versions and assembly BOM
-- lines. Schema only; no caller writes these rows yet (the worker task is S4,
-- the upload path S5).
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
-- Locks: resolving an item takes one advisory lock per identity key (part
-- number and file name, in sorted order) for the organization, then the item
-- row FOR NO KEY UPDATE, then the pdm-item-version advisory lock. That is the
-- order of pdm_record_upload (item rows, then the version lock in the
-- pdm_assign_version_number trigger), and NO KEY UPDATE does not conflict
-- with the KEY SHARE that inserting a version takes on its item.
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
    -- Already requested: a failed or partial import, or one left running by a
    -- worker that stopped reporting progress for an hour, is queued again as a
    -- new attempt; a queued, running or succeeded one is returned as is.
    update public.cad_imports import
    set status = 'queued', attempt = import.attempt + 1, error = null, completed_at = null,
      parts_total = 0, parts_done = 0, report = '{}'::jsonb, root_item_version_id = null, configuration_name = null
    where import.source_job_file_id = v_file.id
      and import.source_kind = p_source_kind
      and (
        import.status in ('failed', 'partial')
        or (import.status = 'running' and import.updated_at < timezone('utc', now()) - interval '1 hour')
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

-- Worker: find or create the item for one file of the import and return the
-- version the BOM should point at.
--   outcome created       new item and first version
--   outcome new_version   existing item, bytes differ from its latest version
--   outcome reused        existing item, same bytes (or a list-only row) -> latest version
-- Part-number matches are searched organization-wide (same project first).
-- An item in another project is reused only when its latest version has the
-- same bytes or the row is list-only; otherwise the item in this project is
-- used or created, and the other item is returned in elsewhere_item_id for the
-- report (only when that item was not used). Several organization-wide
-- matches and none in the project count as no match (elsewhere_item_id is
-- null), so nothing is merged by guesswork. Ambiguous identities in the
-- project raise pdm_identity_conflict.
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

  -- Serialize resolution per organization and identity so two imports cannot
  -- create the same item twice: one lock per key the lookup can match on (the
  -- part number and the file name), always taken in sorted order.
  for v_lock_key in
    select key from unnest(array['pn:' || v_part_key, 'file:' || v_file_key]) key where key is not null order by key
  loop
    perform pg_advisory_xact_lock(hashtextextended(
      'cad-import-identity:' || v_import.organization_id::text || ':' || v_lock_key, 0));
  end loop;

  -- 1. Part number in this import's scope (project, or job when unscoped).
  if v_part_key is not null then
    select item.* into v_item
    from public.items item
    where item.organization_id = v_import.organization_id
      and (
        (v_import.project_id is not null and item.project_id = v_import.project_id)
        or (v_import.project_id is null and item.project_id is null and item.job_id = v_import.job_id)
      )
      and lower(btrim(item.part_number)) = v_part_key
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
        and item.identity_key = v_part_key
    ) then
      raise exception 'pdm_identity_conflict' using errcode = 'P0001';
    end if;
  end if;

  -- 2. Part number elsewhere in the organization: reuse only for identical bytes or a list-only row.
  if v_item.id is null and v_part_key is not null then
    select count(*), min(item.id::text)::uuid into v_elsewhere_count, v_elsewhere
    from public.items item
    where item.organization_id = v_import.organization_id
      and lower(btrim(item.part_number)) = v_part_key;
    if v_elsewhere_count <> 1 then
      v_elsewhere := null;
    else
      -- Same lock as pdm_assign_version_number, so no version can be added
      -- between this comparison and the decision (item row first, as in
      -- pdm_record_upload).
      perform 1 from public.items item where item.id = v_elsewhere for no key update;
      perform pg_advisory_xact_lock(hashtextextended('pdm-item-version:' || v_elsewhere::text, 0));
      select version.* into v_latest
      from public.item_versions version
      where version.item_id = v_elsewhere
      order by version.version_number desc
      limit 1;
      if v_list_only or (v_latest.id is not null and v_latest.content_sha256 = p_content_sha256) then
        select item.* into v_item from public.items item where item.id = v_elsewhere for no key update;
      end if;
      v_latest := null;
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
        and (item.part_number is null or v_part_key is null)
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
      and (item.part_number is null or v_part_key is null)
      and (
        (item.part_number is null and item.identity_key = v_file_key)
        or public.normalize_file_basename(item.filename) = v_file_key
      )
    for no key update;
  end if;

  if v_item.id is not null and v_item.kind is distinct from p_kind then
    raise exception 'cad_import_kind_conflict' using errcode = 'P0001';
  end if;

  if v_item.id is null then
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
    if v_latest.id is not null and (v_list_only or v_latest.content_sha256 = p_content_sha256) then
      item_id := v_item.id;
      item_version_id := v_latest.id;
      outcome := 'reused';
      elsewhere_item_id := case when v_elsewhere is distinct from v_item.id then v_elsewhere end;
      return next;
      return;
    end if;
    outcome := case when v_latest.id is null then 'created' else 'new_version' end;
  end if;

  insert into public.item_versions (item_id, organization_id, comment, configuration_name, job_file_id, content_sha256,
    cad_configurations, geometry_signature, created_by)
  values (
    v_item.id, v_import.organization_id, 'Imported from ' || v_import.source_kind,
    p_configuration_name, p_job_file_id, p_content_sha256,
    coalesce(p_cad_configurations, '[]'::jsonb), p_geometry_signature, v_import.created_by
  )
  returning id into v_version_id;

  item_id := v_item.id;
  item_version_id := v_version_id;
  elsewhere_item_id := case when v_elsewhere is distinct from v_item.id then v_elsewhere end;
  return next;
end;
$$;

-- Worker: write the BOM lines of one assembly version (the active
-- configuration). Lines are an object array:
--   {child_item_version_id, quantity, instance_path, transform?, is_bought_part?}
-- Re-running with the same lines is a no-op. A version that already has lines
-- is left alone when they match, and refused when they differ.
create function public.cad_import_write_bom(p_import_id uuid, p_attempt integer, p_assembly_item_version_id uuid, p_lines jsonb)
returns integer
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_import public.cad_imports%rowtype;
  v_version public.item_versions%rowtype;
  v_existing jsonb;
  v_incoming jsonb;
  v_count integer;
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

  select coalesce(jsonb_agg(jsonb_build_object(
      'child', line.child_item_version_id, 'quantity', line.quantity, 'path', line.instance_path,
      'bought', line.is_bought_part, 'configuration', line.configuration_name,
      'transform', coalesce(line.transform, 'null'::jsonb))
    order by line.instance_path), '[]'::jsonb)
  into v_existing
  from public.assembly_bom_lines line
  where line.assembly_item_version_id = v_version.id;

  select coalesce(jsonb_agg(jsonb_build_object(
      'child', (entry ->> 'child_item_version_id')::uuid, 'quantity', (entry ->> 'quantity')::integer,
      'path', entry ->> 'instance_path', 'bought', coalesce((entry ->> 'is_bought_part')::boolean, false),
      'configuration', v_version.configuration_name,
      'transform', coalesce(entry -> 'transform', 'null'::jsonb))
    order by entry ->> 'instance_path'), '[]'::jsonb)
  into v_incoming
  from jsonb_array_elements(p_lines) entry;

  if jsonb_array_length(v_existing) > 0 then
    if v_existing = v_incoming then
      return 0;
    end if;
    raise exception 'cad_import_bom_differs' using errcode = 'P0001';
  end if;

  insert into public.assembly_bom_lines (assembly_item_version_id, child_item_version_id, organization_id, quantity,
    instance_path, transform, is_bought_part, configuration_name)
  select v_version.id, (entry ->> 'child_item_version_id')::uuid, v_import.organization_id,
    (entry ->> 'quantity')::integer, entry ->> 'instance_path', nullif(entry -> 'transform', 'null'::jsonb),
    coalesce((entry ->> 'is_bought_part')::boolean, false), v_version.configuration_name
  from jsonb_array_elements(p_lines) entry;
  get diagnostics v_count = row_count;
  return v_count;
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
revoke all on function public.cad_import_resolve_item(uuid, integer, text, text, text, text, uuid, text, boolean, text, text, jsonb, text)
  from public, anon, authenticated;
revoke all on function public.cad_import_write_bom(uuid, integer, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.cad_import_finish(uuid, integer, text, uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.cad_import_request(uuid, text) to authenticated, service_role;
grant execute on function public.cad_import_progress(uuid, integer, integer, integer) to service_role;
grant execute on function public.cad_import_resolve_item(uuid, integer, text, text, text, text, uuid, text, boolean, text, text, jsonb, text)
  to service_role;
grant execute on function public.cad_import_write_bom(uuid, integer, uuid, jsonb) to service_role;
grant execute on function public.cad_import_finish(uuid, integer, text, uuid, text, jsonb, text) to service_role;
