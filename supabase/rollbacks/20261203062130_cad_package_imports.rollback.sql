-- Rollback for 20261203062130_cad_package_imports.sql.
-- Drops the import functions, the import and possible-duplicate tables
-- (pdm_item_duplicates: the recorded pairs are lost; export them first if
-- they are needed) and the added columns, and restores
-- pdm_record_upload without the shared identity locks. Item, version and
-- BOM rows that an import created stay; only their purchase, configuration and
-- geometry-signature columns go. Job files an import derived from a package
-- (derived_from_job_file_id) stay, with their storage objects. The
-- queue_task_type value cad_package_import stays (Postgres cannot drop an
-- enum value); queued cad_package_import tasks, if any, are cancelled so no
-- worker picks them up.
set local lock_timeout = '5s';

update public.work_queue
set status = 'cancelled', last_error = 'cad_imports rolled back'
where task_type::text = 'cad_package_import' and status in ('queued', 'running');

drop function if exists public.cad_import_finish(uuid, integer, text, uuid, text, jsonb, text);
drop function if exists public.cad_import_write_bom(uuid, integer, uuid, jsonb);
drop function if exists public.cad_import_bom_signature(uuid);
drop function if exists public.cad_import_resolve_item(uuid, integer, text, text, text, text, uuid, text, boolean, text, text, jsonb, text);
drop function if exists public.cad_import_add_member_file(uuid, integer, text, text, text, bigint);
drop function if exists public.cad_import_progress(uuid, integer, integer, integer);
drop function if exists public.cad_import_request(uuid, text);

-- Restore pdm_record_upload as 20261128192000 defined it (before the shared identity locks).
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

  for v_candidate in
    select item.id, item.part_number, item.identity_key, item.filename
    from public.items item
    where item.organization_id = p_organization_id
      and (
        (p_project_id is not null and item.project_id = p_project_id)
        or (p_project_id is null and item.project_id is null and item.job_id = p_job_id)
      )
      and (
        (
          v_part_key is not null
          and (item.identity_key = v_part_key or lower(btrim(item.part_number)) = v_part_key)
        )
        or (
          v_file_key is not null
          and item.part_number is null
          and (
            item.identity_key = v_file_key
            or public.normalize_file_basename(item.filename) = v_file_key
          )
        )
      )
    order by item.id
    for update
  loop
    if v_part_key is not null and (
      v_candidate.identity_key = v_part_key
      or lower(btrim(v_candidate.part_number)) = v_part_key
    ) then
      if v_part_item_id is not null and v_part_item_id is distinct from v_candidate.id then
        raise exception 'pdm_identity_conflict' using errcode = 'P0001';
      end if;
      v_part_item_id := v_candidate.id;
    end if;
    if v_file_key is not null
      and v_candidate.part_number is null
      and (
        v_candidate.identity_key = v_file_key
        or public.normalize_file_basename(v_candidate.filename) = v_file_key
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
drop function if exists public.pdm_lock_identity(uuid, text, text);
drop table if exists public.pdm_item_duplicates;
drop table if exists public.cad_imports;
drop index if exists public.item_versions_geometry_signature_idx;
alter table public.item_versions
  drop constraint if exists item_versions_geometry_signature_check,
  drop constraint if exists item_versions_cad_configurations_check,
  drop column if exists geometry_signature,
  drop column if exists cad_configurations,
  drop column if exists bom_recorded_at;
drop index if exists public.items_part_key_idx;
drop index if exists public.items_recorded_part_number_idx;
alter table public.items
  drop constraint if exists items_recorded_part_number_check,
  drop column if exists recorded_part_number,
  drop constraint if exists items_purchase_source_check,
  drop column if exists purchase_source,
  drop column if exists is_purchased;
