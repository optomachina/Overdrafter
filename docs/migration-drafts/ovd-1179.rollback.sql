-- OVD-1179 reverse, approved migration window only, as one transaction.
-- Deploy old client first. Restore pre-1179 request/preflight and OVD-1163 scope.
-- Retain all permits, columns, constraints and private helpers for audit.
-- Drain/cancel every multi-vendor beta request before rollback; the guard below
-- refuses active bundles so no reservation is stranded by the older finalizer.
-- Disable the new overload by revoking authenticated EXECUTE; helpers stay owner-only.
-- Restore the prior preference RPCs; retain preference serialization triggers.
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

-- Wait for uncommitted requests before taking the quiescence snapshot.
select pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtextextended('beta-vendor-dispatch-lifecycle', 0)
);

do $ovd1179_rollback_quiescence$
begin
  if exists (select 1 from private.xometry_beta_dispatch_permits permit
    join public.quote_requests request on request.id=permit.quote_request_id
    where permit.parent_permit_id is not null and request.status in ('queued','requesting'))
    or exists (select 1 from private.quote_access_admissions admission
      join private.xometry_beta_dispatch_permits permit on permit.parent_permit_id=admission.permit_id
      where admission.state='reserved') then
    raise exception 'OVD-1179 rollback refused: drain or cancel multi-vendor beta requests first' using errcode='55000';
  end if;
end;
$ovd1179_rollback_quiescence$;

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
  if v_effective_vendors is distinct from array['xometry']::public.vendor_name[] then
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
begin
  perform public.require_verified_auth();
  v_capacity := private.lock_free_quote_capacity(p_job_id);
  select organization_id into strict v_organization_id from public.jobs where id=p_job_id;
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
    and permit.approval_reference = p_approval_reference;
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
      'status', 'queued'
    );
  end if;

  v_access := private.resolve_quote_access(p_job_id,auth.uid());
  if v_access ->> 'state' is distinct from 'eligible' then
    raise exception '%', coalesce(v_access ->> 'reasonCode','free_policy_unavailable');
  end if;
  if v_access ->> 'source' = 'free_beta' and v_capacity ->> 'bucketId' is null then
    raise exception 'free_policy_unavailable';
  end if;

  v_result := private.request_scoped_automatic_quote_impl(
    p_job_id,
    array['xometry']::public.vendor_name[]
  );
  if coalesce((v_result ->> 'accepted')::boolean, false) is not true
    or coalesce((v_result ->> 'created')::boolean, false) is not true then
    raise exception 'xometry_beta_new_lane_required';
  end if;

  select lane.* into strict v_lane
  from public.quote_request_lanes lane
  where lane.quote_request_id = (v_result ->> 'quoteRequestId')::uuid;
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
    authority_to_share, non_export_controlled, quote_only
  ) values (
    v_permit_id, (v_scope ->> 'organizationId')::uuid, p_job_id,
    (v_scope ->> 'partId')::uuid, v_lane.quote_request_id, v_lane.quote_run_id,
    v_result_row.id, v_lane.id, v_task.id, auth.uid(), p_policy_revision,
    p_approval_reference, 'xometry', v_lane.scope_version,
    v_lane.scope_fingerprint, p_declared_model_units,
    p_authority_to_share, p_non_export_controlled, p_quote_only
  );

  if v_grant_id is not null then
    perform private.consume_xometry_beta_quantity_grant(
      v_grant_id, v_permit_id, p_approval_reference, v_lane.quote_request_id
    );
  end if;

  perform private.record_quote_access_admission(
    v_lane.quote_request_id, p_approval_reference, v_access ->> 'source',
    case when v_access ->> 'source' = 'free_beta' then (v_capacity ->> 'bucketId')::uuid else null end
  );

  update public.work_queue
  set payload = payload || pg_catalog.jsonb_build_object(
    'xometryBetaDispatchPermitId', v_permit_id,
    'xometryBetaEnvelopeRevision', 'xometry-controlled-beta-envelope.v1',
    'quoteLaneScopeFingerprint', v_lane.scope_fingerprint
  )
  where id = v_task.id;

  return v_result || pg_catalog.jsonb_build_object(
    'permitId', v_permit_id,
    'scopeFingerprint', v_lane.scope_fingerprint,
    'declaredModelUnits', p_declared_model_units,
    'envelopeRevision', 'xometry-controlled-beta-envelope.v1'
  );
end;
$$;

revoke all on function public.api_request_xometry_beta_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean) from public, anon, authenticated, service_role;
grant execute on function public.api_request_xometry_beta_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean) to authenticated;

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
  v_provider constant public.vendor_name := 'xometry';
  v_envelope_revision constant text := 'xometry-controlled-beta-envelope.v1';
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
begin
  if p_work_queue_task_id is null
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

  v_admission := private.validate_quote_access_admission(v_permit.quote_request_id,v_permit.id);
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
        v_permit.id,
        v_permit.scope_fingerprint,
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
  if v_effective_vendors <> array[v_provider]::public.vendor_name[] then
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

  return pg_catalog.jsonb_build_object(
    v_authorized_key, true,
    v_reason_key, null,
    'permitId', v_permit.id,
    'provider', v_provider,
    'scopeFingerprint', v_permit.scope_fingerprint,
    'envelopeRevision', v_envelope_revision,
    'nonExportControlled', true
  );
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
    where quote_request_id = p_quote_request_id and approval_reference = p_approval_reference;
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
  ) or (select count(*) from public.quote_request_lanes where quote_request_id = p_quote_request_id) <> 1 then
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
    or (select count(*) from public.quote_request_lanes where quote_request_id = v_row.quote_request_id) <> 1
    or not exists (select 1 from public.quote_runs where id = v_row.quote_run_id
      and quote_request_id = v_row.quote_request_id and organization_id = v_row.organization_id and job_id = v_row.job_id) then
    return jsonb_build_object('state', 'reserved', 'reasonCode', 'identity_indeterminate', 'changed', false);
  end if;
  if v_result.status in ('queued', 'running') then
    return jsonb_build_object('state', 'reserved', 'reasonCode', 'in_flight', 'changed', false);
  end if;
  -- A worker task may still be 'running' while cleaning up a committed terminal
  -- result. The result status (queued/running vs terminal), not cleanup, is authority.
  if v_result.status not in ('failed', 'manual_review_pending', 'manual_vendor_followup',
    'instant_quote_received', 'official_quote_received') then
    return jsonb_build_object('state', 'reserved', 'reasonCode', 'outcome_indeterminate', 'changed', false);
  end if;
  v_at := clock_timestamp();
  if v_result.status in ('instant_quote_received', 'official_quote_received') then
    select offer.* into v_offer from public.vendor_quote_offers offer
    where offer.vendor_quote_result_id = v_result.id and offer.organization_id = v_row.organization_id
      and offer.provenance_status in ('trusted_adapter', 'manual_verified') and offer.invalidated_at is null
      and (offer.unit_price_usd is not null or offer.total_price_usd is not null)
      and (offer.unit_price_usd is null or (offer.unit_price_usd::text not in ('NaN','Infinity','-Infinity') and offer.unit_price_usd >= 0))
      and (offer.total_price_usd is null or (offer.total_price_usd::text not in ('NaN','Infinity','-Infinity') and offer.total_price_usd >= 0))
      and offer.quoted_at is not null and isfinite(offer.quoted_at) and offer.quoted_at <= v_at
      and offer.valid_until is not null and isfinite(offer.valid_until)
      and offer.valid_until >= offer.quoted_at and offer.valid_until >= v_at
      and exists (select 1 from private.quote_lane_candidates(v_row.job_id, array['xometry']::public.vendor_name[]) candidate
        where candidate.organization_id = v_row.organization_id and candidate.part_id = v_lane.part_id
          and candidate.vendor = v_lane.vendor and candidate.requested_quantity = v_lane.requested_quantity
          and candidate.scope_version = v_row.scope_version and candidate.scope_fingerprint = v_row.scope_fingerprint)
    order by offer.valid_until desc, offer.id limit 1;
  end if;
  if v_offer.id is not null then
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
    select admission.id, admission.permit_id, admission.quote_request_id
    from private.quote_access_admissions admission
    where admission.admission_source = 'free_beta' and admission.state = 'reserved'
      and (p_after_admission_id is null or admission.id > p_after_admission_id)
    order by admission.id limit p_limit
  loop
    v_scanned := v_scanned + 1;
    v_last := v_candidate.id;
    select * into v_permit from private.xometry_beta_dispatch_permits where id = v_candidate.permit_id;
    if v_permit.id is null then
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
      or v_receipt.permit_id is distinct from v_permit.id
      or v_receipt.quote_request_id is distinct from v_request.id or v_permit.quote_request_id is distinct from v_request.id
      or v_receipt.quote_run_id is distinct from v_permit.quote_run_id or v_receipt.job_id is distinct from v_permit.job_id
      or v_receipt.organization_id is distinct from v_permit.organization_id or v_receipt.actor_user_id is distinct from v_permit.actor_user_id
      or v_receipt.approval_reference is distinct from v_permit.approval_reference
      or v_receipt.notice_revision is distinct from v_permit.notice_revision
      or v_receipt.scope_version is distinct from v_permit.scope_version or v_receipt.scope_fingerprint is distinct from v_permit.scope_fingerprint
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
      or v_lane.scope_version is distinct from v_receipt.scope_version or v_lane.scope_fingerprint is distinct from v_receipt.scope_fingerprint
      or (select count(*) from public.quote_request_lanes where quote_request_id = v_request.id) is distinct from 1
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


revoke all on function public.api_request_xometry_beta_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean,public.vendor_name[]) from public, anon, authenticated, service_role;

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
