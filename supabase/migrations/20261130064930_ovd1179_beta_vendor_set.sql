-- OVD-1179: controlled beta vendor set; no provider admission/envelope/config enablement.
-- Deploy: compatible worker first, then this migration in an approved window,
-- then client. Never apply to hosted projects from the development workspace.
-- Rollback: docs/migration-drafts/ovd-1179.rollback.sql (client first; retain evidence).
-- Precondition: each replaced function must have its reviewed prior body or
-- this file's body; new functions may be absent. Run as one transaction.
-- md5(prosrc) private.resolve_xometry_beta_dispatch_scope_with_access(uuid,text,uuid): 4fd2484f5bfe9b524f5916b7e99ec88e -> 3b3f701f7a89e3e0b10f59ecc2ada8a0
-- md5(prosrc) public.api_request_xometry_beta_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean): be3fd395b4e84ddb118d643386a7bfde -> 91c7ccd19b15299888f55b8502687559
-- md5(prosrc) public.api_authorize_xometry_beta_worker_dispatch(uuid,uuid,jsonb,text,timestamptz): 5d7e026241a0346a6624063e86a088f7 -> a638fa68d1a33c1f83a8da456b11a43b
-- md5(prosrc) private.record_quote_access_admission(uuid,uuid,text,uuid): 65ce7d82f1f83abcd44a1074c3a46a68 -> 2fcd87552006d1da005f05905b358365
-- md5(prosrc) private.finalize_free_quote_job(uuid): b76415a18a9bb15659ec388cc4da2880 -> 9a6fb35a76f9027ac34dd5c85e1409f8
-- md5(prosrc) public.api_reconcile_terminal_free_quote_tasks(uuid,integer): edcca1ef0dd3cf45a7ff9c202696f185 -> 19481e928ba837fff5ffa34525342760
-- md5(prosrc) public.api_set_project_vendor_preferences(uuid,public.vendor_name[],public.vendor_name[]): ba3f8791dea9925ca2eaf42fb4f786ba -> d1318bdce30d7dec296a261c9046431d
-- md5(prosrc) public.api_set_job_vendor_preferences(uuid,public.vendor_name[],public.vendor_name[]): 52c740c13702bf17d3f3a269fa555bc7 -> 800db2eb80686309cfcc3019013e7060

set local lock_timeout = '5s';

do $ovd1179_guard$
declare v_check record; v_md5 text;
begin
  for v_check in select * from (values
      ('private.resolve_xometry_beta_dispatch_scope_with_access(uuid,text,uuid)', array['3b3f701f7a89e3e0b10f59ecc2ada8a0', '4fd2484f5bfe9b524f5916b7e99ec88e'], false),
      ('private.beta_extra_provider_denial(uuid,public.vendor_name)', array['f4138123fbf908d1dfd0f64605baccd6'], true),
      ('private.request_beta_vendor_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean,public.vendor_name[])', array['27b650154d16edef6027d3fac81ce381'], true),
      ('public.api_request_xometry_beta_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean)', array['91c7ccd19b15299888f55b8502687559', 'be3fd395b4e84ddb118d643386a7bfde'], false),
      ('public.api_request_xometry_beta_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean,public.vendor_name[])', array['3ec66ad27f650b67e146a7f15b6db50c'], true),
      ('public.api_authorize_xometry_beta_worker_dispatch(uuid,uuid,jsonb,text,timestamptz)', array['a638fa68d1a33c1f83a8da456b11a43b', '5d7e026241a0346a6624063e86a088f7'], false),
      ('private.record_quote_access_admission(uuid,uuid,text,uuid)', array['2fcd87552006d1da005f05905b358365', '65ce7d82f1f83abcd44a1074c3a46a68'], false),
      ('private.finalize_free_quote_job(uuid)', array['9a6fb35a76f9027ac34dd5c85e1409f8', 'b76415a18a9bb15659ec388cc4da2880'], false),
      ('public.api_reconcile_terminal_free_quote_tasks(uuid,integer)', array['19481e928ba837fff5ffa34525342760', 'edcca1ef0dd3cf45a7ff9c202696f185'], false),
      ('public.api_set_project_vendor_preferences(uuid,public.vendor_name[],public.vendor_name[])', array['d1318bdce30d7dec296a261c9046431d', 'ba3f8791dea9925ca2eaf42fb4f786ba'], false),
      ('public.api_set_job_vendor_preferences(uuid,public.vendor_name[],public.vendor_name[])', array['800db2eb80686309cfcc3019013e7060', '52c740c13702bf17d3f3a269fa555bc7'], false),
      ('private.lock_quote_vendor_preferences_write()', array['8c99099e88841b631b87dd3162cb92bc'], true),
      ('private.beta_dispatch_bundle_valid(uuid)', array['b2c46d6c754e4fa927c2835da63b4fa7'], true)
    ) as t(signature, accepted, may_be_absent)
  loop
    select pg_catalog.md5(p.prosrc) into v_md5 from pg_catalog.pg_proc p
    where p.oid = pg_catalog.to_regprocedure(v_check.signature);
    if v_md5 is null and v_check.may_be_absent then continue; end if;
    if v_md5 is null or not (v_md5 = any(v_check.accepted)) then
      raise exception 'OVD-1179 refused: % has unexpected body (md5 %)', v_check.signature, coalesce(v_md5, 'missing') using errcode = '55000';
    end if;
  end loop;
end;
$ovd1179_guard$;

-- Existing rows stay readable; null confirmed_vendors means the historical Xometry-only set.
alter table private.xometry_beta_dispatch_permits
  add column if not exists confirmed_vendors public.vendor_name[],
  add column if not exists parent_permit_id uuid references private.xometry_beta_dispatch_permits(id);
alter table private.xometry_beta_dispatch_permits drop constraint xometry_beta_dispatch_permits_provider_check;
alter table private.xometry_beta_dispatch_permits add constraint xometry_beta_dispatch_permits_provider_check
  check (provider in ('xometry', 'sendcutsend', 'oshcut', 'rmfg')
    and ((provider = 'xometry' and parent_permit_id is null)
      or (provider <> 'xometry' and parent_permit_id is not null and confirmed_vendors is not null)));
-- PostgreSQL truncates auto-generated constraint names. Identify only the
-- original two-column approval uniqueness by catalog keys, never by a guess.
do $approval_uniqueness$
declare v_name text;
begin
  select c.conname into v_name from pg_catalog.pg_constraint c
  where c.conrelid = 'private.xometry_beta_dispatch_permits'::regclass and c.contype = 'u'
    and (select pg_catalog.array_agg(a.attname::text order by k.ordinality)
      from pg_catalog.unnest(c.conkey) with ordinality k(attnum, ordinality)
      join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum)
      = array['organization_id','approval_reference']::text[];
  if v_name is not null then
    execute pg_catalog.format('alter table private.xometry_beta_dispatch_permits drop constraint %I',v_name);
  end if;
end;
$approval_uniqueness$;
create unique index if not exists xometry_beta_dispatch_permits_approval_provider_key
  on private.xometry_beta_dispatch_permits(organization_id, approval_reference, provider);

create or replace function private.lock_quote_vendor_preferences_write()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_old_org uuid;
  v_new_org uuid;
  v_org uuid;
begin
  if tg_table_name = 'org_vendor_configs' then
    if tg_op <> 'INSERT' then v_old_org := old.organization_id; end if;
    if tg_op <> 'DELETE' then v_new_org := new.organization_id; end if;
  elsif tg_table_name = 'project_vendor_preferences' then
    if tg_op <> 'INSERT' then
      select organization_id into v_old_org from public.projects where id=old.project_id;
    end if;
    if tg_op <> 'DELETE' then
      select organization_id into v_new_org from public.projects where id=new.project_id;
    end if;
  elsif tg_table_name = 'job_vendor_preferences' then
    if tg_op <> 'INSERT' then
      select organization_id into v_old_org from public.jobs where id=old.job_id;
    end if;
    if tg_op <> 'DELETE' then
      select organization_id into v_new_org from public.jobs where id=new.job_id;
    end if;
  end if;
  -- Stable ordering also covers a privileged move between organizations.
  for v_org in select distinct org from pg_catalog.unnest(array[v_old_org,v_new_org]) org
    where org is not null order by org
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('quote-vendor-preferences:' || v_org::text, 0)
    );
  end loop;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

revoke all on function private.lock_quote_vendor_preferences_write() from public, anon, authenticated, service_role;
grant execute on function private.lock_quote_vendor_preferences_write() to postgres;

drop trigger if exists serialize_quote_vendor_preferences on public.org_vendor_configs;
create trigger serialize_quote_vendor_preferences
before insert or update or delete on public.org_vendor_configs
for each row execute function private.lock_quote_vendor_preferences_write();

drop trigger if exists serialize_quote_vendor_preferences on public.project_vendor_preferences;
create trigger serialize_quote_vendor_preferences
before insert or update or delete on public.project_vendor_preferences
for each row execute function private.lock_quote_vendor_preferences_write();

drop trigger if exists serialize_quote_vendor_preferences on public.job_vendor_preferences;
create trigger serialize_quote_vendor_preferences
before insert or update or delete on public.job_vendor_preferences
for each row execute function private.lock_quote_vendor_preferences_write();

create or replace function public.api_set_project_vendor_preferences(
  p_project_id uuid,
  p_included_vendors public.vendor_name[] default '{}'::public.vendor_name[],
  p_excluded_vendors public.vendor_name[] default '{}'::public.vendor_name[]
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_project public.projects%rowtype;
  v_included public.vendor_name[] := public.normalize_vendor_name_array(
    p_included_vendors
  );
  v_excluded public.vendor_name[] := public.normalize_vendor_name_array(
    p_excluded_vendors
  );
  v_allowed_vendors public.vendor_name[] := array[]::public.vendor_name[];
  v_disallowed_vendors public.vendor_name[] := array[]::public.vendor_name[];
  v_updated_at timestamptz := null;
begin
  perform public.require_verified_auth();

  select project_row.*
  into v_project
  from public.projects project_row
  where project_row.id = p_project_id;

  if v_project.id is null then
    raise exception 'Project % not found.', p_project_id;
  end if;

  if not public.user_can_edit_project(v_project.id) then
    raise exception
      'You do not have permission to edit vendor preferences for project %.',
      p_project_id;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('quote-vendor-preferences:' || v_project.organization_id::text, 0)
  );

  v_allowed_vendors := coalesce(
    public.get_enabled_client_quote_vendors(v_project.organization_id),
    array[]::public.vendor_name[]
  );

  select coalesce(
    pg_catalog.array_agg(distinct vendor_row.vendor order by vendor_row.vendor),
    array[]::public.vendor_name[]
  )
  into v_disallowed_vendors
  from (
    select vendor from pg_catalog.unnest(v_included) as included(vendor)
    union all
    select vendor from pg_catalog.unnest(v_excluded) as excluded(vendor)
  ) vendor_row
  where vendor_row.vendor <> all(v_allowed_vendors);

  if pg_catalog.cardinality(v_disallowed_vendors) > 0 then
    raise exception
      'Vendor preferences include unsupported vendors for project %: %.',
      p_project_id,
      pg_catalog.array_to_string(v_disallowed_vendors, ', ');
  end if;

  select coalesce(
    pg_catalog.array_agg(vendor_row.vendor order by vendor_row.vendor),
    array[]::public.vendor_name[]
  )
  into v_excluded
  from pg_catalog.unnest(v_excluded) as vendor_row(vendor)
  where vendor_row.vendor <> all(v_included);

  if
    pg_catalog.cardinality(v_included) = 0
    and pg_catalog.cardinality(v_excluded) = 0
  then
    delete from public.project_vendor_preferences pref
    where pref.project_id = p_project_id;
  else
    insert into public.project_vendor_preferences (
      project_id,
      included_vendors,
      excluded_vendors
    )
    values (p_project_id, v_included, v_excluded)
    on conflict (project_id)
    do update set
      included_vendors = excluded.included_vendors,
      excluded_vendors = excluded.excluded_vendors
    returning updated_at into v_updated_at;
  end if;

  return pg_catalog.jsonb_build_object('projectId', p_project_id)
    || public.build_vendor_preferences_json(
      v_included,
      v_excluded,
      v_updated_at
    );
end;
$$;

revoke all on function public.api_set_project_vendor_preferences(uuid,public.vendor_name[],public.vendor_name[]) from public, anon;
grant execute on function public.api_set_project_vendor_preferences(uuid,public.vendor_name[],public.vendor_name[]) to authenticated;

create or replace function public.api_set_job_vendor_preferences(
  p_job_id uuid,
  p_included_vendors public.vendor_name[] default '{}'::public.vendor_name[],
  p_excluded_vendors public.vendor_name[] default '{}'::public.vendor_name[]
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_job public.jobs%rowtype;
  v_included public.vendor_name[] := public.normalize_vendor_name_array(
    p_included_vendors
  );
  v_excluded public.vendor_name[] := public.normalize_vendor_name_array(
    p_excluded_vendors
  );
  v_allowed_vendors public.vendor_name[] := array[]::public.vendor_name[];
  v_disallowed_vendors public.vendor_name[] := array[]::public.vendor_name[];
  v_updated_at timestamptz := null;
begin
  perform public.require_verified_auth();

  select job_row.*
  into v_job
  from public.jobs job_row
  where job_row.id = p_job_id;

  if v_job.id is null then
    raise exception 'Job % not found.', p_job_id;
  end if;

  if not public.user_can_edit_job(v_job.id) then
    raise exception
      'You do not have permission to edit vendor preferences for job %.',
      p_job_id;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('quote-vendor-preferences:' || v_job.organization_id::text, 0)
  );

  v_allowed_vendors := coalesce(
    public.get_enabled_client_quote_vendors(v_job.organization_id),
    array[]::public.vendor_name[]
  );

  select coalesce(
    pg_catalog.array_agg(distinct vendor_row.vendor order by vendor_row.vendor),
    array[]::public.vendor_name[]
  )
  into v_disallowed_vendors
  from (
    select vendor from pg_catalog.unnest(v_included) as included(vendor)
    union all
    select vendor from pg_catalog.unnest(v_excluded) as excluded(vendor)
  ) vendor_row
  where vendor_row.vendor <> all(v_allowed_vendors);

  if pg_catalog.cardinality(v_disallowed_vendors) > 0 then
    raise exception
      'Vendor preferences include unsupported vendors for job %: %.',
      p_job_id,
      pg_catalog.array_to_string(v_disallowed_vendors, ', ');
  end if;

  select coalesce(
    pg_catalog.array_agg(vendor_row.vendor order by vendor_row.vendor),
    array[]::public.vendor_name[]
  )
  into v_excluded
  from pg_catalog.unnest(v_excluded) as vendor_row(vendor)
  where vendor_row.vendor <> all(v_included);

  if
    pg_catalog.cardinality(v_included) = 0
    and pg_catalog.cardinality(v_excluded) = 0
  then
    delete from public.job_vendor_preferences pref
    where pref.job_id = p_job_id;
  else
    insert into public.job_vendor_preferences (
      job_id,
      included_vendors,
      excluded_vendors
    )
    values (p_job_id, v_included, v_excluded)
    on conflict (job_id)
    do update set
      included_vendors = excluded.included_vendors,
      excluded_vendors = excluded.excluded_vendors
    returning updated_at into v_updated_at;
  end if;

  return pg_catalog.jsonb_build_object('jobId', p_job_id)
    || public.build_vendor_preferences_json(
      v_included,
      v_excluded,
      v_updated_at
    );
end;
$$;

revoke all on function public.api_set_job_vendor_preferences(uuid,public.vendor_name[],public.vendor_name[]) from public, anon;
grant execute on function public.api_set_job_vendor_preferences(uuid,public.vendor_name[],public.vendor_name[]) to authenticated;

create or replace function private.resolve_xometry_beta_dispatch_scope_with_access(
  p_job_id uuid,
  p_declared_model_units text,
  p_existing_permit_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_job public.jobs%rowtype;
  v_requirement public.approved_part_requirements%rowtype;
  v_part public.parts%rowtype;
  v_cad public.job_files%rowtype;
  v_drawing public.job_files%rowtype;
  v_notice jsonb;
  v_beta_state jsonb;
  v_denial jsonb;
  v_effective_vendors public.vendor_name[];
  v_candidate record;
  v_special jsonb;
  v_process text;
  v_material text;
  v_finish text;
begin
  perform public.require_verified_auth();

  select job_row.* into v_job
  from public.jobs job_row
  where job_row.id = p_job_id;

  if v_job.id is null then
    raise exception 'Job % not found.', p_job_id;
  end if;
  if not public.user_can_edit_job(v_job.id) then
    raise exception 'You do not have permission to request quotes for job %.', p_job_id;
  end if;
  if p_declared_model_units not in ('inch', 'millimeter') then
    raise exception 'Declared model units must be inch or millimeter.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(
      'founding-beta:' || v_job.organization_id::text,
      0
    )
  );

  v_notice := private.current_founding_beta_notice();
  v_beta_state := private.resolve_founding_beta_access_state(
    v_job.organization_id,
    auth.uid()
  );
  if v_beta_state ->> 'state' <> 'eligible' then
    raise exception 'Founding Beta access and current notice acceptance are required.';
  end if;

  v_denial := private.resolve_quote_access_for_permit(p_job_id, auth.uid(), p_existing_permit_id);
  if v_denial ->> 'state' is distinct from 'eligible' then
    raise exception '%', coalesce(v_denial ->> 'reasonCode', 'automatic_quote_unavailable'); -- NOSONAR: stable denial contract shared with the existing quote boundary
  end if;

  if not exists (
    select 1 from public.org_vendor_configs config
    where config.organization_id = v_job.organization_id
  ) then
    raise exception 'xometry_beta_explicit_vendor_config_required';
  end if;

  v_effective_vendors := public.get_enabled_client_quote_vendors(
    v_job.organization_id,
    v_job.project_id,
    v_job.id
  );
  if coalesce(v_effective_vendors @> array['xometry']::public.vendor_name[]
    and v_effective_vendors <@ array['xometry', 'sendcutsend', 'oshcut', 'rmfg']::public.vendor_name[], false) is not true then
    raise exception 'xometry_beta_exact_provider_set_required';
  end if;

  if (select count(*) from public.parts part where part.job_id = p_job_id) <> 1 then
    raise exception 'xometry_beta_exactly_one_part_required';
  end if;

  select part.* into v_part
  from public.parts part
  where part.job_id = p_job_id;
  if v_part.organization_id <> v_job.organization_id then
    raise exception 'xometry_beta_part_organization_mismatch';
  end if;

  select requirement.* into v_requirement
  from public.approved_part_requirements requirement
  where requirement.part_id = v_part.id;
  if v_requirement.id is null then
    raise exception 'xometry_beta_approved_requirements_required';
  end if;
  if v_requirement.organization_id <> v_job.organization_id then
    raise exception 'xometry_beta_requirement_organization_mismatch';
  end if;

  select file_row.* into v_cad
  from public.job_files file_row
  where file_row.id = v_part.cad_file_id;
  if v_cad.id is null
    or v_cad.job_id <> v_job.id
    or v_cad.organization_id <> v_job.organization_id
    or v_cad.file_kind <> 'cad'
    or lower(v_cad.original_name) !~ '\.(step|stp)$'
    or v_cad.trusted_content_sha256 is null
    or v_cad.trusted_content_sha256 !~ '^[a-f0-9]{64}$' then
    raise exception 'xometry_beta_trusted_step_required';
  end if;

  if v_part.drawing_file_id is not null then
    select file_row.* into v_drawing
    from public.job_files file_row
    where file_row.id = v_part.drawing_file_id;
    if v_drawing.id is null
      or v_drawing.job_id <> v_job.id
      or v_drawing.organization_id <> v_job.organization_id
      or v_drawing.file_kind <> 'drawing'
      or lower(v_drawing.original_name) !~ '\.pdf$'
      or v_drawing.trusted_content_sha256 is null
      or v_drawing.trusted_content_sha256 !~ '^[a-f0-9]{64}$' then
      raise exception 'xometry_beta_compatible_drawing_required';
    end if;
  end if;

  if public.normalize_requested_service_kinds(
    v_job.requested_service_kinds,
    v_job.primary_service_kind
  ) is distinct from array['manufacturing_quote']::text[] then
    raise exception 'xometry_beta_manufacturing_quote_only';
  end if;
  if public.normalize_positive_integer_array(
    v_requirement.quote_quantities,
    v_requirement.quantity
  ) is distinct from array[1]::integer[]
    and not private.xometry_beta_user_quantity_enabled()
    -- OVD-1007: or a per-request grant for this job (its exact quantity and
    -- fingerprint are matched below, once the scope is known).
    and private.xometry_beta_quantity_grant_id(p_job_id, p_existing_permit_id, null, null) is null then
    raise exception 'xometry_beta_quantity_one_required';
  end if;
  -- OVD-987: while controlled_beta_user_quantity is on, one positive
  -- quantity of any size is admitted; several quantities (or none) are not.
  if pg_catalog.cardinality(public.normalize_positive_integer_array(
    v_requirement.quote_quantities,
    v_requirement.quantity
  )) <> 1 then
    raise exception 'xometry_beta_single_quantity_required';
  end if;
  if v_requirement.applicable_vendors is null
    or coalesce(
      'xometry'::public.vendor_name = any(v_requirement.applicable_vendors),
      false
    ) is not true then
    raise exception 'xometry_beta_xometry_applicability_required';
  end if;

  v_process := pg_catalog.regexp_replace(
    pg_catalog.lower(pg_catalog.btrim(coalesce(v_requirement.spec_snapshot ->> 'process', ''))),
    '[^a-z0-9]', '', 'g' -- NOSONAR: identical normalization is required for process, material, and finish
  );
  v_material := pg_catalog.regexp_replace(
    pg_catalog.lower(pg_catalog.btrim(v_requirement.material)),
    '[^a-z0-9]', '', 'g'
  );
  v_finish := pg_catalog.regexp_replace(
    pg_catalog.lower(pg_catalog.btrim(coalesce(v_requirement.finish, ''))),
    '[^a-z0-9]', '', 'g'
  );
  if v_process not in ('cncmilling', 'cncmachining', 'milling') then
    raise exception 'xometry_beta_cnc_milling_required';
  end if;
  -- OVD-1163: 6061 written without a temper ("6061", "6061 Alloy", "Al 6061",
  -- "Aluminum 6061") is the beta's 6061-T6, as are T651, T6511 and T6/T651
  -- (T6 stress-relieved by stretching). Any other stated temper is refused.
  if v_material !~ '^(aluminum|aluminium|al)?(alloy)?6061(t6|t651|t6511|t6t651)?(aluminum|aluminium|al)?(alloy)?$' then
    raise exception 'xometry_beta_6061_t6_required';
  end if;
  -- OVD-1163: a drawing finish passes only when the customer chose "Quote as
  -- machined" for this exact finish (public.api_set_client_part_quote_as_machined).
  -- The finish column is unchanged; the worker sends as-machined.
  if v_finish not in ('', 'asmachined')
    and v_finish is distinct from pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.btrim(coalesce(v_requirement.spec_snapshot #>> '{quoteAsMachined,finish}', ''))),
      '[^a-z0-9]', '', 'g'
    ) then
    raise exception 'xometry_beta_as_machined_required';
  end if;
  if v_requirement.tightest_tolerance_inch is null
    or v_requirement.tightest_tolerance_inch < 0.005 then
    raise exception 'xometry_beta_standard_tolerance_required';
  end if;
  if v_requirement.requested_by_date is not null then
    raise exception 'xometry_beta_special_delivery_date_not_supported';
  end if;

  v_special := coalesce(v_requirement.spec_snapshot, '{}'::jsonb);
  if nullif(pg_catalog.btrim(coalesce(v_special ->> 'threads', '')), '') is not null
    or nullif(pg_catalog.btrim(coalesce(v_special ->> 'notes', '')), '') is not null
    or nullif(pg_catalog.btrim(coalesce(v_special ->> 'serviceNotes', '')), '') is not null
    or nullif(pg_catalog.btrim(coalesce(v_special #>> '{shipping,packagingNotes}', '')), '') is not null
    or nullif(pg_catalog.btrim(coalesce(v_special #>> '{shipping,shippingNotes}', '')), '') is not null
    or jsonb_array_length(coalesce(v_special #> '{certifications,requiredCertifications}', '[]'::jsonb)) > 0
    or coalesce((v_special #>> '{certifications,materialCertificationRequired}')::boolean, false)
    or coalesce((v_special #>> '{certifications,certificateOfConformanceRequired}')::boolean, false)
    or coalesce(v_special #>> '{certifications,inspectionLevel}', 'standard') not in ('', 'standard')
    or nullif(pg_catalog.btrim(coalesce(v_special #>> '{certifications,notes}', '')), '') is not null
    or jsonb_array_length(coalesce(v_special #> '{sourcing,preferredSuppliers}', '[]'::jsonb)) > 0
    or coalesce(v_special #>> '{sourcing,regionPreferenceOverride}', 'best_value') not in ('', 'best_value')
    or coalesce(v_special #>> '{sourcing,materialProvisioning}', 'supplier_to_source') not in ('', 'supplier_to_source')
    or nullif(pg_catalog.btrim(coalesce(v_special #>> '{sourcing,notes}', '')), '') is not null
    or coalesce(v_special #>> '{release,releaseStatus}', 'approved') in ('hold', 'blocked')
    or nullif(pg_catalog.btrim(coalesce(v_special #>> '{release,notes}', '')), '') is not null then
    raise exception 'xometry_beta_special_requirements_not_supported';
  end if;

  -- OVD-682: name the missing confirmed destination instead of letting the
  -- shared candidate path silently drop the Xometry lane.
  if private.current_confirmed_sourcing_address(v_job.organization_id) is null then
    raise exception 'xometry_beta_confirmed_sourcing_address_required';
  end if;

  select candidate.* into v_candidate
  from private.quote_lane_candidates(
    p_job_id,
    array['xometry']::public.vendor_name[]
  ) candidate;
  if not found then
    raise exception 'xometry_beta_exact_scope_required';
  end if;
  if (select count(*) from private.quote_lane_candidates(
    p_job_id,
    array['xometry']::public.vendor_name[]
  )) <> 1 then
    raise exception 'xometry_beta_exact_scope_required';
  end if;
  -- OVD-1007: without the switch, the grant must name this quantity and scope.
  if v_candidate.requested_quantity <> 1
    and not private.xometry_beta_user_quantity_enabled()
    and private.xometry_beta_quantity_grant_id(
      p_job_id,
      p_existing_permit_id,
      v_candidate.scope_fingerprint,
      v_candidate.requested_quantity
    ) is null then
    raise exception 'xometry_beta_quantity_one_required';
  end if;

  return pg_catalog.jsonb_build_object(
    'organizationId', v_job.organization_id, -- NOSONAR: stable public response key
    'jobId', v_job.id,
    'partId', v_candidate.part_id, -- NOSONAR: stable public response key
    'provider', v_candidate.vendor,
    'effectiveVendors', pg_catalog.to_jsonb(v_effective_vendors),
    'requestedQuantity', v_candidate.requested_quantity,
    'scopeVersion', v_candidate.scope_version,
    'scopeFingerprint', v_candidate.scope_fingerprint, -- NOSONAR: stable permit and preview contract key
    'scope', v_candidate.scope_snapshot,
    'declaredModelUnits', p_declared_model_units,
    'policyRevision', v_notice ->> 'policyRevision', -- NOSONAR: stable notice contract key
    'envelopeRevision', 'xometry-controlled-beta-envelope.v1'
  );
end;
$$;

revoke all on function private.resolve_xometry_beta_dispatch_scope_with_access(uuid,text,uuid) from public, anon, authenticated, service_role;
grant execute on function private.resolve_xometry_beta_dispatch_scope_with_access(uuid,text,uuid) to postgres;

create or replace function private.beta_extra_provider_denial(p_job_id uuid, p_provider public.vendor_name)
returns text
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_policy record;
begin
  if p_provider is null or p_provider not in ('sendcutsend', 'oshcut', 'rmfg') then
    return 'dispatch_live_provider_not_permitted';
  end if;
  -- Same global/provider order as the switch API. Holds through permit insert.
  perform 1 from private.provider_global_kill_switch where singleton for share;
  perform 1 from private.provider_kill_switches where provider = p_provider for share;
  if private.provider_kill_switch_engaged(p_provider) then return 'provider_kill_switch_engaged'; end if;
  perform 1 from private.quote_provider_admission_policies where provider = p_provider for share;
  select * into strict v_policy from private.resolve_quote_provider_admission_policy(p_provider::text);
  if v_policy.generically_dispatchable is not true then return 'dispatch_provider_admission_disabled'; end if;
  if not exists (
    select 1 from public.jobs j where j.id = p_job_id
      and p_provider = any(public.get_enabled_client_quote_vendors(j.organization_id, j.project_id, j.id))
  ) then return 'dispatch_provider_configuration_changed'; end if;
  -- Only existing beta rules apply in SQL. Actual flat-plate/stock support is
  -- decided finitely by the adapter, never by widening the Xometry resolver.
  if not exists (select 1 from private.quote_lane_candidates(p_job_id, array[p_provider])) then
    return 'dispatch_provider_not_applicable';
  end if;
  perform 1 from private.provider_dispatch_envelope_reviews
  where provider = p_provider and envelope_id = p_provider::text || '-quote-envelope'
    and envelope_version = 1 and withdrawn_at is null for share;
  if not found then return 'dispatch_provider_envelope_unknown'; end if;
  if not exists (select 1 from public.parts p join public.job_files f on f.id = p.cad_file_id
    where p.job_id = p_job_id
      and pg_catalog.lower(pg_catalog.substring(f.original_name, '\.([^.]+)$')) = any(v_policy.accepted_file_extensions)) then
    return 'dispatch_provider_file_not_admitted';
  end if;
  if exists (select 1 from public.parts p join public.job_files f
    on f.id=p.drawing_file_id where p.job_id=p_job_id
      and coalesce(pg_catalog.lower(pg_catalog.substring(f.original_name, '\.([^.]+)$'))
        = any(v_policy.accepted_file_extensions),false) is not true) then
    return 'dispatch_provider_file_not_admitted';
  end if;
  return null;
end;
$$;

revoke all on function private.beta_extra_provider_denial(uuid,public.vendor_name) from public, anon, authenticated, service_role;
grant execute on function private.beta_extra_provider_denial(uuid,public.vendor_name) to postgres;

create or replace function private.request_beta_vendor_dispatch(
  p_job_id uuid,
  p_declared_model_units text,
  p_expected_scope_fingerprint text,
  p_policy_revision text,
  p_approval_reference uuid,
  p_authority_to_share boolean,
  p_non_export_controlled boolean,
  p_quote_only boolean,
  p_expected_vendors public.vendor_name[]
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_scope jsonb;
  v_capacity jsonb;
  v_access jsonb;
  v_organization_id uuid;
  v_result jsonb;
  v_existing private.xometry_beta_dispatch_permits%rowtype;
  v_lane public.quote_request_lanes%rowtype;
  v_task public.work_queue%rowtype;
  v_result_row public.vendor_quote_results%rowtype;
  v_permit_id uuid := gen_random_uuid();
  v_grant_id uuid;
  v_vendors public.vendor_name[];
  v_dispatch_vendors public.vendor_name[] := array['xometry']::public.vendor_name[];
  v_vendor public.vendor_name;
  v_reason text;
  v_skipped jsonb := '[]'::jsonb;
  v_root_permit_id uuid;
begin
  perform public.require_verified_auth();
  -- Rollback takes the exclusive counterpart before checking quiescence.
  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('beta-vendor-dispatch-lifecycle', 0)
  );
  v_capacity := private.lock_free_quote_capacity(p_job_id);
  select organization_id into strict v_organization_id from public.jobs where id=p_job_id;
  -- Serialize the re-resolved set and permit mint with every preference writer,
  -- including inserts/deletes when no preference row existed at preview time.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('quote-vendor-preferences:' || v_organization_id::text, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('quote-lane-submit:' || p_job_id::text, 0)
  );

  if p_authority_to_share is not true
    or p_non_export_controlled is not true
    or p_quote_only is not true then
    raise exception 'All Xometry beta dispatch affirmations are required.';
  end if;
  if p_approval_reference is null then
    raise exception 'A dispatch approval reference is required.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'xometry-beta-approval:'
        || v_organization_id::text
        || ':'
        || p_approval_reference::text,
      0
    )
  );

  select permit.* into v_existing
  from private.xometry_beta_dispatch_permits permit
  where permit.organization_id = v_organization_id
    and permit.approval_reference = p_approval_reference
    and permit.provider = 'xometry';
  if v_existing.id is not null and (
    v_existing.actor_user_id <> auth.uid() or v_existing.job_id <> p_job_id
    or v_existing.scope_fingerprint is distinct from p_expected_scope_fingerprint
    or v_existing.declared_model_units is distinct from p_declared_model_units
    or v_existing.notice_revision is distinct from p_policy_revision
  ) then raise exception 'xometry_beta_approval_reference_reused'; end if;
  if v_existing.id is null then
    perform private.lock_xometry_beta_dispatch_scope_rows(p_job_id);
  end if;
  v_scope := private.resolve_xometry_beta_dispatch_scope_with_access(
    p_job_id,
    p_declared_model_units,
    v_existing.id
  );
  if p_expected_scope_fingerprint is null
    or p_expected_scope_fingerprint <> v_scope ->> 'scopeFingerprint' then
    raise exception 'xometry_beta_scope_changed';
  end if;
  if p_policy_revision is null
    or p_policy_revision <> v_scope ->> 'policyRevision' then
    raise exception 'xometry_beta_notice_changed';
  end if;

  select array_agg(distinct vendor order by vendor) into v_vendors
  from pg_catalog.unnest(p_expected_vendors) vendor;
  if pg_catalog.to_jsonb(v_vendors) is distinct from v_scope -> 'effectiveVendors' then
    raise exception 'xometry_beta_scope_changed';
  end if;
  if v_existing.id is not null and v_vendors is distinct from
    coalesce(v_existing.confirmed_vendors, array['xometry']::public.vendor_name[]) then
    raise exception 'xometry_beta_approval_reference_reused';
  end if;

  if v_existing.id is not null then
    if v_existing.actor_user_id <> auth.uid()
      or v_existing.job_id <> p_job_id
      or v_existing.scope_fingerprint <> p_expected_scope_fingerprint
      or v_existing.declared_model_units <> p_declared_model_units
      or v_existing.notice_revision <> p_policy_revision then
      raise exception 'xometry_beta_approval_reference_reused';
    end if;
    return pg_catalog.jsonb_build_object(
      'accepted', true, -- NOSONAR: stable dispatch response key
      'created', false, -- NOSONAR: stable dispatch response key
      'deduplicated', true,
      'permitId', v_existing.id,
      'quoteRequestId', v_existing.quote_request_id, -- NOSONAR: stable dispatch response key
      'quoteRunId', v_existing.quote_run_id,
      'scopeFingerprint', v_existing.scope_fingerprint,
      'status', 'queued',
      'effectiveVendors', pg_catalog.to_jsonb(v_vendors)
    );
  end if;

  v_access := private.resolve_quote_access(p_job_id,auth.uid());
  if v_access ->> 'state' is distinct from 'eligible' then
    raise exception '%', coalesce(v_access ->> 'reasonCode','free_policy_unavailable');
  end if;
  if v_access ->> 'source' = 'free_beta' and v_capacity ->> 'bucketId' is null then
    raise exception 'free_policy_unavailable';
  end if;

  -- Hold admission rows through enqueue; disabled/inapplicable extras never
  -- become lanes. The existing implementation retains spend/rate/cooldown checks.
  foreach v_vendor in array v_vendors loop
    if v_vendor = 'xometry' then continue; end if;
    v_reason := private.beta_extra_provider_denial(p_job_id, v_vendor);
    if v_reason is null then
      v_dispatch_vendors := pg_catalog.array_append(v_dispatch_vendors, v_vendor);
    else
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('provider', v_vendor, 'reasonCode', v_reason));
    end if;
  end loop;

  v_result := private.request_scoped_automatic_quote_impl(
    p_job_id,
    v_dispatch_vendors
  );
  if coalesce((v_result ->> 'accepted')::boolean, false) is not true
    or coalesce((v_result ->> 'created')::boolean, false) is not true then
    raise exception 'xometry_beta_new_lane_required';
  end if;

  select lane.* into strict v_lane
  from public.quote_request_lanes lane
  where lane.quote_request_id = (v_result ->> 'quoteRequestId')::uuid
    and lane.vendor = 'xometry';
  -- OVD-1007: a lane above 1 takes the live grant naming this job, quantity
  -- and fingerprint, without waiting (OVD-598 invariant); it is consumed
  -- with the permit below.
  if v_lane.requested_quantity <> 1 then
    v_grant_id := private.xometry_beta_quantity_grant_id(
      p_job_id, null, v_lane.scope_fingerprint, v_lane.requested_quantity
    );
    if v_grant_id is not null then
      begin
        perform 1
        from private.xometry_beta_quantity_grants grant_row
        where grant_row.id = v_grant_id
          and not grant_row.revoked
          and grant_row.consumed_at is null
        for update nowait;
        if not found then
          v_grant_id := null;
          -- Revoked or consumed since S1 read it: without the switch, deny
          -- with the quantity code, as S1 would now.
          if not private.xometry_beta_user_quantity_enabled() then
            raise exception 'xometry_beta_quantity_one_required';
          end if;
        end if;
      exception
        when lock_not_available then
          raise exception using errcode = 'P0001', message = 'xometry_beta_job_busy';
      end;
    end if;
  end if;
  if v_lane.vendor <> 'xometry'
    or v_lane.scope_fingerprint <> p_expected_scope_fingerprint
    or v_lane.part_id <> (v_scope ->> 'partId')::uuid
    -- OVD-987: the scope quantity while the switch is on, else 1.
    -- OVD-1007: or while a matching grant is held.
    or v_lane.requested_quantity is distinct from (case
      when private.xometry_beta_user_quantity_enabled() or v_grant_id is not null
        then (v_scope ->> 'requestedQuantity')::integer
      else 1
    end) then
    raise exception 'xometry_beta_created_lane_mismatch';
  end if;

  select result_row.* into strict v_result_row
  from public.vendor_quote_results result_row
  where result_row.id = v_lane.vendor_quote_result_id;

  select task.* into strict v_task
  from public.work_queue task
  where task.quote_run_id = v_lane.quote_run_id
    and task.part_id = v_lane.part_id
    and task.task_type = 'run_vendor_quote'
    and task.payload ->> 'vendor' = 'xometry';

  insert into private.xometry_beta_dispatch_permits (
    id, organization_id, job_id, part_id, quote_request_id, quote_run_id,
    vendor_quote_result_id, quote_request_lane_id, work_queue_task_id,
    actor_user_id, notice_revision, approval_reference, provider,
    scope_version, scope_fingerprint, declared_model_units,
    authority_to_share, non_export_controlled, quote_only, confirmed_vendors
  ) values (
    v_permit_id, (v_scope ->> 'organizationId')::uuid, p_job_id,
    (v_scope ->> 'partId')::uuid, v_lane.quote_request_id, v_lane.quote_run_id,
    v_result_row.id, v_lane.id, v_task.id, auth.uid(), p_policy_revision,
    p_approval_reference, 'xometry', v_lane.scope_version,
    v_lane.scope_fingerprint, p_declared_model_units,
    p_authority_to_share, p_non_export_controlled, p_quote_only, v_vendors
  );

  if v_grant_id is not null then
    perform private.consume_xometry_beta_quantity_grant(
      v_grant_id, v_permit_id, p_approval_reference, v_lane.quote_request_id
    );
  end if;

  update public.work_queue
  set payload = payload || pg_catalog.jsonb_build_object(
    'xometryBetaDispatchPermitId', v_permit_id,
    'xometryBetaEnvelopeRevision', 'xometry-controlled-beta-envelope.v1',
    'quoteLaneScopeFingerprint', v_lane.scope_fingerprint
  )
  where id = v_task.id;

  v_root_permit_id := v_permit_id;
  for v_lane in
    select lane.* from public.quote_request_lanes lane
    where lane.quote_request_id = (v_result ->> 'quoteRequestId')::uuid
      and lane.vendor <> 'xometry'
    order by lane.vendor
  loop
    if v_lane.vendor <> all(v_dispatch_vendors)
      or v_lane.part_id <> (v_scope ->> 'partId')::uuid
      or v_lane.requested_quantity <> (v_scope ->> 'requestedQuantity')::integer
      or (v_lane.scope_snapshot - 'vendor') is distinct from ((v_scope -> 'scope') - 'vendor') then
      raise exception 'xometry_beta_created_lane_mismatch';
    end if;
    select task.* into strict v_task from public.work_queue task
    where task.quote_run_id = v_lane.quote_run_id and task.part_id = v_lane.part_id
      and task.task_type = 'run_vendor_quote' and task.payload ->> 'vendor' = v_lane.vendor::text;
    v_permit_id := gen_random_uuid();
    insert into private.xometry_beta_dispatch_permits (
      id, organization_id, job_id, part_id, quote_request_id, quote_run_id,
      vendor_quote_result_id, quote_request_lane_id, work_queue_task_id,
      actor_user_id, notice_revision, approval_reference, provider,
      scope_version, scope_fingerprint, declared_model_units, envelope_revision,
      authority_to_share, non_export_controlled, quote_only, confirmed_vendors, parent_permit_id
    ) values (
      v_permit_id, v_lane.organization_id, p_job_id, v_lane.part_id,
      v_lane.quote_request_id, v_lane.quote_run_id, v_lane.vendor_quote_result_id,
      v_lane.id, v_task.id, auth.uid(), p_policy_revision, p_approval_reference,
      v_lane.vendor, v_lane.scope_version, v_lane.scope_fingerprint, p_declared_model_units,
      v_lane.vendor::text || '-quote-envelope.v1', true, true, true, v_vendors, v_root_permit_id
    );
    update public.work_queue set payload = payload || pg_catalog.jsonb_build_object(
      'xometryBetaDispatchPermitId', v_permit_id,
      'xometryBetaEnvelopeRevision', v_lane.vendor::text || '-quote-envelope.v1',
      'quoteLaneScopeFingerprint', v_lane.scope_fingerprint
    ) where id = v_task.id;
  end loop;

  perform private.record_quote_access_admission(
    (v_result ->> 'quoteRequestId')::uuid, p_approval_reference, v_access ->> 'source',
    case when v_access ->> 'source' = 'free_beta' then (v_capacity ->> 'bucketId')::uuid else null end
  );

  return v_result || pg_catalog.jsonb_build_object(
    'permitId', v_root_permit_id,
    'scopeFingerprint', v_scope ->> 'scopeFingerprint',
    'effectiveVendors', pg_catalog.to_jsonb(v_vendors),
    'skippedVendors', v_skipped,
    'declaredModelUnits', p_declared_model_units,
    'envelopeRevision', 'xometry-controlled-beta-envelope.v1'
  );
end;
$$;

revoke all on function private.request_beta_vendor_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean,public.vendor_name[]) from public, anon, authenticated, service_role;
grant execute on function private.request_beta_vendor_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean,public.vendor_name[]) to postgres;

create or replace function public.api_request_xometry_beta_dispatch(
  p_job_id uuid,
  p_declared_model_units text,
  p_expected_scope_fingerprint text,
  p_policy_revision text,
  p_approval_reference uuid,
  p_authority_to_share boolean,
  p_non_export_controlled boolean,
  p_quote_only boolean
)
returns jsonb
language sql
security definer
set search_path = pg_catalog
as $$
  select private.request_beta_vendor_dispatch(
    p_job_id, p_declared_model_units, p_expected_scope_fingerprint, p_policy_revision,
    p_approval_reference, p_authority_to_share, p_non_export_controlled, p_quote_only,
    array['xometry']::public.vendor_name[]
  );
$$;

revoke all on function public.api_request_xometry_beta_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean) from public, anon, authenticated, service_role;
grant execute on function public.api_request_xometry_beta_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean) to authenticated;

create or replace function public.api_request_xometry_beta_dispatch(
  p_job_id uuid,
  p_declared_model_units text,
  p_expected_scope_fingerprint text,
  p_policy_revision text,
  p_approval_reference uuid,
  p_authority_to_share boolean,
  p_non_export_controlled boolean,
  p_quote_only boolean,
  p_expected_vendors public.vendor_name[]
)
returns jsonb
language sql
security definer
set search_path = pg_catalog
as $$
  select private.request_beta_vendor_dispatch(
    p_job_id, p_declared_model_units, p_expected_scope_fingerprint, p_policy_revision,
    p_approval_reference, p_authority_to_share, p_non_export_controlled, p_quote_only,
    p_expected_vendors
  );
$$;

revoke all on function public.api_request_xometry_beta_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean,public.vendor_name[]) from public, anon, authenticated, service_role;
grant execute on function public.api_request_xometry_beta_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean,public.vendor_name[]) to authenticated;

create or replace function public.api_authorize_xometry_beta_worker_dispatch(
  p_work_queue_task_id uuid,
  p_vendor_quote_result_id uuid,
  p_scope_snapshot jsonb,
  p_expected_worker_name text,
  p_expected_claimed_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_provider public.vendor_name;
  v_envelope_revision text;
  v_authorized_key constant text := 'authorized';
  v_reason_key constant text := 'reasonCode';
  v_task public.work_queue%rowtype;
  v_result public.vendor_quote_results%rowtype;
  v_lane public.quote_request_lanes%rowtype;
  v_permit private.xometry_beta_dispatch_permits%rowtype;
  v_job public.jobs%rowtype;
  v_request_status text;
  v_notice jsonb;
  v_beta_state jsonb;
  v_entitlements jsonb;
  v_admission jsonb;
  v_effective_vendors public.vendor_name[];
  v_current_candidate record;
  v_current_candidate_count integer;
  v_task_permit_id_text text;
  v_parent private.xometry_beta_dispatch_permits%rowtype;
  v_root private.xometry_beta_dispatch_permits%rowtype;
  v_root_lane public.quote_request_lanes%rowtype;
  v_extra_denial text;
  v_policy record;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_adapter_envelope jsonb;
  v_ttl integer;
begin
  select value into v_provider from pg_catalog.unnest(
    array['xometry', 'sendcutsend', 'oshcut', 'rmfg']::public.vendor_name[]) value
  where value::text = p_scope_snapshot ->> 'vendor';
  v_envelope_revision := case when v_provider = 'xometry'
    then 'xometry-controlled-beta-envelope.v1' else v_provider::text || '-quote-envelope.v1' end;
  if v_provider is null or p_work_queue_task_id is null
    or p_vendor_quote_result_id is null
    or p_scope_snapshot is null
    or nullif(pg_catalog.btrim(p_expected_worker_name), '') is null
    or p_expected_claimed_at is null
    or pg_catalog.jsonb_typeof(p_scope_snapshot) <> 'object'
    or p_scope_snapshot ->> 'schema' <> 'quote-lane-scope.v1'
    or p_scope_snapshot ->> 'vendor' <> v_provider::text then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_preflight_invalid_input'
    );
  end if;

  select task_row.* into v_task
  from public.work_queue task_row
  where task_row.id = p_work_queue_task_id
  for update;

  if v_task.id is null
    or v_task.task_type <> 'run_vendor_quote'
    or v_task.status <> 'running'
    or v_task.locked_at is null
    or v_task.locked_by is distinct from p_expected_worker_name
    or v_task.locked_at is distinct from p_expected_claimed_at then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_task_not_running'
    );
  end if;

  if v_task.payload ->> 'vendor' is distinct from v_provider::text
    or v_task.payload ->> 'vendorQuoteResultId' is distinct from p_vendor_quote_result_id::text
    or v_task.payload ->> 'quoteRunId' is distinct from v_task.quote_run_id::text
    or v_task.payload ->> 'partId' is distinct from v_task.part_id::text then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_task_identity_mismatch'
    );
  end if;

  v_task_permit_id_text := v_task.payload ->> 'xometryBetaDispatchPermitId';
  if v_task_permit_id_text is null
    or v_task_permit_id_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or v_task.payload ->> 'xometryBetaEnvelopeRevision' is distinct from v_envelope_revision
    or v_task.payload ->> 'quoteLaneScopeFingerprint' is null then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_permit_binding_missing'
    );
  end if;

  select permit_row.* into v_permit
  from private.xometry_beta_dispatch_permits permit_row
  where permit_row.id = v_task_permit_id_text::uuid;

  select result_row.* into v_result
  from public.vendor_quote_results result_row
  where result_row.id = p_vendor_quote_result_id;

  if v_permit.id is null
    or v_result.id is null
    or v_result.status <> 'running'
    or v_permit.provider <> v_provider
    or v_permit.envelope_revision <> v_envelope_revision
    or v_permit.authority_to_share is not true
    or v_permit.non_export_controlled is not true
    or v_permit.quote_only is not true
    or v_permit.work_queue_task_id <> v_task.id
    or v_permit.vendor_quote_result_id <> v_result.id
    or v_permit.organization_id <> v_task.organization_id
    or v_permit.organization_id <> v_result.organization_id
    or v_permit.job_id <> v_task.job_id
    or v_permit.part_id <> v_task.part_id
    or v_permit.part_id <> v_result.part_id
    or v_permit.quote_run_id <> v_task.quote_run_id
    or v_permit.quote_run_id <> v_result.quote_run_id then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_permit_identity_mismatch'
    );
  end if;

  select lane_row.* into v_lane
  from public.quote_request_lanes lane_row
  where lane_row.id = v_permit.quote_request_lane_id;

  if v_lane.id is null
    or v_lane.organization_id <> v_permit.organization_id
    or v_lane.quote_request_id <> v_permit.quote_request_id
    or v_lane.quote_run_id <> v_permit.quote_run_id
    or v_lane.vendor_quote_result_id <> v_permit.vendor_quote_result_id
    or v_lane.part_id <> v_permit.part_id
    or v_lane.vendor <> v_provider
    -- OVD-987: the lane quantity must be the one its own scope snapshot states,
    -- and the result and the task payload the worker reads must name it too.
    or v_lane.requested_quantity::text is distinct from (v_lane.scope_snapshot ->> 'quantity')
    or v_result.requested_quantity is distinct from v_lane.requested_quantity
    or (v_task.payload ? 'requestedQuantity'
      and v_task.payload ->> 'requestedQuantity' is distinct from v_lane.requested_quantity::text)
    or v_lane.scope_version <> v_permit.scope_version
    or v_lane.scope_fingerprint <> v_permit.scope_fingerprint
    or v_task.payload ->> 'quoteLaneScopeFingerprint' is distinct from v_permit.scope_fingerprint then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_lane_identity_mismatch'
    );
  end if;

  v_root := v_permit;
  if v_provider <> 'xometry' then
    select permit.* into v_parent from private.xometry_beta_dispatch_permits permit
    where permit.id = v_permit.parent_permit_id and permit.provider = 'xometry';
    select lane.* into v_root_lane from public.quote_request_lanes lane
    where lane.id = v_parent.quote_request_lane_id;
    if v_parent.id is null or v_root_lane.id is null
      or v_parent.organization_id <> v_permit.organization_id
      or v_parent.job_id <> v_permit.job_id or v_parent.part_id <> v_permit.part_id
      or v_parent.quote_request_id <> v_permit.quote_request_id
      or v_parent.quote_run_id <> v_permit.quote_run_id
      or v_parent.actor_user_id <> v_permit.actor_user_id
      or v_parent.approval_reference <> v_permit.approval_reference
      or v_parent.notice_revision <> v_permit.notice_revision
      or v_parent.declared_model_units <> v_permit.declared_model_units
      or v_parent.confirmed_vendors is distinct from v_permit.confirmed_vendors
      or (v_root_lane.scope_snapshot - 'vendor') is distinct from (v_lane.scope_snapshot - 'vendor') then
      return pg_catalog.jsonb_build_object(v_authorized_key, false, v_reason_key, 'dispatch_permit_identity_mismatch');
    end if;
    v_root := v_parent;
    v_extra_denial := private.beta_extra_provider_denial(v_permit.job_id, v_provider);
    if v_extra_denial is not null then
      return pg_catalog.jsonb_build_object(v_authorized_key, false, v_reason_key, v_extra_denial);
    end if;
  end if;
  if private.provider_kill_switch_engaged(v_provider) then
    return pg_catalog.jsonb_build_object(v_authorized_key, false, v_reason_key, 'provider_kill_switch_engaged');
  end if;

  select job_row.* into v_job
  from public.jobs job_row
  where job_row.id = v_permit.job_id;

  select request_row.status::text into v_request_status
  from public.quote_requests request_row
  where request_row.id = v_permit.quote_request_id;

  if v_job.id is null
    or v_job.organization_id <> v_permit.organization_id
    or v_request_status is null
    or v_request_status not in ('queued', 'requesting') then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_request_inactive'
    );
  end if;

  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(
      'founding-beta:' || v_permit.organization_id::text,
      0
    )
  );

  v_notice := private.current_founding_beta_notice();
  v_beta_state := private.resolve_founding_beta_access_state(
    v_permit.organization_id,
    v_permit.actor_user_id
  );
  if v_beta_state ->> 'state' <> 'eligible'
    or v_notice ->> 'policyRevision' is distinct from v_permit.notice_revision then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_beta_authorization_revoked'
    );
  end if;

  v_admission := private.validate_quote_access_admission(v_root.quote_request_id,v_root.id);
  if v_admission ->> 'source' = 'free_beta' then
    if v_admission -> 'valid' is distinct from 'true'::jsonb
      or v_admission ->> 'state' is distinct from 'reserved' then
      return pg_catalog.jsonb_build_object(v_authorized_key,false,v_reason_key,'dispatch_automatic_access_revoked');
    end if;
  elsif (v_admission -> 'valid' = 'true'::jsonb
      and v_admission ->> 'source' = 'commercial_entitlement'
      and v_admission ->> 'state' = 'unmetered')
    or v_admission ->> 'reasonCode' = 'legacy_unrecorded' then
  v_entitlements := private.resolve_organization_entitlements_at(
    v_permit.organization_id,
    pg_catalog.now()
  );
  if coalesce(
    v_entitlements -> 'automaticQuoteCollection' = 'true'::jsonb,
    false
  ) is not true then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_automatic_access_revoked'
    );
  end if;

  else
    return pg_catalog.jsonb_build_object(v_authorized_key,false,v_reason_key,'dispatch_automatic_access_revoked');
  end if;

  if not private.automatic_quote_rollout_enabled_with_lock() then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_rollout_disabled'
    );
  end if;

  -- OVD-987: a lane above quantity 1 dispatches only while the
  -- controlled_beta_user_quantity switch is on. The shared lock makes an
  -- audited disable wait for this check, like the rollout check above.
  if v_lane.requested_quantity <> 1 then
    perform pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('commercial-rollout:controlled_beta_user_quantity', 0)
    );
    -- OVD-1007: or the unrevoked grant this permit consumed. The shared lock
    -- makes an audited revoke wait for this check.
    perform pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('xometry-beta-quantity-grant:' || v_permit.job_id::text, 0)
    );
    if not private.xometry_beta_user_quantity_enabled()
      and private.xometry_beta_quantity_grant_id(
        v_permit.job_id,
        v_root.id,
        v_root.scope_fingerprint,
        v_lane.requested_quantity
      ) is null then
      return pg_catalog.jsonb_build_object(
        v_authorized_key, false,
        v_reason_key, 'dispatch_quantity_not_admitted'
      );
    end if;
  end if;

  if not exists (
    select 1
    from public.org_vendor_configs config_row
    where config_row.organization_id = v_permit.organization_id
  ) then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_provider_configuration_changed'
    );
  end if;

  v_effective_vendors := public.get_enabled_client_quote_vendors(
    v_permit.organization_id,
    v_job.project_id,
    v_job.id
  );
  if v_effective_vendors is distinct from
    coalesce(v_permit.confirmed_vendors, array['xometry']::public.vendor_name[]) then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_provider_configuration_changed'
    );
  end if;

  if p_scope_snapshot is distinct from v_lane.scope_snapshot then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_staged_scope_changed'
    );
  end if;

  select candidate.* into v_current_candidate
  from private.quote_lane_candidates(
    v_permit.job_id,
    array[v_provider]::public.vendor_name[]
  ) candidate
  where candidate.organization_id = v_permit.organization_id
    and candidate.part_id = v_permit.part_id
    and candidate.vendor = v_provider
    and candidate.requested_quantity = v_lane.requested_quantity; -- OVD-987

  select count(*)::integer into v_current_candidate_count
  from private.quote_lane_candidates(
    v_permit.job_id,
    array[v_provider]::public.vendor_name[]
  ) candidate;

  if v_current_candidate_count <> 1
    or v_current_candidate.scope_fingerprint is null
    or v_current_candidate.scope_version <> v_permit.scope_version
    or v_current_candidate.scope_fingerprint <> v_permit.scope_fingerprint
    or v_current_candidate.scope_snapshot is distinct from p_scope_snapshot then
    return pg_catalog.jsonb_build_object(
      v_authorized_key, false,
      v_reason_key, 'dispatch_current_scope_changed'
    );
  end if;

  if v_provider <> 'xometry' then
    select * into strict v_policy from private.resolve_quote_provider_admission_policy(v_provider::text);
    select least(300, permit_ttl_seconds) into strict v_ttl
    from private.provider_dispatch_envelope_reviews where provider=v_provider
      and envelope_id=v_provider::text || '-quote-envelope' and envelope_version=1 and withdrawn_at is null;
    v_adapter_envelope := pg_catalog.jsonb_build_object(
      'schema', 'provider-dispatch-envelope.v1', 'provider', v_provider,
      'envelope', pg_catalog.jsonb_build_object('id', v_provider::text || '-quote-envelope', 'version', 1),
      'admission', pg_catalog.jsonb_build_object('policyRevision', v_policy.policy_revision, 'evidenceReference', v_policy.evidence_reference),
      'noticeRevision', v_permit.notice_revision, 'purpose', 'quote_only',
      'affirmations', pg_catalog.jsonb_build_object('authorityToShare', true, 'nonExportControlled', true, 'quoteOnly', true),
      'subject', pg_catalog.jsonb_build_object('actorUserId', v_permit.actor_user_id,
        'organizationId', v_permit.organization_id, 'jobId', v_permit.job_id, 'partId', v_permit.part_id),
      'scope', pg_catalog.jsonb_build_object('schema', 'quote-lane-scope.v1', 'version', v_permit.scope_version,
        'fingerprint', v_permit.scope_fingerprint, 'requestedQuantity', v_lane.requested_quantity,
        'declaredModelUnits', v_permit.declared_model_units),
      'sourceFiles', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'role', f.role, 'fileId', f.file ->> 'fileId', 'sha256', f.file ->> 'sha256') order by f.role)
        from (values ('cad', p_scope_snapshot #> '{part,cad}'), ('drawing', p_scope_snapshot #> '{part,drawing}')) f(role,file)
        where f.file is not null and f.file <> 'null'::jsonb),
      'outboundFiles', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'role', f.role, 'sourceSha256', f.file ->> 'sha256', 'sha256', f.file ->> 'sha256', 'derivation', 'identity') order by f.role)
        from (values ('cad', p_scope_snapshot #> '{part,cad}'), ('drawing', p_scope_snapshot #> '{part,drawing}')) f(role,file)
        where f.file is not null and f.file <> 'null'::jsonb),
      'task', pg_catalog.jsonb_build_object('quoteRequestId', v_permit.quote_request_id, 'quoteRunId', v_permit.quote_run_id,
        'vendorQuoteResultId', v_permit.vendor_quote_result_id, 'quoteRequestLaneId', v_permit.quote_request_lane_id,
        'workQueueTaskId', v_permit.work_queue_task_id),
      'permit', pg_catalog.jsonb_build_object('permitId', v_permit.id, 'approvalReference', v_permit.approval_reference),
      'sessionBindingId', 'beta-permit:' || v_permit.id::text,
      'rollout', pg_catalog.jsonb_build_object('capability', 'automatic_quote_collection', 'revision',
        (select revision from private.commercial_rollout_controls where capability = 'automatic_quote_collection')),
      'issuedAt', pg_catalog.to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'expiresAt', pg_catalog.to_char((v_now + pg_catalog.make_interval(secs => v_ttl)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    );
  end if;

  return pg_catalog.jsonb_build_object(
    v_authorized_key, true,
    v_reason_key, null,
    'permitId', v_permit.id,
    'provider', v_provider,
    'scopeFingerprint', v_permit.scope_fingerprint,
    'envelopeRevision', v_envelope_revision,
    'nonExportControlled', true
  ) || case when v_adapter_envelope is null then '{}'::jsonb
    else pg_catalog.jsonb_build_object('adapterEnvelope', v_adapter_envelope) end;
end;
$$;

revoke all on function public.api_authorize_xometry_beta_worker_dispatch(uuid,uuid,jsonb,text,timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.api_authorize_xometry_beta_worker_dispatch(uuid,uuid,jsonb,text,timestamptz) to service_role;

create or replace function private.record_quote_access_admission(
  p_quote_request_id uuid, p_approval_reference uuid, p_admission_source text, p_bucket_id uuid
)
returns uuid language plpgsql volatile security definer set search_path = pg_catalog as $$
declare
  v_permit private.xometry_beta_dispatch_permits%rowtype;
  v_existing private.quote_access_admissions%rowtype;
  v_policy jsonb;
  v_access jsonb;
  v_limit integer;
  v_occupied bigint;
  v_id uuid;
  v_unlimited boolean := false;
begin
  select * into strict v_permit from private.xometry_beta_dispatch_permits
    where quote_request_id = p_quote_request_id and approval_reference = p_approval_reference
      and provider = 'xometry';
  if v_permit.actor_user_id is distinct from auth.uid() then raise exception 'quote_access_identity_mismatch'; end if;
  select * into v_existing from private.quote_access_admissions where quote_request_id = p_quote_request_id;
  if v_existing.id is not null then
    if v_existing.permit_id <> v_permit.id or v_existing.approval_reference <> p_approval_reference
      or v_existing.admission_source is distinct from p_admission_source
      or v_existing.bucket_id is distinct from p_bucket_id then raise exception 'quote_access_identity_mismatch'; end if;
    return v_existing.id;
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then raise exception 'free_quote_isolation_unsupported'; end if;
  -- This recheck must not acquire locks below an already held job lock.
  -- The two-key advisory locks must already be held by the admitted wrapper.
  if not exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()
      and granted and mode in ('ShareLock','ExclusiveLock')
      and classid = ((hashtextextended('free-quote-config', 0) >> 32) & 4294967295)::oid
      and objid = (hashtextextended('free-quote-config', 0) & 4294967295)::oid and objsubid = 1) then
    raise exception 'free_quote_admission_lock_required';
  end if;
  if not exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()
      and granted and mode = 'ExclusiveLock'
      and classid = ((hashtextextended('free-quote-subject:organization:' || v_permit.organization_id::text, 0) >> 32) & 4294967295)::oid
      and objid = (hashtextextended('free-quote-subject:organization:' || v_permit.organization_id::text, 0) & 4294967295)::oid and objsubid = 1)
    or not exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()
      and granted and mode = 'ExclusiveLock'
      and classid = ((hashtextextended('free-quote-subject:user:' || v_permit.actor_user_id::text, 0) >> 32) & 4294967295)::oid
      and objid = (hashtextextended('free-quote-subject:user:' || v_permit.actor_user_id::text, 0) & 4294967295)::oid and objsubid = 1) then
    raise exception 'free_quote_admission_lock_required';
  end if;
  if not exists (
    select 1 from public.quote_requests request_row
    join public.quote_runs run on run.id = v_permit.quote_run_id and run.quote_request_id = request_row.id
    join public.quote_request_lanes lane on lane.id = v_permit.quote_request_lane_id
    join public.vendor_quote_results result on result.id = v_permit.vendor_quote_result_id
    where request_row.id = p_quote_request_id and request_row.organization_id = v_permit.organization_id
      and request_row.job_id = v_permit.job_id and request_row.requested_by = v_permit.actor_user_id
      and request_row.status = 'queued' and result.status = 'queued'
      and run.organization_id = v_permit.organization_id and run.job_id = v_permit.job_id
      and lane.organization_id = v_permit.organization_id and lane.quote_request_id = request_row.id
      and lane.quote_run_id = run.id and lane.vendor_quote_result_id = result.id
      and lane.scope_version = v_permit.scope_version and lane.scope_fingerprint = v_permit.scope_fingerprint
      and lane.part_id = v_permit.part_id and lane.vendor = v_permit.provider and lane.requested_quantity::text = (lane.scope_snapshot ->> 'quantity') -- OVD-987
      and result.quote_run_id = run.id and result.organization_id = v_permit.organization_id
      and result.part_id = lane.part_id and result.vendor = lane.vendor and result.requested_quantity = lane.requested_quantity
  ) or not private.beta_dispatch_bundle_valid(v_permit.id) then
    raise exception 'quote_access_identity_mismatch';
  end if;
  v_access := private.resolve_quote_access(v_permit.job_id, v_permit.actor_user_id);
  if v_access ->> 'state' is distinct from 'eligible' or v_access ->> 'source' is distinct from p_admission_source then
    raise exception 'quote_access_changed';
  end if;
  if p_admission_source = 'free_beta' then
    v_policy := private.resolve_free_quote_policy(v_permit.job_id, v_permit.actor_user_id);
    if (v_policy ->> 'configured')::boolean is not true or (v_policy ->> 'bucketId')::uuid is distinct from p_bucket_id
      or not exists (select 1 from private.free_quote_buckets where id = p_bucket_id
        and policy_id = (v_policy ->> 'policyId')::uuid and subject_kind = v_policy ->> 'subjectKind'
        and subject_id = (v_policy ->> 'subjectId')::uuid) then raise exception 'free_policy_unavailable'; end if;
    v_limit := (v_policy ->> 'completedLimit')::integer;
    v_unlimited := private.free_quote_unlimited_user(v_permit.actor_user_id);
    select count(*) into v_occupied from private.quote_access_admissions admission
      where admission.bucket_id = p_bucket_id and admission.state in ('reserved', 'consumed')
        and not exists (select 1 from public.quote_requests counted
          where counted.id = admission.quote_request_id and counted.free_quote_unlimited);
    if not v_unlimited and v_occupied >= v_limit then raise exception 'free_allowance_unavailable'; end if;
  elsif p_admission_source <> 'commercial_entitlement' or p_bucket_id is not null then
    raise exception 'quote_access_source_invalid';
  end if;
  insert into private.quote_access_admissions(organization_id, actor_user_id, job_id, quote_request_id,
    quote_run_id, permit_id, approval_reference, scope_version, scope_fingerprint, notice_revision,
    admission_source, bucket_id, policy_revision, state)
  values (v_permit.organization_id, v_permit.actor_user_id, v_permit.job_id, p_quote_request_id,
    v_permit.quote_run_id, v_permit.id, p_approval_reference, v_permit.scope_version, v_permit.scope_fingerprint,
    v_permit.notice_revision, p_admission_source, p_bucket_id, v_policy ->> 'policyRevision',
    case when p_admission_source = 'free_beta' then 'reserved' else 'unmetered' end)
  returning id into v_id;
  -- Beta allowlist: the request is marked unlimited so it never counts against the bucket.
  if v_unlimited then
    update public.quote_requests set free_quote_unlimited = true
      where id = p_quote_request_id and free_quote_unlimited is distinct from true;
  end if;
  return v_id;
end;
$$;

revoke all on function private.record_quote_access_admission(uuid,uuid,text,uuid) from public, anon, authenticated, service_role;
grant execute on function private.record_quote_access_admission(uuid,uuid,text,uuid) to postgres;

create or replace function private.finalize_free_quote_job(p_quote_request_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = pg_catalog as $$
declare
  v_request public.quote_requests%rowtype;
  v_row private.quote_access_admissions%rowtype;
  v_permit private.xometry_beta_dispatch_permits%rowtype;
  v_lane public.quote_request_lanes%rowtype;
  v_result public.vendor_quote_results%rowtype;
  v_offer public.vendor_quote_offers%rowtype;
  v_at timestamptz;
  v_reason text;
begin
  select * into v_request from public.quote_requests where id = p_quote_request_id for update;
  select * into v_row from private.quote_access_admissions where quote_request_id = p_quote_request_id for update;
  if v_row.id is null or v_row.state <> 'reserved' then
    return jsonb_build_object('state', v_row.state, 'reasonCode', 'unchanged', 'changed', false);
  end if;
  if v_request.id is null or v_request.organization_id <> v_row.organization_id
    or v_request.job_id <> v_row.job_id or v_request.requested_by <> v_row.actor_user_id then
    return jsonb_build_object('state', 'reserved', 'reasonCode', 'identity_indeterminate', 'changed', false);
  end if;
  if v_request.status = 'canceled' then return private.release_cancelled_free_quote_job(p_quote_request_id); end if;
  select * into v_permit from private.xometry_beta_dispatch_permits where id = v_row.permit_id;
  select * into v_lane from public.quote_request_lanes where id = v_permit.quote_request_lane_id;
  select * into v_result from public.vendor_quote_results where id = v_permit.vendor_quote_result_id;
  if v_permit.id is null or v_lane.id is null or v_result.id is null
    or v_permit.quote_request_id <> v_row.quote_request_id or v_permit.quote_run_id <> v_row.quote_run_id
    or v_permit.organization_id <> v_row.organization_id or v_permit.actor_user_id <> v_row.actor_user_id
    or v_permit.job_id <> v_row.job_id or v_permit.approval_reference <> v_row.approval_reference
    or v_permit.notice_revision <> v_row.notice_revision or v_permit.scope_version <> v_row.scope_version
    or v_permit.scope_fingerprint <> v_row.scope_fingerprint
    or v_lane.organization_id <> v_row.organization_id or v_lane.quote_request_id <> v_row.quote_request_id
    or v_lane.quote_run_id <> v_row.quote_run_id or v_lane.vendor_quote_result_id <> v_result.id
    or v_lane.scope_version <> v_row.scope_version or v_lane.scope_fingerprint <> v_row.scope_fingerprint
    or v_lane.part_id <> v_permit.part_id or v_lane.vendor <> v_permit.provider
    or v_lane.requested_quantity::text is distinct from (v_lane.scope_snapshot ->> 'quantity') -- OVD-987
    or v_result.quote_run_id <> v_row.quote_run_id or v_result.organization_id <> v_row.organization_id
    or v_result.part_id <> v_lane.part_id or v_result.vendor <> v_lane.vendor
    or v_result.requested_quantity <> v_lane.requested_quantity
    or not private.beta_dispatch_bundle_valid(v_permit.id)
    or not exists (select 1 from public.quote_runs where id = v_row.quote_run_id
      and quote_request_id = v_row.quote_request_id and organization_id = v_row.organization_id and job_id = v_row.job_id) then
    return jsonb_build_object('state', 'reserved', 'reasonCode', 'identity_indeterminate', 'changed', false);
  end if;
  if exists (select 1 from public.quote_request_lanes lane
    join public.vendor_quote_results result on result.id=lane.vendor_quote_result_id
    where lane.quote_request_id=v_row.quote_request_id and result.status in ('queued','running')) then
    return jsonb_build_object('state', 'reserved', 'reasonCode', 'in_flight', 'changed', false);
  end if;
  -- A worker task may still be 'running' while cleaning up a committed terminal
  -- result. The result status (queued/running vs terminal), not cleanup, is authority.
  if exists (select 1 from public.quote_request_lanes lane
    join public.vendor_quote_results result on result.id=lane.vendor_quote_result_id
    where lane.quote_request_id=v_row.quote_request_id and result.status not in
      ('failed','manual_review_pending','manual_vendor_followup','instant_quote_received','official_quote_received')) then
    return jsonb_build_object('state', 'reserved', 'reasonCode', 'outcome_indeterminate', 'changed', false);
  end if;
  v_at := clock_timestamp();
  if exists (select 1 from public.quote_request_lanes lane join public.vendor_quote_results result on result.id=lane.vendor_quote_result_id
    where lane.quote_request_id=v_row.quote_request_id and result.status in ('instant_quote_received','official_quote_received')) then
    select offer.* into v_offer from public.vendor_quote_offers offer
    join public.vendor_quote_results result on result.id=offer.vendor_quote_result_id
    join public.quote_request_lanes lane on lane.vendor_quote_result_id=result.id
    where lane.quote_request_id=v_row.quote_request_id
      and result.status in ('instant_quote_received','official_quote_received') and offer.organization_id = v_row.organization_id
      and offer.provenance_status in ('trusted_adapter', 'manual_verified') and offer.invalidated_at is null
      and (offer.unit_price_usd is not null or offer.total_price_usd is not null)
      and (offer.unit_price_usd is null or (offer.unit_price_usd::text not in ('NaN','Infinity','-Infinity') and offer.unit_price_usd >= 0))
      and (offer.total_price_usd is null or (offer.total_price_usd::text not in ('NaN','Infinity','-Infinity') and offer.total_price_usd >= 0))
      and offer.quoted_at is not null and isfinite(offer.quoted_at) and offer.quoted_at <= v_at
      and offer.valid_until is not null and isfinite(offer.valid_until)
      and offer.valid_until >= offer.quoted_at and offer.valid_until >= v_at
      and exists (select 1 from private.quote_lane_candidates(v_row.job_id, array[lane.vendor]::public.vendor_name[]) candidate
        where candidate.organization_id = v_row.organization_id and candidate.part_id = lane.part_id
          and candidate.vendor = lane.vendor and candidate.requested_quantity = lane.requested_quantity
          and candidate.scope_version = lane.scope_version and candidate.scope_fingerprint = lane.scope_fingerprint)
    order by offer.valid_until desc, offer.id limit 1;
  end if;
  if v_offer.id is not null then
    select * into strict v_result from public.vendor_quote_results where id=v_offer.vendor_quote_result_id;
    update private.quote_access_admissions set state = 'consumed', terminal_at = v_at, outcome_reason = 'usable_quote',
      qualifying_offer_id = v_offer.id,
      qualifying_evidence = jsonb_build_object('schema', 'free-quote-completion.v1', 'offerId', v_offer.id,
        'resultId', v_result.id, 'scopeFingerprint', v_row.scope_fingerprint, 'observedAt', v_at,
        'quotedAt', v_offer.quoted_at, 'validUntil', v_offer.valid_until, 'provenance', v_offer.provenance_status,
        'unitPriceUsd', v_offer.unit_price_usd, 'totalPriceUsd', v_offer.total_price_usd, 'outcome', 'complete')
    where id = v_row.id;
    return jsonb_build_object('state', 'consumed', 'reasonCode', 'usable_quote', 'changed', true);
  end if;
  v_reason := case when v_result.status in ('failed','manual_review_pending','manual_vendor_followup') then 'failed' else 'no_usable_offer' end;
  update private.quote_access_admissions set state = 'released', terminal_at = v_at, outcome_reason = v_reason where id = v_row.id;
  return jsonb_build_object('state', 'released', 'reasonCode', v_reason, 'changed', true);
end;
$$;

revoke all on function private.finalize_free_quote_job(uuid) from public, anon, authenticated, service_role;
grant execute on function private.finalize_free_quote_job(uuid) to postgres;

create or replace function public.api_reconcile_terminal_free_quote_tasks(
  p_after_admission_id uuid default null,
  p_limit integer default 100
) returns jsonb
language plpgsql volatile security definer set search_path = pg_catalog as $$
declare
  v_candidate record;
  v_receipt private.quote_access_admissions%rowtype;
  v_permit private.xometry_beta_dispatch_permits%rowtype;
  v_root private.xometry_beta_dispatch_permits%rowtype;
  v_result public.vendor_quote_results%rowtype;
  v_request public.quote_requests%rowtype;
  v_task public.work_queue%rowtype;
  v_lane public.quote_request_lanes%rowtype;
  v_settlement jsonb;
  v_scanned integer := 0;
  v_reconciled integer := 0;
  v_indeterminate integer := 0;
  v_deferred integer := 0;
  v_last uuid;
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'free_quote_reconciliation_limit_invalid';
  end if;
  if current_setting('transaction_isolation') is distinct from 'read committed' then
    raise exception 'free_quote_reconciliation_requires_read_committed';
  end if;
  for v_candidate in
    select admission.id, coalesce(permit.id,admission.permit_id) as permit_id, admission.quote_request_id
    from (
      select id,permit_id,quote_request_id from private.quote_access_admissions
      where admission_source='free_beta' and state='reserved'
        and (p_after_admission_id is null or id>p_after_admission_id)
      order by id limit p_limit
    ) admission
    left join private.xometry_beta_dispatch_permits permit
      on permit.id=admission.permit_id or permit.parent_permit_id=admission.permit_id
    order by admission.id, permit.id
  loop
    if v_candidate.id is distinct from v_last then v_scanned := v_scanned + 1; end if;
    v_last := v_candidate.id;
    select * into v_permit from private.xometry_beta_dispatch_permits where id = v_candidate.permit_id;
    if v_permit.id is null then
      v_indeterminate := v_indeterminate + 1; continue;
    end if;
    select * into v_root from private.xometry_beta_dispatch_permits
      where id=coalesce(v_permit.parent_permit_id,v_permit.id);
    if v_root.id is null or not private.beta_dispatch_bundle_valid(v_root.id) then
      v_indeterminate := v_indeterminate + 1; continue;
    end if;
    -- Each statement gets a fresh READ COMMITTED snapshot. SKIP LOCKED avoids
    -- waiting behind active canonical writers or cancellation, including when
    -- this bounded batch already holds earlier candidates' locks.
    select * into v_result from public.vendor_quote_results
      where id = v_permit.vendor_quote_result_id for update skip locked;
    if v_result.id is null then
      if exists (select 1 from public.vendor_quote_results where id = v_permit.vendor_quote_result_id) then
        v_deferred := v_deferred + 1;
      else v_indeterminate := v_indeterminate + 1; end if;
      continue;
    end if;
    select * into v_request from public.quote_requests
      where id = v_candidate.quote_request_id for update skip locked;
    if v_request.id is null then
      if exists (select 1 from public.quote_requests where id = v_candidate.quote_request_id) then
        v_deferred := v_deferred + 1;
      else v_indeterminate := v_indeterminate + 1; end if;
      continue;
    end if;
    select * into v_task from public.work_queue
      where id = v_permit.work_queue_task_id for update skip locked;
    if v_task.id is null then
      if exists (select 1 from public.work_queue where id = v_permit.work_queue_task_id) then
        v_deferred := v_deferred + 1;
      else v_indeterminate := v_indeterminate + 1; end if;
      continue;
    end if;
    select * into v_receipt from private.quote_access_admissions where id = v_candidate.id;
    if v_receipt.state is distinct from 'reserved' then continue; end if;
    select * into v_lane from public.quote_request_lanes where id = v_permit.quote_request_lane_id;
    -- Resolve IDs from the immutable permit. Never trust work_queue payload IDs.
    if v_lane.id is null
      or v_receipt.admission_source is distinct from 'free_beta'
      or v_receipt.permit_id is distinct from v_root.id
      or v_receipt.quote_request_id is distinct from v_request.id or v_permit.quote_request_id is distinct from v_request.id
      or v_receipt.quote_run_id is distinct from v_permit.quote_run_id or v_receipt.job_id is distinct from v_permit.job_id
      or v_receipt.organization_id is distinct from v_permit.organization_id or v_receipt.actor_user_id is distinct from v_permit.actor_user_id
      or v_receipt.approval_reference is distinct from v_permit.approval_reference
      or v_receipt.notice_revision is distinct from v_permit.notice_revision
      or v_receipt.scope_version is distinct from v_root.scope_version or v_receipt.scope_fingerprint is distinct from v_root.scope_fingerprint
      or v_request.organization_id is distinct from v_receipt.organization_id or v_request.job_id is distinct from v_receipt.job_id
      or v_request.requested_by is distinct from v_receipt.actor_user_id
      or v_result.organization_id is distinct from v_receipt.organization_id or v_result.quote_run_id is distinct from v_receipt.quote_run_id
      or v_result.part_id is distinct from v_permit.part_id or v_result.vendor is distinct from v_permit.provider
      or v_result.requested_quantity is distinct from v_lane.requested_quantity -- OVD-987
      or v_task.task_type is distinct from 'run_vendor_quote' or v_task.organization_id is distinct from v_receipt.organization_id
      or v_task.job_id is distinct from v_receipt.job_id or v_task.part_id is distinct from v_permit.part_id
      or v_task.quote_run_id is distinct from v_receipt.quote_run_id
      or v_lane.organization_id is distinct from v_receipt.organization_id or v_lane.quote_request_id is distinct from v_request.id
      or v_lane.quote_run_id is distinct from v_receipt.quote_run_id or v_lane.vendor_quote_result_id is distinct from v_result.id
      or v_lane.part_id is distinct from v_permit.part_id or v_lane.vendor is distinct from v_permit.provider
      or v_lane.requested_quantity::text is distinct from (v_lane.scope_snapshot ->> 'quantity') -- OVD-987
      or v_lane.scope_version is distinct from v_permit.scope_version or v_lane.scope_fingerprint is distinct from v_permit.scope_fingerprint
      or not private.beta_dispatch_bundle_valid(v_root.id)
      or not exists (select 1 from public.quote_runs where id = v_receipt.quote_run_id
        and quote_request_id = v_request.id and job_id = v_receipt.job_id and organization_id = v_receipt.organization_id)
      or not exists (select 1 from public.jobs where id = v_receipt.job_id and organization_id = v_receipt.organization_id)
    then
      v_indeterminate := v_indeterminate + 1; continue;
    end if;
    -- A re-claimed/retried task has a new active state or lease. It is not a
    -- terminal failure, even if an earlier scan observed one. Never touch it.
    if v_task.status not in ('failed','cancelled') or v_task.locked_at is not null or v_task.locked_by is not null then
      v_deferred := v_deferred + 1; continue;
    end if;
    if v_request.status = 'canceled' then
      v_settlement := private.release_cancelled_free_quote_job(v_request.id);
    elsif v_result.status in ('queued','running') then
      if v_request.status not in ('queued','requesting') then
        v_indeterminate := v_indeterminate + 1; continue;
      end if;
      update public.vendor_quote_results set status = 'failed' where id = v_result.id;
      -- Existing result fence/reducer and finalizer remain authoritative.
      -- Explicit settlement also covers initially deferred constraint timing.
      v_settlement := private.finalize_free_quote_job(v_request.id);
    else
      -- Preserve canonical success and consume only an existing usable offer;
      -- never replace it with a failure because queue cleanup failed afterward.
      v_settlement := private.finalize_free_quote_job(v_request.id);
    end if;
    if v_settlement ->> 'state' in ('released','consumed') then
      v_reconciled := v_reconciled + 1;
    else
      v_indeterminate := v_indeterminate + 1;
    end if;
  end loop;
  return jsonb_build_object('scanned',v_scanned,'reconciled',v_reconciled,
    'indeterminate',v_indeterminate,'deferred',v_deferred,
    'nextCursor',case when v_scanned = p_limit then v_last else null end);
end;
$$;

revoke all on function public.api_reconcile_terminal_free_quote_tasks(uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.api_reconcile_terminal_free_quote_tasks(uuid,integer) to service_role;

create or replace function private.beta_dispatch_bundle_valid(p_root_permit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select coalesce((
    select root.provider='xometry' and root.parent_permit_id is null
      and (select count(*) from public.quote_request_lanes where quote_request_id=root.quote_request_id) between 1 and 4
      and (select count(*) from private.xometry_beta_dispatch_permits where quote_request_id=root.quote_request_id)
        = (select count(*) from public.quote_request_lanes where quote_request_id=root.quote_request_id)
      and not exists (
        select 1 from public.quote_request_lanes lane
        left join private.xometry_beta_dispatch_permits permit on permit.quote_request_lane_id=lane.id
        left join public.vendor_quote_results result on result.id=lane.vendor_quote_result_id
        left join public.work_queue task on task.id=permit.work_queue_task_id
        where lane.quote_request_id=root.quote_request_id and (
          permit.id is null or result.id is null or task.id is null
          or permit.organization_id is distinct from root.organization_id
          or permit.job_id is distinct from root.job_id or permit.part_id is distinct from root.part_id
          or permit.quote_request_id is distinct from root.quote_request_id
          or permit.quote_run_id is distinct from root.quote_run_id
          or permit.actor_user_id is distinct from root.actor_user_id
          or permit.notice_revision is distinct from root.notice_revision
          or permit.approval_reference is distinct from root.approval_reference
          or permit.declared_model_units is distinct from root.declared_model_units
          or permit.confirmed_vendors is distinct from root.confirmed_vendors
          or (permit.id<>root.id and (permit.parent_permit_id is distinct from root.id
            or coalesce(permit.provider=any(root.confirmed_vendors),false) is not true))
          or lane.organization_id is distinct from permit.organization_id
          or lane.quote_run_id is distinct from permit.quote_run_id
          or lane.part_id is distinct from permit.part_id or lane.vendor is distinct from permit.provider
          or lane.vendor_quote_result_id is distinct from permit.vendor_quote_result_id
          or lane.scope_version is distinct from permit.scope_version
          or lane.scope_fingerprint is distinct from permit.scope_fingerprint
          or lane.requested_quantity::text is distinct from (lane.scope_snapshot ->> 'quantity')
          or (lane.scope_snapshot - 'vendor') is distinct from (root_lane.scope_snapshot - 'vendor')
          or result.organization_id is distinct from root.organization_id
          or result.quote_run_id is distinct from root.quote_run_id
          or result.part_id is distinct from lane.part_id or result.vendor is distinct from lane.vendor
          or result.requested_quantity is distinct from lane.requested_quantity
          or task.organization_id is distinct from root.organization_id or task.job_id is distinct from root.job_id
          or task.part_id is distinct from lane.part_id or task.quote_run_id is distinct from root.quote_run_id
          or task.task_type is distinct from 'run_vendor_quote'
        )
      )
    from private.xometry_beta_dispatch_permits root
    join public.quote_request_lanes root_lane on root_lane.id=root.quote_request_lane_id
    where root.id=p_root_permit_id
  ), false);
$$;

revoke all on function private.beta_dispatch_bundle_valid(uuid) from public, anon, authenticated, service_role;
grant execute on function private.beta_dispatch_bundle_valid(uuid) to postgres;

