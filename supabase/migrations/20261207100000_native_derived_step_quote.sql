-- Native-derived STEP quoting.
--
-- A native SolidWorks part keeps parts.cad_file_id on the native SLDPRT (the
-- UI, assembly references and conversion panels depend on that), while the
-- conversion worker stores the STEP it produced as a derived job_files row
-- (derived_from_job_file_id = the native file). Quote dispatch only accepts a
-- STEP with a verified hash, so converted parts were refused with
-- xometry_beta_trusted_step_required.
--
-- This migration:
--   1. adds private.quote_cad_file_id(part): the file the quote and dispatch
--      path should use. For a native CAD part with a successfully derived STEP
--      it is that STEP; otherwise it is parts.cad_file_id, unchanged. The
--      worker reads the database's choice through
--      public.api_worker_quote_cad_file_id (service_role only) instead of
--      recomputing it.
--   2. makes native_conversion_complete record the converter-reported SHA-256
--      as the derived STEP's trusted hash, and backfills it for already
--      completed conversions. The converter is trusted for that value: the
--      backfill copies the stored content hash of derived rows as the
--      converter reported it, and nothing re-hashes the stored bytes here.
--      The hash is re-checked later, against the bytes the worker stages, by
--      api_register_trusted_file_hash, the clean-scan recorder and dispatch
--      authorization.
--   3. points the quote-lane scope snapshot, both dispatch resolvers, lane
--      registration and the worker authorization re-check at that file.
--   4. keeps export control fail-closed: the export scan gate evaluates the
--      same file, so a derived STEP still needs a clean step_header scan bound
--      to its id, job and hash before a quote can leave the platform, and the
--      clean-scan recorder accepts that file. The scan state shown on the part
--      page (private.job_export_scan_state) and the owner's requeue
--      (private.queue_export_marking_rescans) cover that same file, so a
--      derived STEP that is not scanned yet reads as missing and can be
--      requeued. Nothing in this migration writes a scan row; until the worker
--      records one, such parts are refused with export_scan_missing.
--
-- Each changed function is restated whole (create or replace) so the latest
-- body of every one lives in a migration file; the guard below refuses to run
-- over a body a later migration changed. Signatures, grants and ownership are
-- unchanged (each security definer function repeats its current revoke and
-- grant lines). No data is deleted. Rollback: supabase/rollbacks/20261207100000_native_derived_step_quote.rollback.sql
set local lock_timeout = '5s';

-- Each function this migration restates must still hold the body it was written
-- against (or this migration's own body, so a re-run is harmless).
do $native_derived_step_guard$
declare
  v_expected record;
  v_md5 text;
begin
  for v_expected in
    select * from (values
      ('public.native_conversion_complete(uuid,text,text,text,bigint,text,jsonb)', '2172b182892062c0d8f4f0511bcbeb58', '46e56a0922dafd3ab253873ec426bf5c'),
      ('private.build_quote_lane_scope_snapshot(uuid,public.vendor_name,integer)', '7bba5484b3152a1c76ade8c03fb0e68d', '4da2c9ca6d425dd08c1e7740cbdd6f07'),
      ('private.resolve_xometry_beta_dispatch_scope_with_access(uuid,text,uuid)', '4fd2484f5bfe9b524f5916b7e99ec88e', '92c9d6ffa705efbb2f703f83267c708f'),
      ('private.resolve_provider_dispatch_scope(uuid,public.vendor_name,text)', '76d439c044e929c378dda9979ff4a544', '7e767a71ab733a9454f5decb2f4f62ef'),
      ('public.api_register_quote_request_lane(uuid,jsonb)', 'a6f07215914c1d595d29a295be2303e7', '425ececf67cb4a752ab1a552fdb65844'),
      ('public.api_authorize_provider_worker_dispatch(uuid,uuid,jsonb,text,timestamptz)', '254e6ce84f67dae43d9664adf4b85673', '3ad07612834580a009b8b695f5e57321'),
      ('private.export_control_scan_denial(uuid,uuid)', '9bbdbbd516d6cf5dd1c662b9e19aae08', '2d09f94e99bab7cbad823fd9c769553a'),
      ('public.api_record_export_control_clean_scan(uuid,uuid,uuid,text,text)', 'cbe98f885fa2851b263b76a2e22c9071', 'a3ae52b3cef0b4d05c257073ee21fbd9'),
      ('private.job_export_scan_state(uuid)', 'd071f97f06142efe0ffa86ac73fa3d4a', 'abe0d912ad893b3767d4b818702d7f42'),
      ('private.queue_export_marking_rescans(uuid)', '4a0493fc7bc8c74152a0051ac6fbe889', '99e7ebbe734cedfa6065ef4edabd0c51')
    ) as expected(signature, md5_a, md5_b)
  loop
    select pg_catalog.md5(p.prosrc) into v_md5
    from pg_catalog.pg_proc p
    where p.oid = pg_catalog.to_regprocedure(v_expected.signature);
    if v_md5 is null or v_md5 not in (v_expected.md5_a, v_expected.md5_b) then
      raise exception 'native-derived STEP migration refused: % has an unexpected body: rebase this migration onto it (md5 %)',
        v_expected.signature, coalesce(v_md5, 'missing')
        using errcode = '55000';
    end if;
  end loop;
end;
$native_derived_step_guard$;

create or replace function private.quote_cad_file_id(p_part_id uuid)
returns uuid
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (
      select derived.id
      from public.parts part
      join public.job_files native on native.id = part.cad_file_id
      join public.job_files derived on derived.derived_from_job_file_id = native.id
      join public.native_cad_conversions conversion on conversion.output_job_file_id = derived.id
      where part.id = p_part_id
        and pg_catalog.lower(native.original_name) ~ '\.(sldprt|sldasm)$'
        and derived.file_kind = 'cad'
        and derived.job_id = native.job_id
        and derived.organization_id = native.organization_id
        and pg_catalog.lower(derived.original_name) ~ '\.(step|stp)$'
        and conversion.status = 'succeeded'
        and conversion.source_job_file_id = native.id
      order by derived.created_at desc, derived.id desc
      limit 1
    ),
    (select part.cad_file_id from public.parts part where part.id = p_part_id)
  );
$$;
revoke all on function private.quote_cad_file_id(uuid) from public, anon, authenticated;
grant execute on function private.quote_cad_file_id(uuid) to service_role;

create or replace function public.api_worker_quote_cad_file_id(p_part_id uuid)
returns uuid
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select private.quote_cad_file_id(p_part_id);
$$;
revoke all on function public.api_worker_quote_cad_file_id(uuid) from public, anon, authenticated;
grant execute on function public.api_worker_quote_cad_file_id(uuid) to service_role;

-- 2. converter-reported hash becomes the derived STEP's trusted hash
-- native_conversion_complete now sets trusted_content_sha256 from the
-- converter-reported p_step_sha256 before anyone hashes the stored bytes. That
-- trust comes from the service-role converter (the function is service_role
-- only). The backfill below applies the same trust to conversions completed
-- earlier: it copies the converter-reported content_sha256 of derived rows,
-- it does not re-hash stored bytes. The hash is re-checked against the staged
-- bytes by api_register_trusted_file_hash, by the clean-scan recorder
-- (api_record_export_control_clean_scan) and by dispatch authorization.

-- public.native_conversion_complete
create or replace function public.native_conversion_complete(p_id uuid, p_worker text, p_step_path text, p_step_sha256 text, p_step_bytes bigint, p_sw_version text, p_missing jsonb) returns uuid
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
    storage_bucket, storage_path, content_sha256, trusted_content_sha256, size_bytes, derived_from_job_file_id)
  values (v_source.job_id, v_source.organization_id, v_source.uploaded_by, 'cad',
    regexp_replace(v_source.original_name, '\.[^.]+$', '') || '.step', v_source.normalized_name,
    v_source.storage_bucket, p_step_path, p_step_sha256, p_step_sha256, p_step_bytes, v_source.id)
  returning id into v_file_id;
  update public.native_cad_conversions set status = 'succeeded', output_step_path = p_step_path,
    output_job_file_id = v_file_id, sw_version = p_sw_version, missing_references = p_missing,
    error = null, claimed_by = null, lease_expires_at = null where id = p_id;
  return v_file_id;
end;
$$;
revoke all on function public.native_conversion_complete(uuid, text, text, text, bigint, text, jsonb) from public, anon, authenticated;
grant execute on function public.native_conversion_complete(uuid, text, text, text, bigint, text, jsonb) to service_role;

update public.job_files derived
set trusted_content_sha256 = derived.content_sha256
from public.native_cad_conversions conversion
where conversion.output_job_file_id = derived.id
  and conversion.status = 'succeeded'
  and derived.derived_from_job_file_id is not null
  and derived.trusted_content_sha256 is null
  and derived.content_sha256 ~ '^[0-9a-f]{64}$';

-- 3. dispatch path uses the quote CAD file
-- private.build_quote_lane_scope_snapshot
create or replace function private.build_quote_lane_scope_snapshot(
  p_part_id uuid,
  p_vendor public.vendor_name,
  p_requested_quantity integer
)
returns jsonb
language sql stable security definer
set search_path = pg_catalog
as $$
  select pg_catalog.jsonb_build_object(
      'schema', 'quote-lane-scope.v1',
      'vendor', p_vendor,
      'quantity', p_requested_quantity,
      'part', pg_catalog.jsonb_build_object(
        'id', part.id,
        'cad', case when cad_file.id is null then null else pg_catalog.jsonb_build_object(
          'fileId', cad_file.id,
          'sha256', cad_file.trusted_content_sha256,
          'name', cad_file.original_name,
          'mimeType', cad_file.mime_type,
          'sizeBytes', cad_file.size_bytes
        ) end,
        'drawing', case when drawing_file.id is null then null else pg_catalog.jsonb_build_object(
          'fileId', drawing_file.id,
          'sha256', drawing_file.trusted_content_sha256,
          'name', drawing_file.original_name,
          'mimeType', drawing_file.mime_type,
          'sizeBytes', drawing_file.size_bytes
        ) end
      ),
      'requirements', pg_catalog.jsonb_build_object(
        'id', requirement.id,
        'capturedAt', requirement.updated_at,
        'description', requirement.description,
        'partNumber', requirement.part_number,
        'revision', requirement.revision,
        'material', requirement.material,
        'finish', requirement.finish,
        'tightestToleranceInch', requirement.tightest_tolerance_inch,
        'requestedDeliveryDate', private.current_confirmed_part_deadline(part.id),
        'specification', private.sourcing_scope_specification(requirement.spec_snapshot)
      )
    ) || case when private.current_confirmed_sourcing_address(part.organization_id) is null
      then '{}'::jsonb
      else pg_catalog.jsonb_build_object(
        'destination', private.current_confirmed_sourcing_address(part.organization_id)
      ) end
  from public.parts part
  join public.approved_part_requirements requirement on requirement.part_id = part.id
  left join public.job_files cad_file on cad_file.id = private.quote_cad_file_id(part.id)
  left join public.job_files drawing_file on drawing_file.id = part.drawing_file_id
  where part.id = p_part_id;
$$;
revoke all on function private.build_quote_lane_scope_snapshot(uuid,public.vendor_name,integer) from public, anon, authenticated, service_role;
grant execute on function private.build_quote_lane_scope_snapshot(uuid,public.vendor_name,integer) to postgres;

-- private.resolve_xometry_beta_dispatch_scope_with_access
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
  where file_row.id = private.quote_cad_file_id(v_part.id);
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
revoke all on function private.resolve_xometry_beta_dispatch_scope_with_access(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function private.resolve_xometry_beta_dispatch_scope_with_access(uuid, text, uuid) to postgres;

-- private.resolve_provider_dispatch_scope
create or replace function private.resolve_provider_dispatch_scope(
  p_job_id uuid,
  p_provider public.vendor_name,
  p_declared_model_units text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_job public.jobs%rowtype;
  v_part public.parts%rowtype;
  v_requirement public.approved_part_requirements%rowtype;
  v_cad public.job_files%rowtype;
  v_drawing public.job_files%rowtype;
  v_admission record;
  v_review private.provider_dispatch_envelope_reviews%rowtype;
  v_beta_state jsonb;
  v_notice jsonb;
  v_access jsonb;
  v_rollout private.commercial_rollout_controls%rowtype;
  v_candidate record;
  v_special jsonb;
  v_process text;
  v_extension text;
begin
  perform public.require_verified_auth();

  if p_provider is null then
    raise exception 'provider_dispatch_provider_unknown';
  end if;
  if p_provider = 'xometry'::public.vendor_name then
    raise exception 'provider_dispatch_specialized_path_required';
  end if;

  select job_row.* into v_job from public.jobs job_row where job_row.id = p_job_id;
  if v_job.id is null then
    raise exception 'Job % not found.', p_job_id;
  end if;
  if not public.user_can_edit_job(v_job.id) then
    raise exception 'You do not have permission to request quotes for job %.', p_job_id;
  end if;
  if p_declared_model_units is null
    or p_declared_model_units not in ('inch', 'millimeter') then
    raise exception 'Declared model units must be inch or millimeter.';
  end if;

  select job_row.* into strict v_job from public.jobs job_row where job_row.id = p_job_id;

  select admission.* into v_admission
  from private.resolve_quote_provider_admission_policy(p_provider::text) admission;
  if v_admission.policy_present is not true then
    raise exception 'provider_dispatch_admission_evidence_missing';
  end if;
  if v_admission.reason_code = 'policy_expired' then
    raise exception 'provider_dispatch_admission_expired';
  end if;
  if v_admission.generically_dispatchable is not true then
    raise exception 'provider_dispatch_admission_disabled';
  end if;

  select review.* into v_review
  from private.provider_dispatch_envelope_reviews review
  where review.provider = p_provider
    and review.withdrawn_at is null;
  if v_review.id is null then
    raise exception 'provider_dispatch_provider_envelope_unknown';
  end if;

  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('founding-beta:' || v_job.organization_id::text, 0)
  );
  v_notice := private.current_founding_beta_notice();
  v_beta_state := private.resolve_founding_beta_access_state(v_job.organization_id, auth.uid());
  if v_beta_state ->> 'state' is distinct from 'eligible' then
    raise exception 'provider_dispatch_beta_access_required';
  end if;

  -- The free-beta meter is bound to the Xometry permit table, so the generic
  -- path admits only commercial entitlement. This also takes the shared
  -- automatic-quote rollout lock.
  v_access := private.resolve_quote_access(p_job_id, auth.uid());
  if v_access ->> 'state' is distinct from 'eligible' then
    raise exception '%', 'provider_dispatch_' || coalesce(v_access ->> 'reasonCode', 'quote_access_unavailable');
  end if;
  if v_access ->> 'source' is distinct from 'commercial_entitlement' then
    raise exception 'provider_dispatch_commercial_entitlement_required';
  end if;

  select control.* into v_rollout
  from private.commercial_rollout_controls control
  where control.capability = 'automatic_quote_collection';
  if v_rollout.enabled is not true then
    raise exception 'provider_dispatch_rollout_disabled';
  end if;

  if not exists (
    select 1 from public.org_vendor_configs config
    where config.organization_id = v_job.organization_id
  ) then
    raise exception 'provider_dispatch_explicit_vendor_config_required';
  end if;
  if coalesce(
    p_provider = any(public.get_enabled_client_quote_vendors(
      v_job.organization_id, v_job.project_id, v_job.id
    )),
    false
  ) is not true then
    raise exception 'provider_dispatch_provider_not_enabled';
  end if;

  if private.current_confirmed_sourcing_address(v_job.organization_id) is null then
    raise exception 'provider_dispatch_confirmed_destination_required';
  end if;

  if (select count(*) from public.parts part where part.job_id = p_job_id) <> 1 then
    raise exception 'provider_dispatch_exactly_one_part_required';
  end if;
  select part.* into v_part from public.parts part where part.job_id = p_job_id;
  if v_part.organization_id <> v_job.organization_id then
    raise exception 'provider_dispatch_part_organization_mismatch';
  end if;

  select requirement.* into v_requirement
  from public.approved_part_requirements requirement
  where requirement.part_id = v_part.id;
  if v_requirement.id is null then
    raise exception 'provider_dispatch_approved_requirements_required';
  end if;
  if v_requirement.organization_id <> v_job.organization_id then
    raise exception 'provider_dispatch_requirement_organization_mismatch';
  end if;
  if coalesce(p_provider = any(v_requirement.applicable_vendors), false) is not true then
    raise exception 'provider_dispatch_provider_applicability_required';
  end if;

  if public.normalize_requested_service_kinds(
    v_job.requested_service_kinds,
    v_job.primary_service_kind
  ) is distinct from array['manufacturing_quote']::text[] then
    raise exception 'provider_dispatch_manufacturing_quote_only';
  end if;

  v_process := pg_catalog.regexp_replace(
    pg_catalog.lower(pg_catalog.btrim(coalesce(v_requirement.spec_snapshot ->> 'process', ''))),
    '[^a-z0-9]', '', 'g'
  );
  if v_process = '' or not exists (
    select 1
    from pg_catalog.unnest(v_admission.supported_processes) supported(process)
    where pg_catalog.regexp_replace(supported.process::text, '[^a-z0-9]', '', 'g') = v_process
  ) then
    raise exception 'provider_dispatch_process_not_admitted';
  end if;

  -- Automated quoting cannot carry free-text or special handling; fail closed.
  v_special := coalesce(v_requirement.spec_snapshot, '{}'::jsonb);
  if v_requirement.requested_by_date is not null
    or nullif(pg_catalog.btrim(coalesce(v_special ->> 'threads', '')), '') is not null
    or nullif(pg_catalog.btrim(coalesce(v_special ->> 'notes', '')), '') is not null
    or nullif(pg_catalog.btrim(coalesce(v_special ->> 'serviceNotes', '')), '') is not null
    or nullif(pg_catalog.btrim(coalesce(v_special #>> '{shipping,packagingNotes}', '')), '') is not null
    or nullif(pg_catalog.btrim(coalesce(v_special #>> '{shipping,shippingNotes}', '')), '') is not null
    or pg_catalog.jsonb_array_length(coalesce(v_special #> '{certifications,requiredCertifications}', '[]'::jsonb)) > 0
    or coalesce((v_special #>> '{certifications,materialCertificationRequired}')::boolean, false)
    or coalesce((v_special #>> '{certifications,certificateOfConformanceRequired}')::boolean, false)
    or coalesce(v_special #>> '{certifications,inspectionLevel}', 'standard') not in ('', 'standard')
    or nullif(pg_catalog.btrim(coalesce(v_special #>> '{certifications,notes}', '')), '') is not null
    or pg_catalog.jsonb_array_length(coalesce(v_special #> '{sourcing,preferredSuppliers}', '[]'::jsonb)) > 0
    or coalesce(v_special #>> '{sourcing,regionPreferenceOverride}', 'best_value') not in ('', 'best_value')
    or coalesce(v_special #>> '{sourcing,materialProvisioning}', 'supplier_to_source') not in ('', 'supplier_to_source')
    or nullif(pg_catalog.btrim(coalesce(v_special #>> '{sourcing,notes}', '')), '') is not null
    or coalesce(v_special #>> '{release,releaseStatus}', 'approved') in ('hold', 'blocked')
    or nullif(pg_catalog.btrim(coalesce(v_special #>> '{release,notes}', '')), '') is not null then
    raise exception 'provider_dispatch_special_requirements_not_supported';
  end if;

  select file_row.* into v_cad from public.job_files file_row where file_row.id = private.quote_cad_file_id(v_part.id);
  v_extension := pg_catalog.substring(pg_catalog.lower(coalesce(v_cad.original_name, '')), '\.([a-z0-9]+)$');
  if v_cad.id is null
    or v_cad.job_id <> v_job.id
    or v_cad.organization_id <> v_job.organization_id
    or v_cad.file_kind <> 'cad'
    or v_cad.trusted_content_sha256 is null
    or v_cad.trusted_content_sha256 !~ '^[a-f0-9]{64}$'
    or v_extension is null
    or not (v_extension = any(v_admission.accepted_file_extensions)) then
    raise exception 'provider_dispatch_trusted_cad_required';
  end if;

  if v_part.drawing_file_id is not null then
    select file_row.* into v_drawing from public.job_files file_row where file_row.id = v_part.drawing_file_id;
    v_extension := pg_catalog.substring(pg_catalog.lower(coalesce(v_drawing.original_name, '')), '\.([a-z0-9]+)$');
    if v_drawing.id is null
      or v_drawing.job_id <> v_job.id
      or v_drawing.organization_id <> v_job.organization_id
      or v_drawing.file_kind <> 'drawing'
      or v_drawing.trusted_content_sha256 is null
      or v_drawing.trusted_content_sha256 !~ '^[a-f0-9]{64}$'
      or v_extension is null
      or not (v_extension = any(v_admission.accepted_file_extensions)) then
      raise exception 'provider_dispatch_drawing_not_admitted';
    end if;
  end if;

  if (select count(*) from private.quote_lane_candidates(
    p_job_id, array[p_provider]::public.vendor_name[]
  )) <> 1 then
    raise exception 'provider_dispatch_exact_scope_required';
  end if;
  select candidate.* into v_candidate
  from private.quote_lane_candidates(p_job_id, array[p_provider]::public.vendor_name[]) candidate;
  if v_candidate.part_id <> v_part.id
    or v_candidate.scope_snapshot #>> '{part,cad,fileId}' is distinct from v_cad.id::text
    or v_candidate.scope_snapshot #>> '{part,cad,sha256}' is distinct from v_cad.trusted_content_sha256
    or v_candidate.scope_snapshot #>> '{part,drawing,fileId}' is distinct from v_drawing.id::text
    or v_candidate.scope_snapshot #>> '{part,drawing,sha256}' is distinct from v_drawing.trusted_content_sha256 then
    raise exception 'provider_dispatch_exact_scope_required';
  end if;

  return pg_catalog.jsonb_build_object(
    'organizationId', v_job.organization_id,
    'jobId', v_job.id,
    'partId', v_candidate.part_id,
    'provider', v_candidate.vendor,
    'requestedQuantity', v_candidate.requested_quantity,
    'scopeVersion', v_candidate.scope_version,
    'scopeFingerprint', v_candidate.scope_fingerprint,
    'scope', v_candidate.scope_snapshot,
    'declaredModelUnits', p_declared_model_units,
    'noticeRevision', v_notice ->> 'policyRevision',
    'envelopeId', v_review.envelope_id,
    'envelopeVersion', v_review.envelope_version,
    'envelopeRevision', v_review.envelope_id || '.v' || v_review.envelope_version::text,
    'permitTtlSeconds', v_review.permit_ttl_seconds,
    'admissionPolicyRevision', v_admission.policy_revision,
    'admissionEvidenceReference', v_admission.evidence_reference,
    'rolloutRevision', v_rollout.revision,
    'cadFileId', v_cad.id,
    'cadSha256', v_cad.trusted_content_sha256,
    'drawingFileId', v_drawing.id,
    'drawingSha256', v_drawing.trusted_content_sha256
  );
end;
$$;
revoke all on function private.resolve_provider_dispatch_scope(uuid, public.vendor_name, text) from public, anon, authenticated, service_role;
grant execute on function private.resolve_provider_dispatch_scope(uuid, public.vendor_name, text) to postgres;

-- public.api_register_quote_request_lane
create or replace function public.api_register_quote_request_lane(
  p_vendor_quote_result_id uuid,
  p_scope_snapshot jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_result public.vendor_quote_results%rowtype;
  v_quote_request_id uuid;
  v_part public.parts%rowtype;
  v_cad_file public.job_files%rowtype;
  v_drawing_file public.job_files%rowtype;
  v_scope_fingerprint text;
  v_existing_lane public.quote_request_lanes%rowtype;
begin
  select * into v_result
  from public.vendor_quote_results
  where id = p_vendor_quote_result_id
  for update;

  if v_result.id is null then
    raise exception 'Vendor quote result was not found.';
  end if;

  select quote_run.quote_request_id into v_quote_request_id
  from public.quote_runs quote_run
  where quote_run.id = v_result.quote_run_id;

  if v_quote_request_id is null then
    raise exception 'Vendor quote result is not linked to a quote request.';
  end if;

  if p_scope_snapshot is null
    or pg_catalog.jsonb_typeof(p_scope_snapshot) <> 'object'
    or p_scope_snapshot ->> 'schema' <> 'quote-lane-scope.v1'
    or p_scope_snapshot ->> 'vendor' <> v_result.vendor::text -- NOSONAR: protocol key is repeated across independent validation boundaries
    or (p_scope_snapshot ->> 'quantity')::integer <> v_result.requested_quantity
    or p_scope_snapshot #>> '{part,id}' <> v_result.part_id::text then
    raise exception 'Quote scope does not match the vendor result lane.';
  end if;

  select * into v_part
  from public.parts
  where id = v_result.part_id;

  select * into v_cad_file
  from public.job_files
  where id = private.quote_cad_file_id(v_part.id);

  if v_cad_file.id is null
    or p_scope_snapshot #>> '{part,cad,fileId}' <> v_cad_file.id::text
    or p_scope_snapshot #>> '{part,cad,sha256}' is null
    or p_scope_snapshot #>> '{part,cad,sha256}' <> v_cad_file.trusted_content_sha256 then
    raise exception 'Quote scope CAD does not match the worker-trusted staged file.';
  end if;

  if v_part.drawing_file_id is null then
    if p_scope_snapshot #> '{part,drawing}' is distinct from 'null'::jsonb then
      raise exception 'Quote scope includes an unexpected drawing.';
    end if;
  else
    select * into v_drawing_file
    from public.job_files
    where id = v_part.drawing_file_id;

    if v_drawing_file.id is null
      or p_scope_snapshot #>> '{part,drawing,fileId}' <> v_drawing_file.id::text
      or p_scope_snapshot #>> '{part,drawing,sha256}' is null
      or p_scope_snapshot #>> '{part,drawing,sha256}' <> v_drawing_file.trusted_content_sha256 then
      raise exception 'Quote scope drawing does not match the worker-trusted staged file.';
    end if;
  end if;

  v_scope_fingerprint := private.quote_scope_fingerprint(p_scope_snapshot);

  insert into public.quote_request_lanes (
    organization_id, quote_request_id, quote_run_id, vendor_quote_result_id,
    part_id, vendor, requested_quantity, scope_version, scope_fingerprint,
    scope_snapshot
  ) values (
    v_result.organization_id, v_quote_request_id, v_result.quote_run_id, v_result.id,
    v_result.part_id, v_result.vendor, v_result.requested_quantity, 1,
    v_scope_fingerprint, p_scope_snapshot
  )
  on conflict (quote_request_id, part_id, vendor, requested_quantity) do nothing;

  if not found then
    select * into v_existing_lane
    from public.quote_request_lanes
    where quote_request_id = v_quote_request_id
      and part_id = v_result.part_id
      and vendor = v_result.vendor
      and requested_quantity = v_result.requested_quantity;

    if v_existing_lane.vendor_quote_result_id <> v_result.id
      or v_existing_lane.scope_snapshot is distinct from p_scope_snapshot then
      raise exception 'Quote lane was already registered with a different immutable scope.';
    end if;
  end if;
end;
$$;
revoke all on function public.api_register_quote_request_lane(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.api_register_quote_request_lane(uuid, jsonb) to service_role;

-- public.api_authorize_provider_worker_dispatch
create or replace function public.api_authorize_provider_worker_dispatch(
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
  v_task public.work_queue%rowtype;
  v_result public.vendor_quote_results%rowtype;
  v_lane public.quote_request_lanes%rowtype;
  v_permit private.provider_dispatch_permits%rowtype;
  v_review private.provider_dispatch_envelope_reviews%rowtype;
  v_rollout private.commercial_rollout_controls%rowtype;
  v_job public.jobs%rowtype;
  v_part public.parts%rowtype;
  v_cad public.job_files%rowtype;
  v_drawing public.job_files%rowtype;
  v_request_status text;
  v_permit_id_text text;
  v_permit_state text;
  v_notice jsonb;
  v_access jsonb;
  v_admission jsonb;
  v_candidate record;
  v_now timestamptz;
begin
  -- Specialized compatibility path: the legacy Xometry decision, unchanged.
  if p_scope_snapshot ->> 'vendor' = 'xometry' then
    return public.api_authorize_xometry_beta_worker_dispatch(
      p_work_queue_task_id,
      p_vendor_quote_result_id,
      p_scope_snapshot,
      p_expected_worker_name,
      p_expected_claimed_at
    );
  end if;

  if p_work_queue_task_id is null
    or p_vendor_quote_result_id is null
    or nullif(pg_catalog.btrim(p_expected_worker_name), '') is null
    or p_expected_claimed_at is null then
    return private.provider_dispatch_authorization_denial('task_lane_mismatch');
  end if;
  if p_scope_snapshot is null
    or pg_catalog.jsonb_typeof(p_scope_snapshot) <> 'object'
    or p_scope_snapshot ->> 'schema' is distinct from 'quote-lane-scope.v1'
    or p_scope_snapshot ->> 'vendor' is null then
    return private.provider_dispatch_authorization_denial('scope_mismatch');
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
    return private.provider_dispatch_authorization_denial('task_inactive');
  end if;
  if v_task.payload ->> 'vendor' is distinct from p_scope_snapshot ->> 'vendor' then
    return private.provider_dispatch_authorization_denial('provider_mismatch');
  end if;
  if v_task.payload ->> 'vendorQuoteResultId' is distinct from p_vendor_quote_result_id::text
    or v_task.payload ->> 'quoteRunId' is distinct from v_task.quote_run_id::text
    or v_task.payload ->> 'partId' is distinct from v_task.part_id::text then
    return private.provider_dispatch_authorization_denial('task_lane_mismatch');
  end if;

  -- Internal, service-created, and legacy tasks carry no generic permit.
  v_permit_id_text := v_task.payload ->> 'providerDispatchPermitId';
  if v_permit_id_text is null
    or v_permit_id_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return private.provider_dispatch_authorization_denial('permit_state_missing');
  end if;

  -- FOR UPDATE (not NO KEY UPDATE) so a concurrent revocation's KEY SHARE
  -- lock serializes against this preflight.
  select permit_row.* into v_permit
  from private.provider_dispatch_permits permit_row
  where permit_row.id = v_permit_id_text::uuid
  for update;

  if v_permit.id is null then
    return private.provider_dispatch_authorization_denial('permit_state_missing');
  end if;
  if v_permit.provider::text is distinct from v_task.payload ->> 'vendor' then
    return private.provider_dispatch_authorization_denial('provider_mismatch');
  end if;
  if v_task.payload ->> 'providerDispatchEnvelopeRevision'
      is distinct from v_permit.envelope_id || '.v' || v_permit.envelope_version::text then
    return private.provider_dispatch_authorization_denial('provider_envelope_mismatch');
  end if;
  if v_task.payload ->> 'providerDispatchEnvelopeFingerprint' is distinct from v_permit.envelope_fingerprint
    or v_permit.work_queue_task_id <> v_task.id
    or v_permit.vendor_quote_result_id <> p_vendor_quote_result_id then
    return private.provider_dispatch_authorization_denial('permit_mismatch');
  end if;
  if v_permit.organization_id is distinct from v_task.organization_id then
    return private.provider_dispatch_authorization_denial('organization_mismatch');
  end if;
  if v_permit.job_id is distinct from v_task.job_id then
    return private.provider_dispatch_authorization_denial('job_mismatch');
  end if;
  if v_permit.part_id is distinct from v_task.part_id then
    return private.provider_dispatch_authorization_denial('part_mismatch');
  end if;
  if v_permit.quote_run_id is distinct from v_task.quote_run_id then
    return private.provider_dispatch_authorization_denial('task_lane_mismatch');
  end if;
  if v_task.payload ->> 'quoteLaneScopeFingerprint' is distinct from v_permit.scope_fingerprint then
    return private.provider_dispatch_authorization_denial('scope_mismatch');
  end if;

  -- Early permit state and lifetime check; repeated after every lock below.
  v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  v_permit_state := private.resolve_provider_dispatch_permit_state(v_permit.id);
  if v_permit_state = 'revoked' then
    return private.provider_dispatch_authorization_denial('permit_revoked');
  end if;
  if v_permit_state = 'expired' or v_now >= v_permit.expires_at then
    return private.provider_dispatch_authorization_denial('permit_expired');
  end if;
  if v_permit_state is distinct from 'active' then
    return private.provider_dispatch_authorization_denial('permit_state_missing');
  end if;
  if v_now < v_permit.issued_at then
    return private.provider_dispatch_authorization_denial('permit_not_yet_valid');
  end if;

  -- Result, request, and job lifecycle, read by their locking statements.
  select result_row.* into v_result
  from public.vendor_quote_results result_row
  where result_row.id = p_vendor_quote_result_id
  for share;
  if v_result.id is null or v_result.status <> 'running' then
    return private.provider_dispatch_authorization_denial('task_inactive');
  end if;
  if v_result.vendor <> v_permit.provider then
    return private.provider_dispatch_authorization_denial('provider_mismatch');
  end if;
  if v_result.organization_id <> v_permit.organization_id then
    return private.provider_dispatch_authorization_denial('organization_mismatch');
  end if;
  if v_result.part_id <> v_permit.part_id
    or v_result.quote_run_id <> v_permit.quote_run_id then
    return private.provider_dispatch_authorization_denial('task_lane_mismatch');
  end if;

  select request_row.status::text into v_request_status
  from public.quote_requests request_row
  where request_row.id = v_permit.quote_request_id
  for share;
  if v_request_status is null or v_request_status not in ('queued', 'requesting') then
    return private.provider_dispatch_authorization_denial('task_inactive');
  end if;

  select job_row.* into v_job
  from public.jobs job_row
  where job_row.id = v_permit.job_id
  for share;
  if v_job.id is null or v_job.organization_id <> v_permit.organization_id then
    return private.provider_dispatch_authorization_denial('job_mismatch');
  end if;
  perform 1 from public.parts part where part.job_id = v_permit.job_id order by part.id for share;
  perform 1
  from public.approved_part_requirements requirement
  where requirement.part_id in (select part.id from public.parts part where part.job_id = v_permit.job_id)
  order by requirement.part_id
  for share;
  perform 1
  from public.job_files file_row
  where file_row.id in (
    select part.cad_file_id from public.parts part where part.job_id = v_permit.job_id
    union
    select private.quote_cad_file_id(part.id) from public.parts part where part.job_id = v_permit.job_id
    union
    select part.drawing_file_id from public.parts part where part.job_id = v_permit.job_id
  )
  order by file_row.id
  for share;
  -- Same job eligibility as the OVD-458 request path.
  if v_job.archived_at is not null then
    return private.provider_dispatch_authorization_denial('task_inactive');
  end if;
  if public.normalize_requested_service_kinds(
    v_job.requested_service_kinds,
    v_job.primary_service_kind
  ) is distinct from array['manufacturing_quote']::text[] then
    return private.provider_dispatch_authorization_denial('scope_mismatch');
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
    or v_lane.vendor <> v_permit.provider
    or v_lane.requested_quantity <> v_permit.requested_quantity
    or v_lane.scope_version <> v_permit.scope_version
    or v_lane.scope_fingerprint <> v_permit.scope_fingerprint then
    return private.provider_dispatch_authorization_denial('task_lane_mismatch');
  end if;

  -- Current provider admission and reviewed envelope, held until commit.
  perform 1
  from private.quote_provider_admission_policies policy
  where policy.provider = v_permit.provider
  for share;
  select pg_catalog.to_jsonb(admission) into v_admission
  from private.resolve_quote_provider_admission_policy(v_permit.provider::text) admission;
  if v_admission -> 'policy_present' is distinct from 'true'::jsonb then
    return private.provider_dispatch_authorization_denial('admission_evidence_missing');
  end if;
  if v_admission ->> 'reason_code' = 'policy_expired' then
    return private.provider_dispatch_authorization_denial('admission_expired');
  end if;
  if v_admission -> 'generically_dispatchable' is distinct from 'true'::jsonb then
    return private.provider_dispatch_authorization_denial('admission_disabled');
  end if;
  if v_admission ->> 'policy_revision' is distinct from v_permit.admission_policy_revision
    or v_admission ->> 'evidence_reference' is distinct from v_permit.admission_evidence_reference then
    return private.provider_dispatch_authorization_denial('admission_stale');
  end if;

  select review.* into v_review
  from private.provider_dispatch_envelope_reviews review
  where review.provider = v_permit.provider
    and review.withdrawn_at is null
  for share;
  if v_review.id is null then
    return private.provider_dispatch_authorization_denial('provider_envelope_unknown');
  end if;
  if v_review.envelope_id <> v_permit.envelope_id
    or v_review.envelope_version <> v_permit.envelope_version then
    return private.provider_dispatch_authorization_denial('provider_envelope_mismatch');
  end if;

  -- Founding Beta notice, enrollment, commercial entitlement, and rollout.
  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('founding-beta:' || v_permit.organization_id::text, 0)
  );
  v_notice := private.current_founding_beta_notice();
  if v_notice ->> 'policyRevision' is distinct from v_permit.notice_revision then
    return private.provider_dispatch_authorization_denial('notice_mismatch');
  end if;
  -- Also takes the shared automatic-quote rollout lock.
  v_access := private.resolve_quote_access(v_permit.job_id, v_permit.actor_user_id);
  if v_access ->> 'reasonCode' = 'automatic_quote_disabled' then
    return private.provider_dispatch_authorization_denial('rollout_disabled');
  end if;
  if v_access ->> 'state' is distinct from 'eligible'
    or v_access ->> 'source' is distinct from 'commercial_entitlement' then
    return private.provider_dispatch_authorization_denial('access_revoked');
  end if;

  select control.* into v_rollout
  from private.commercial_rollout_controls control
  where control.capability = 'automatic_quote_collection';
  if v_rollout.enabled is not true then
    return private.provider_dispatch_authorization_denial('rollout_disabled');
  end if;
  if v_rollout.revision <> v_permit.rollout_revision then
    return private.provider_dispatch_authorization_denial('rollout_stale');
  end if;

  if not exists (
    select 1 from public.org_vendor_configs config
    where config.organization_id = v_permit.organization_id
  ) or coalesce(
    v_permit.provider = any(public.get_enabled_client_quote_vendors(
      v_permit.organization_id, v_job.project_id, v_job.id
    )),
    false
  ) is not true then
    return private.provider_dispatch_authorization_denial('provider_not_enabled');
  end if;

  -- Current source bytes. v1 outbound files are identity copies, so the
  -- derivative hashes are the source hashes bound in the stored envelope.
  select part_row.* into v_part from public.parts part_row where part_row.id = v_permit.part_id;
  select file_row.* into v_cad from public.job_files file_row where file_row.id = v_permit.cad_file_id;
  if v_permit.drawing_file_id is not null then
    select file_row.* into v_drawing from public.job_files file_row where file_row.id = v_permit.drawing_file_id;
  end if;
  if v_part.id is null
    or private.quote_cad_file_id(v_part.id) is distinct from v_permit.cad_file_id
    or v_part.drawing_file_id is distinct from v_permit.drawing_file_id
    or v_cad.id is null
    or v_cad.job_id <> v_permit.job_id
    or v_cad.organization_id <> v_permit.organization_id
    or v_cad.trusted_content_sha256 is distinct from v_permit.cad_sha256
    or (v_permit.drawing_file_id is not null and (
      v_drawing.id is null
      or v_drawing.job_id <> v_permit.job_id
      or v_drawing.organization_id <> v_permit.organization_id
      or v_drawing.trusted_content_sha256 is distinct from v_permit.drawing_sha256
    )) then
    return private.provider_dispatch_authorization_denial('source_file_mismatch');
  end if;

  -- Staged scope: the worker's exact snapshot must bind the permit's files and
  -- equal the lane registered at mint time.
  if p_scope_snapshot #>> '{part,cad,fileId}' is distinct from v_permit.cad_file_id::text
    or p_scope_snapshot #>> '{part,cad,sha256}' is distinct from v_permit.cad_sha256
    or p_scope_snapshot #>> '{part,drawing,fileId}' is distinct from v_permit.drawing_file_id::text
    or p_scope_snapshot #>> '{part,drawing,sha256}' is distinct from v_permit.drawing_sha256 then
    return private.provider_dispatch_authorization_denial('source_file_mismatch');
  end if;
  if p_scope_snapshot is distinct from v_lane.scope_snapshot then
    return private.provider_dispatch_authorization_denial('scope_mismatch');
  end if;

  -- Current scope: exactly one current candidate with the permit's
  -- fingerprint. Count and selection come from one evaluation.
  select current_candidate.* into v_candidate
  from (
    select candidate.*, pg_catalog.count(*) over () as candidate_count
    from private.quote_lane_candidates(
      v_permit.job_id,
      array[v_permit.provider]::public.vendor_name[]
    ) candidate
  ) current_candidate
  where current_candidate.organization_id = v_permit.organization_id
    and current_candidate.part_id = v_permit.part_id
    and current_candidate.vendor = v_permit.provider
    and current_candidate.requested_quantity = v_permit.requested_quantity;
  if v_candidate.candidate_count is distinct from 1
    or v_candidate.scope_fingerprint is null
    or v_candidate.scope_version <> v_permit.scope_version
    or v_candidate.scope_fingerprint <> v_permit.scope_fingerprint
    or v_candidate.scope_snapshot is distinct from p_scope_snapshot then
    return private.provider_dispatch_authorization_denial('scope_mismatch');
  end if;

  -- Every lock is held. Re-sample the clock and repeat each time-dependent
  -- check against it; this is the timestamp returned to the worker.
  v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  if v_now >= v_permit.expires_at then
    return private.provider_dispatch_authorization_denial('permit_expired');
  end if;
  if v_now < v_permit.issued_at then
    return private.provider_dispatch_authorization_denial('permit_not_yet_valid');
  end if;
  if (v_admission ->> 'expires_at')::timestamptz <= v_now then
    return private.provider_dispatch_authorization_denial('admission_expired');
  end if;
  if private.resolve_organization_entitlements_at(v_permit.organization_id, v_now)
      -> 'automaticQuoteCollection' is distinct from 'true'::jsonb then
    return private.provider_dispatch_authorization_denial('access_revoked');
  end if;

  return pg_catalog.jsonb_build_object(
    'schema', 'provider-dispatch-authorization.v1',
    'authorized', true,
    'permitId', v_permit.id,
    'provider', v_permit.provider,
    'envelopeFingerprint', v_permit.envelope_fingerprint,
    'canonicalEnvelope', v_permit.canonical_envelope,
    'expiresAt', v_permit.envelope ->> 'expiresAt',
    'sessionBindingId', v_permit.session_binding_id,
    'evidence', pg_catalog.jsonb_build_object(
      'now', pg_catalog.to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'permitState', v_permit_state,
      'admission', v_admission,
      'rollout', pg_catalog.jsonb_build_object(
        'capability', v_rollout.capability,
        'enabled', v_rollout.enabled,
        'revision', v_rollout.revision
      )
    )
  );
end;
$$;
revoke all on function public.api_authorize_provider_worker_dispatch(uuid, uuid, jsonb, text, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.api_authorize_provider_worker_dispatch(uuid, uuid, jsonb, text, timestamptz) to service_role;

-- 4. export control stays fail-closed for the derived STEP, and the scan state
-- and requeue cover the file the denial checks
-- private.export_control_scan_denial
create or replace function private.export_control_scan_denial(p_job_id uuid, p_part_id uuid)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_part public.parts%rowtype;
  v_cad public.job_files%rowtype;
  v_cad_id uuid;
  v_denial text;
begin
  if p_job_id is null or p_part_id is null then
    return 'export_scan_missing';
  end if;

  select part_row.* into v_part from public.parts part_row where part_row.id = p_part_id;
  if v_part.id is null or v_part.job_id is distinct from p_job_id then
    return 'export_scan_missing';
  end if;

  if v_part.drawing_file_id is not null then
    v_denial := private.export_control_file_denial(
      v_part.job_id, v_part.drawing_file_id, array['drawing_text', 'drawing_ocr']
    );
    if v_denial is not null then
      return v_denial;
    end if;
  end if;

  v_cad_id := private.quote_cad_file_id(v_part.id);
  if v_cad_id is not null then
    select file_row.* into v_cad from public.job_files file_row where file_row.id = v_cad_id;
    v_denial := private.export_control_file_denial(
      v_part.job_id,
      v_cad.id,
      case
        when pg_catalog.lower(pg_catalog.btrim(coalesce(v_cad.original_name, ''))) ~ '\.(step|stp)$'
          then array['step_header']
        else null
      end
    );
    if v_denial is not null then
      return v_denial;
    end if;
  end if;

  return null;
end;
$$;

-- public.api_record_export_control_clean_scan
create or replace function public.api_record_export_control_clean_scan(
  p_job_id uuid,
  p_part_id uuid,
  p_job_file_id uuid,
  p_source text,
  p_content_sha256 text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_file public.job_files%rowtype;
  v_hash text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_content_sha256, '')));
  v_scan_id uuid;
begin
  if p_source is null or p_source not in ('drawing_text', 'drawing_ocr', 'step_header')
    or v_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = 'P0001', message = 'export_scan_invalid';
  end if;

  select file_row.* into v_file from public.job_files file_row where file_row.id = p_job_file_id;
  if v_file.id is null or v_file.job_id is distinct from p_job_id then
    raise exception using errcode = 'P0001', message = 'export_scan_invalid';
  end if;
  if p_part_id is not null and not exists (
    select 1
    from public.parts part
    where part.id = p_part_id
      and part.job_id = v_file.job_id
      and v_file.id in (part.cad_file_id, private.quote_cad_file_id(part.id), part.drawing_file_id)
  ) then
    raise exception using errcode = 'P0001', message = 'export_scan_invalid';
  end if;

  perform private.lock_job_export_state(v_file.job_id, true);

  -- Re-read under the lock: the row may have been repointed since.
  select file_row.* into v_file from public.job_files file_row where file_row.id = p_job_file_id;
  if v_file.id is null or v_file.job_id is distinct from p_job_id then
    raise exception using errcode = 'P0001', message = 'export_scan_invalid';
  end if;
  if pg_catalog.lower(pg_catalog.btrim(coalesce(v_file.content_sha256, ''))) is distinct from v_hash
    or (v_file.trusted_content_sha256 is not null and v_file.trusted_content_sha256 is distinct from v_hash) then
    raise exception using errcode = 'P0001', message = 'export_content_hash_mismatch';
  end if;

  insert into private.job_file_export_scans (
    job_file_id, job_id, organization_id, part_id, source, content_sha256
  )
  values (v_file.id, v_file.job_id, v_file.organization_id, p_part_id, p_source, v_hash)
  returning id into v_scan_id;

  insert into private.export_control_events (organization_id, job_id, part_id, actor, event, detail)
  values (
    v_file.organization_id, v_file.job_id, p_part_id, null, 'file_scan_recorded_clean',
    pg_catalog.jsonb_build_object(
      'scanId', v_scan_id, 'source', p_source, 'jobFileId', v_file.id, 'contentSha256', v_hash
    )
  );

  return v_scan_id;
end;
$$;
revoke all on function public.api_record_export_control_clean_scan(uuid, uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.api_record_export_control_clean_scan(uuid, uuid, uuid, text, text) to service_role;

-- private.job_export_scan_state
create or replace function private.job_export_scan_state(p_job_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (
      select unscanned.state
      from (
        select
          case
            when exists (
              select 1
              from public.work_queue queue
              where queue.job_id = file_row.job_id
                and queue.status in ('queued', 'running')
                and (
                  (queue.task_type::text = 'export_marking_rescan'
                    and queue.payload ->> 'jobFileId' = file_row.id::text)
                  or queue.task_type::text = 'extract_part'
                )
            ) then 'pending'
            else coalesce(
              private.export_rescan_final_outcome(
                file_row.job_id, file_row.id, pg_catalog.lower(pg_catalog.btrim(file_row.content_sha256))
              ),
              'missing'
            )
          end as state
        from public.job_files file_row
        where file_row.job_id = p_job_id
          and exists (
            select 1
            from public.parts part
            where part.job_id = file_row.job_id
              and (
                part.drawing_file_id = file_row.id
                or (
                  private.quote_cad_file_id(part.id) = file_row.id
                  and pg_catalog.lower(pg_catalog.btrim(coalesce(file_row.original_name, ''))) ~ '\.(step|stp)$'
                )
              )
          )
          and pg_catalog.lower(pg_catalog.btrim(coalesce(file_row.content_sha256, ''))) ~ '^[0-9a-f]{64}$'
          and not exists (
            select 1
            from private.job_file_export_scans scan
            where scan.job_file_id = file_row.id
              and scan.job_id = file_row.job_id
              and scan.content_sha256 = pg_catalog.lower(pg_catalog.btrim(file_row.content_sha256))
          )
      ) unscanned
      order by case unscanned.state
        when 'missing' then 1
        when 'drawing_unread' then 2
        when 'drawing_too_many_pages' then 3
        when 'drawing_sheet_too_large' then 4
        when 'drawing_recheck_limit' then 5
        when 'step_header_incomplete' then 6
        else 7
      end
      limit 1
    ),
    'complete'
  );
$$;

-- private.queue_export_marking_rescans
create or replace function private.queue_export_marking_rescans(p_job_id uuid)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_job public.jobs%rowtype;
  v_count integer := 0;
begin
  select job_row.* into v_job from public.jobs job_row where job_row.id = p_job_id;
  if v_job.id is null then
    return 0;
  end if;

  -- Serializes with declarations, scans and other queue calls for this job,
  -- so two callers cannot queue the same file twice.
  perform private.lock_job_export_state(v_job.id, true);

  with candidates as (
    select
      file_row.id as job_file_id,
      pg_catalog.lower(pg_catalog.btrim(file_row.content_sha256)) as content_sha256,
      (
        select part.id
        from public.parts part
        where part.job_id = file_row.job_id
          and file_row.id in (private.quote_cad_file_id(part.id), part.drawing_file_id)
        order by part.id
        limit 1
      ) as part_id
    from public.job_files file_row
    where file_row.job_id = v_job.id
      -- Only files a part of the job sends, as in the dispatch denial and
      -- job_export_scan_state; a replaced file no part references is skipped.
      and exists (
        select 1
        from public.parts part
        where part.job_id = file_row.job_id
          and (
            part.drawing_file_id = file_row.id
            or (
              private.quote_cad_file_id(part.id) = file_row.id
              and pg_catalog.lower(pg_catalog.btrim(coalesce(file_row.original_name, ''))) ~ '\.(step|stp)$'
            )
          )
      )
      and pg_catalog.lower(pg_catalog.btrim(coalesce(file_row.content_sha256, ''))) ~ '^[0-9a-f]{64}$'
      and not exists (
        select 1
        from private.job_file_export_scans scan
        where scan.job_file_id = file_row.id
          and scan.job_id = file_row.job_id
          and scan.content_sha256 = pg_catalog.lower(pg_catalog.btrim(file_row.content_sha256))
      )
      and not exists (
        select 1
        from public.work_queue queue
        where queue.job_id = file_row.job_id
          and queue.task_type::text = 'export_marking_rescan'
          and queue.status in ('queued', 'running')
          and queue.payload ->> 'jobFileId' = file_row.id::text
      )
      and private.export_rescan_final_outcome(
        file_row.job_id, file_row.id, pg_catalog.lower(pg_catalog.btrim(file_row.content_sha256))
      ) is null
  ),
  queued as (
    insert into public.work_queue (organization_id, job_id, part_id, task_type, payload)
    select
      v_job.organization_id,
      v_job.id,
      candidate.part_id,
      'export_marking_rescan'::text::public.queue_task_type,
      pg_catalog.jsonb_build_object(
        'jobId', v_job.id,
        'jobFileId', candidate.job_file_id,
        'contentSha256', candidate.content_sha256
      )
    from candidates candidate
    returning id
  )
  select count(*)::integer into v_count from queued;

  if v_count > 0 then
    insert into private.export_control_events (organization_id, job_id, part_id, actor, event, detail)
    values (
      v_job.organization_id, v_job.id, null, auth.uid(), 'export_marking_rescan_queued',
      pg_catalog.jsonb_build_object('tasksQueued', v_count)
    );
  end if;

  return v_count;
end;
$$;
