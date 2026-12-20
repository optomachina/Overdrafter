-- Disposable database smoke check only. All changes roll back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(16);
create function pg_temp.routine_hash(sig text) returns text
language sql stable set search_path = pg_catalog as $$
 select encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') from pg_proc where oid=to_regprocedure(sig)
$$;
select is(pg_temp.routine_hash('private.api_list_client_part_metadata(uuid[])'), '221e540cadc088879829be7813ac381c986c602450e5a5c385149d7b06761cde', 'shared baseline has OVD-1011');
\ir fixtures/ovd1011_client_part_metadata_defaults_rollback.inc
select is(pg_temp.routine_hash('private.api_list_client_part_metadata(uuid[])'), '5f0dc6f06ce5454f24fb5910e61da46eee8978b0844df7f2b5f9c0cdd5869913', 'canonical rollback restores OVD-670');
savepoint canonical_metadata;
\ir fixtures/qa_metadata_rehearsal.inc
select is(pg_temp.routine_hash('private.api_list_client_part_metadata(uuid[])'), 'dd4c469985b7ed3daabe9ac08f5f5d2ffd62d5c52c05e1f2bf948d60060090ec', 'moved OVD-978 definition installed');
select ok(not has_function_privilege('authenticated', 'private.api_list_client_part_metadata(uuid[])', 'execute') and not has_function_privilege('anon', 'private.api_list_client_part_metadata(uuid[])', 'execute') and not has_function_privilege('service_role', 'private.api_list_client_part_metadata(uuid[])', 'execute'), 'private metadata cannot bypass wrapper');
select throws_ok($probe$do $ovd1011_guard$
declare
  v_md5 text;
begin
  select pg_catalog.md5(p.prosrc) into v_md5
  from pg_catalog.pg_proc p
  where p.oid = pg_catalog.to_regprocedure('private.api_list_client_part_metadata(uuid[])');
  if v_md5 is null or v_md5 not in ('25cc7e1bc8c06cef379818210360f5ba', 'e56ec2ef049717b421ef2ebdd291c19d') then
    raise exception 'OVD-1011 refused: private.api_list_client_part_metadata(uuid[]) has an unexpected body'
      using errcode = '55000';
  end if;
end;
$ovd1011_guard$;$probe$, '55000', 'OVD-1011 refused: private.api_list_client_part_metadata(uuid[]) has an unexpected body', 'forward refuses different metadata');
select throws_ok($probe$do $ovd1011_guard$
declare
  v_md5 text;
begin
  select pg_catalog.md5(p.prosrc) into v_md5
  from pg_catalog.pg_proc p
  where p.oid = pg_catalog.to_regprocedure('private.api_list_client_part_metadata(uuid[])');
  if v_md5 is null or v_md5 not in ('e56ec2ef049717b421ef2ebdd291c19d', '25cc7e1bc8c06cef379818210360f5ba') then
    raise exception 'OVD-1011 rollback refused: private.api_list_client_part_metadata(uuid[]) has an unexpected body'
      using errcode = '55000';
  end if;
end;
$ovd1011_guard$;$probe$, '55000', 'OVD-1011 rollback refused: private.api_list_client_part_metadata(uuid[]) has an unexpected body', 'inverse refuses different metadata');
select is(pg_temp.routine_hash('private.api_list_client_part_metadata(uuid[])'), 'dd4c469985b7ed3daabe9ac08f5f5d2ffd62d5c52c05e1f2bf948d60060090ec', 'refusals leave the staged shape intact');
rollback to canonical_metadata;
select is(pg_temp.routine_hash('private.api_list_client_part_metadata(uuid[])'), '5f0dc6f06ce5454f24fb5910e61da46eee8978b0844df7f2b5f9c0cdd5869913', 'savepoint restored metadata');
-- OVD-1011: restore only the resettable property-state projection.
-- OVD-746 moved the OVD-670 body into private; keep its public verified-auth wrapper.
-- Apply as one transaction after 20261101130100 and 20261101130200.
-- Production apply follows merge and requires the authorized migration window.
-- Rollback: docs/migration-drafts/ovd-1011.rollback.sql.

set local lock_timeout = '5s';

do $ovd1011_guard$
declare
  v_md5 text;
begin
  select pg_catalog.md5(p.prosrc) into v_md5
  from pg_catalog.pg_proc p
  where p.oid = pg_catalog.to_regprocedure('private.api_list_client_part_metadata(uuid[])');
  if v_md5 is null or v_md5 not in ('25cc7e1bc8c06cef379818210360f5ba', 'e56ec2ef049717b421ef2ebdd291c19d') then
    raise exception 'OVD-1011 refused: private.api_list_client_part_metadata(uuid[]) has an unexpected body'
      using errcode = '55000';
  end if;
end;
$ovd1011_guard$;

create or replace function private.api_list_client_part_metadata(
  p_job_ids uuid[]
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with requested_jobs as (
    select distinct job.id, job.organization_id, job.status
    from public.jobs job
    where job.id = any(coalesce(p_job_ids, '{}'::uuid[]))
      and public.user_can_access_job(job.id)
  ),
  latest_extract_tasks as (
    select distinct on (queue.part_id)
      queue.part_id,
      queue.status,
      queue.last_error,
      queue.payload,
      queue.created_at,
      queue.updated_at
    from public.work_queue queue
    join requested_jobs job on job.id = queue.job_id
    where queue.task_type = 'extract_part'
      and queue.part_id is not null
    order by queue.part_id, queue.created_at desc, queue.id desc
  ),
  part_projection as (
    select
      part.id as part_id,
      part.job_id,
      part.organization_id,
      part.quantity as part_quantity,
      (part.cad_file_id is not null) as has_cad_file,
      (part.drawing_file_id is not null) as has_drawing_file,
      requirement.id as requirement_id,
      requirement.description as requirement_description,
      requirement.part_number as requirement_part_number,
      requirement.revision as requirement_revision,
      requirement.material as requirement_material,
      requirement.finish as requirement_finish,
      requirement.tightest_tolerance_inch as requirement_tightest_tolerance_inch,
      requirement.quantity as requirement_quantity,
      requirement.quote_quantities as requirement_quote_quantities,
      requirement.requested_by_date as requirement_requested_by_date,
      nullif(trim(coalesce(requirement.spec_snapshot ->> 'process', '')), '') as requirement_process,
      nullif(trim(coalesce(requirement.spec_snapshot ->> 'notes', '')), '') as requirement_notes,
      nullif(trim(coalesce(requirement.spec_snapshot ->> 'quoteDescription', '')), '') as requirement_quote_description,
      nullif(trim(coalesce(requirement.spec_snapshot ->> 'quoteFinish', '')), '') as requirement_quote_finish,
      nullif(trim(coalesce(requirement.spec_snapshot ->> 'threads', '')), '') as requirement_threads,
      coalesce(requirement.spec_snapshot #> '{projectPartProperties,defaults}', '{}'::jsonb) as project_property_defaults,
      coalesce(requirement.spec_snapshot #> '{projectPartProperties,overrides}', '{}'::jsonb) as project_property_overrides,
      nullif(trim(coalesce(requirement.spec_snapshot #>> '{projectPartProperties,createdAt}', '')), '') as project_property_created_at,
      nullif(trim(coalesce(requirement.spec_snapshot #>> '{projectPartProperties,updatedAt}', '')), '') as project_property_updated_at,
      extraction.id as extraction_id,
      extraction.updated_at as extraction_updated_at,
      coalesce(
        (extraction.extraction -> 'missingFields')::jsonb,
        '[]'::jsonb
      ) as missing_fields,
      coalesce(
        (extraction.extraction -> 'reviewFields')::jsonb,
        '[]'::jsonb
      ) as review_fields,
      coalesce((extraction.extraction ->> 'warnings')::jsonb, '[]'::jsonb) as warnings,
      jsonb_array_length(coalesce((extraction.extraction ->> 'warnings')::jsonb, '[]'::jsonb)) as warning_count,
      (extraction.extraction ->> 'pageCount')::integer as extraction_page_count,
      task.status as latest_task_status,
      task.last_error as latest_task_error,
      task.payload as latest_task_payload,
      task.updated_at as latest_task_updated_at
    from requested_jobs job
    inner join public.parts part on part.job_id = job.id
    left join public.approved_part_requirements requirement on requirement.part_id = part.id
    left join public.drawing_extractions extraction on extraction.part_id = part.id
    left join latest_extract_tasks task on task.part_id = part.id
  ),
  projection_with_missing as (
    select
      projection.*,
      case
        when jsonb_array_length(projection.missing_fields) > 0 then
          jsonb_build_array(
            jsonb_build_object(
              'field', 'material',
              'extracted', coalesce(projection.requirement_material, 'Unknown material'),
              'missing', 'material' = any(
                array(select jsonb_array_elements_text(projection.missing_fields))
              )
            ),
            jsonb_build_object(
              'field', 'finish',
              'extracted', projection.requirement_finish,
              'missing', 'finish' = any(
                array(select jsonb_array_elements_text(projection.missing_fields))
              )
            ),
            jsonb_build_object(
              'field', 'tightestToleranceInch',
              'extracted', projection.requirement_tightest_tolerance_inch,
              'missing', 'tightestToleranceInch' = any(
                array(select jsonb_array_elements_text(projection.missing_fields))
              )
            )
          )
        else '[]'::jsonb
      end as missing_field_details,
      case
        when nullif(trim(coalesce(projection.requirement_material, '')), '') is null
          or trim(coalesce(projection.requirement_material, '')) = 'Unknown material' then 'Unknown material'
        else projection.requirement_material
      end as resolved_material,
      coalesce(
        nullif(trim(coalesce(projection.requirement_description, '')), ''),
        nullif(trim(coalesce(projection.requirement_part_number, '')), ''),
        'Untitled part'
      ) as resolved_description,
      nullif(trim(coalesce(projection.requirement_part_number, '')), '') as resolved_part_number,
      nullif(trim(coalesce(projection.requirement_revision, '')), '') as resolved_revision,
      nullif(trim(coalesce(projection.requirement_finish, '')), '') as resolved_finish,
      nullif(trim(coalesce(projection.requirement_process, '')), '') as resolved_process,
      nullif(trim(coalesce(projection.requirement_notes, '')), '') as resolved_notes,
      projection.requirement_tightest_tolerance_inch as resolved_tightest_tolerance_inch,
      greatest(coalesce(projection.requirement_quantity, projection.part_quantity, 1), 1) as resolved_quantity,
      coalesce(
        projection.requirement_quote_quantities,
        case
          when projection.part_quantity is not null and projection.part_quantity > 0
            then array[projection.part_quantity]::integer[]
          else array[1]::integer[]
        end
      ) as resolved_quote_quantities
    from part_projection projection
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'partId', projection.part_id,
        'jobId', projection.job_id,
        'organizationId', projection.organization_id,
        'hasCadFile', projection.has_cad_file,
        'hasDrawingFile', projection.has_drawing_file,
        'description', projection.resolved_description,
        'partNumber', projection.resolved_part_number,
        'revision', projection.resolved_revision,
        'quoteDescription', projection.requirement_quote_description,
        'material', nullif(trim(coalesce(projection.resolved_material, '')), ''),
        'finish', projection.resolved_finish,
        'quoteFinish', projection.requirement_quote_finish,
        'threads', projection.requirement_threads,
        'tightestToleranceInch', projection.resolved_tightest_tolerance_inch,
        'process', projection.resolved_process,
        'notes', projection.resolved_notes,
        'quantity', projection.resolved_quantity,
        'quoteQuantities', projection.resolved_quote_quantities,
        'requestedByDate', projection.requirement_requested_by_date,
        'projectPartProperties',
          case
            when projection.project_property_created_at is null
              and projection.project_property_updated_at is null
              and projection.project_property_defaults = '{}'::jsonb
              and projection.project_property_overrides = '{}'::jsonb
              then null
            else jsonb_build_object(
              'defaults', projection.project_property_defaults,
              'overrides', projection.project_property_overrides,
              'createdAt', projection.project_property_created_at,
              'updatedAt', projection.project_property_updated_at
            )
          end,
        'clientExtraction', jsonb_build_object(
          'warningCount', coalesce(projection.warning_count, 0),
        'warnings', coalesce(projection.warnings, '[]'::jsonb),
        'missingFields', coalesce(
          (
            select jsonb_agg(m.value)
            from jsonb_array_elements_text(projection.missing_fields) m(value)
            where nullif(trim(m.value), '') is not null
          ),
          '[]'::jsonb
        ),
        'reviewFields', coalesce(
          (
            select jsonb_agg(r.value)
            from jsonb_array_elements_text(projection.review_fields) r(value)
            where nullif(trim(r.value), '') is not null
          ),
          '[]'::jsonb
        ),
        'lastFailureCode', nullif(trim(coalesce(projection.latest_task_payload ->> 'failureCode', '')), ''),
        'lastFailureMessage', nullif(trim(coalesce(projection.latest_task_error, projection.latest_task_payload ->> 'failureMessage', '')), ''),
        'extractedAt', projection.extraction_updated_at,
        'failedAt',
          case
            when projection.latest_task_status = 'failed' then projection.latest_task_updated_at
            else null
          end,
          'updatedAt', greatest(
            coalesce(projection.extraction_updated_at, '-infinity'::timestamptz),
            coalesce(projection.latest_task_updated_at, '-infinity'::timestamptz)
          ),
        'lifecycle',
          case
            when not projection.has_drawing_file then 'succeeded'
            when projection.latest_task_status = 'queued' then 'queued'
            when projection.latest_task_status = 'running' then 'extracting'
            when projection.latest_task_status = 'failed'
              and (
                projection.extraction_updated_at is null
                or projection.latest_task_updated_at >= projection.extraction_updated_at
              ) then 'failed'
            when projection.extraction_id is null and projection.has_drawing_file then 'extracting'
            when jsonb_array_length(projection.missing_fields) > 0
              or jsonb_array_length(projection.review_fields) > 0
              or projection.warning_count > 0 then 'partial'
            else 'succeeded'
          end,
          'pageCount', coalesce(projection.extraction_page_count, 0),
          'hasCadFile', projection.has_cad_file,
          'hasDrawingFile', projection.has_drawing_file
        )
      )
      order by projection.job_id, projection.part_id
    ),
    '[]'::jsonb
  )
  from projection_with_missing projection;
$$;

revoke all on function private.api_list_client_part_metadata(uuid[]) from public, anon, authenticated, service_role;

select is(pg_temp.routine_hash('private.api_list_client_part_metadata(uuid[])'), '221e540cadc088879829be7813ac381c986c602450e5a5c385149d7b06761cde', 'canonical reapply restores OVD-1011');
select is(pg_temp.routine_hash('public.api_admin_list_provider_kill_switches()'), '3efdd47f83d4aaa1197f435551333d677b8b59ce71549f0ee624a018fb649afa', 'shared baseline has OVD-829');
\ir fixtures/ovd829_rollback.inc
select is(pg_temp.routine_hash('public.api_admin_list_provider_kill_switches()'), '7d47562c683b3c167617c18b448148217d64a3b056657dce671f760dd898d5ef', 'canonical rollback restores OVD-722');
savepoint canonical_settings;
create or replace function public.api_admin_list_provider_kill_switches()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not coalesce(public.is_platform_admin(), false) then
    raise exception 'platform_admin_required' using errcode = '42501';
  end if;
  return pg_catalog.jsonb_build_object(
    'schema', 'provider-kill-switch-admin.v1',
    'global', (
      select pg_catalog.jsonb_build_object(
        'engaged', g.engaged, 'reason', g.reason,
        'changedBy', g.engaged_by, 'changedAt', g.engaged_at, 'version', g.version)
      from private.provider_global_kill_switch g where g.singleton
    ),
    'providers', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'provider', s.provider, 'engaged', s.engaged, 'reason', s.reason,
        'changedBy', s.engaged_by, 'changedAt', s.engaged_at, 'version', s.version) order by s.provider::text)
      from private.provider_kill_switches s
    ), '[]'::jsonb)
  );
end;
$$;
select is(pg_temp.routine_hash('public.api_admin_list_provider_kill_switches()'), 'b64046dd36bc19a324da6909310730d5f5ef2a3c05ba871b293915e9e3e29b0a', 'one-line difference precisely reproduced');
select throws_ok($probe$do $ovd829_guard$
declare
  v_md5 text;
  v_type text;
  v_check record;
begin
  if pg_catalog.to_regclass('private.provider_kill_switches') is null
    or pg_catalog.to_regclass('private.provider_kill_switch_audit') is null
    or pg_catalog.to_regclass('private.provider_global_kill_switch') is null then
    raise exception 'OVD-829 refused: the OVD-722 kill switch tables are missing'
      using errcode = '55000';
  end if;

  select pg_catalog.format_type(a.atttypid, a.atttypmod) into v_type
  from pg_catalog.pg_attribute a
  where a.attrelid = 'private.provider_kill_switch_audit'::regclass
    and a.attname = 'actor' and not a.attisdropped;
  if v_type is distinct from 'text' then
    raise exception 'OVD-829 refused: provider_kill_switch_audit.actor is %, expected text (OVD-771)', v_type
      using errcode = '55000';
  end if;

  select pg_catalog.format_type(a.atttypid, a.atttypmod) into v_type
  from pg_catalog.pg_attribute a
  where a.attrelid = 'private.provider_kill_switches'::regclass
    and a.attname = 'daily_quote_cap' and not a.attisdropped;
  if v_type is not null and v_type <> 'integer' then
    raise exception 'OVD-829 refused: provider_kill_switches.daily_quote_cap already exists as %', v_type
      using errcode = '55000';
  end if;

  for v_check in
    select * from (values
      ('public.api_admin_set_provider_kill_switch(public.vendor_name, boolean, text, bigint)',
        array['09f76c673f7e13f2e49fe6faed0c44d3', '3fb90f240be8141453f95d74abe7e6ed'], false),
      ('public.api_admin_list_provider_kill_switches()',
        array['568ff534f3ad60f4d4754b6e7f754a74', '47235811f7e1e294aa04724cfe572694'], false),
      ('public.api_worker_reserve_provider_dispatch(public.vendor_name)',
        array['9b0dc98bbe7d3cc3e1efd0a820c3f42f'], true),
      ('public.api_worker_provider_settings_state(public.vendor_name)',
        array['60f3757a9865774c036c3fb145ad5559'], true),
      ('private.write_provider_settings(uuid, public.vendor_name, boolean, boolean, integer, text, bigint)',
        array['82f4deaf313bd7210db541b1f945cf99'], true),
      ('public.api_admin_set_provider_settings(public.vendor_name, boolean, integer, text, bigint)',
        array['39cd3b51531de910bb488b2ca75c1859'], true),
      ('public.api_service_set_provider_daily_quote_cap(public.vendor_name, integer, text, text, bigint)',
        array['5ca9b2fd26b389c1c09afffc4901239d'], true)
    ) as t(signature, accepted, may_be_absent)
  loop
    v_md5 := null;
    select pg_catalog.md5(p.prosrc) into v_md5
    from pg_catalog.pg_proc p
    where p.oid = pg_catalog.to_regprocedure(v_check.signature);
    if v_md5 is null and v_check.may_be_absent then
      continue;
    end if;
    if v_md5 is null or not (v_md5 = any (v_check.accepted)) then
      raise exception 'OVD-829 refused: % has an unexpected body', v_check.signature
        using errcode = '55000';
    end if;
  end loop;
end;
$ovd829_guard$;$probe$, '55000', 'OVD-829 refused: public.api_admin_list_provider_kill_switches() has an unexpected body', 'forward refuses different list');
select throws_ok($probe$do $ovd829_rollback_guard$
declare
  v_md5 text;
  v_check record;
begin
  for v_check in
    select * from (values
      ('public.api_admin_set_provider_kill_switch(public.vendor_name, boolean, text, bigint)',
        array['3fb90f240be8141453f95d74abe7e6ed', '09f76c673f7e13f2e49fe6faed0c44d3']),
      ('public.api_admin_list_provider_kill_switches()',
        array['47235811f7e1e294aa04724cfe572694', '568ff534f3ad60f4d4754b6e7f754a74'])
    ) as t(signature, accepted)
  loop
    v_md5 := null;
    select pg_catalog.md5(p.prosrc) into v_md5
    from pg_catalog.pg_proc p
    where p.oid = pg_catalog.to_regprocedure(v_check.signature);
    if v_md5 is null or not (v_md5 = any (v_check.accepted)) then
      raise exception 'OVD-829 rollback refused: % has an unexpected body', v_check.signature
        using errcode = '55000';
    end if;
  end loop;
end;
$ovd829_rollback_guard$;$probe$, '55000', 'OVD-829 rollback refused: public.api_admin_list_provider_kill_switches() has an unexpected body', 'inverse refuses different list');
select is(pg_temp.routine_hash('public.api_admin_list_provider_kill_switches()'), 'b64046dd36bc19a324da6909310730d5f5ef2a3c05ba871b293915e9e3e29b0a', 'refusals leave the list intact');
rollback to canonical_settings;
\ir fixtures/ovd829_provider_daily_quote_cap.inc
select is(pg_temp.routine_hash('public.api_admin_list_provider_kill_switches()'), '3efdd47f83d4aaa1197f435551333d677b8b59ce71549f0ee624a018fb649afa', 'reapply restores the OVD-829 body');
select * from finish();
rollback;
