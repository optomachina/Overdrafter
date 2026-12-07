-- Native-derived STEP: scan queue and automatic-quote eligibility.
--
-- Follow-up to 20261207100000_native_derived_step_quote.sql, which keeps export
-- control fail-closed: a converted part's derived STEP needs its own clean
-- step_header scan of record before a quote can leave the platform. This
-- migration adds what lets the worker produce that scan, and finishes the
-- dispatch path:
--   1. public.native_conversion_pending_step_scans(p_limit, p_settled):
--      service_role only. Lists derived STEPs (the quote CAD file of a part,
--      from a succeeded conversion) that have no step_header scan of record for
--      their current content hash, with one part that quotes through each. The
--      worker stages each file, scans its header and records the result through
--      the existing api_record_export_control_clean_scan. Nothing here writes a
--      scan, and export_control_scan_denial is untouched. A blocked or
--      incomplete header never becomes a scan row, so the list must not keep
--      returning those files first: a file with an open marking block for the
--      step_header source is not listed (the outcome is recorded; an admin
--      clearance writes the scan row), and the worker passes the
--      '<job_file_id>:<content_sha256>' keys it already settled (an incomplete
--      header) in p_settled so those rows rotate out of the window. Neither
--      makes anything clean: both only skip a file that already has no scan.
--      The part join starts from the native file the derived STEP came from,
--      so private.quote_cad_file_id runs only for the parts of that file, not
--      for every part of the job of every succeeded conversion.
--   2. private.request_scoped_automatic_quote_impl: the files-still-verifying
--      check now tests the quote CAD file (private.quote_cad_file_id), so a
--      converted part is judged by its derived STEP's hash, not the native
--      file's. A derived STEP without a verified hash keeps the part in
--      files_still_verifying.
--
-- The changed body is restated whole (create or replace) so its latest definition
-- lives in a migration file; the guard below pins it by md5. Its current revoke
-- and grant lines are repeated, unchanged.
--
-- Rollback: supabase/rollbacks/20261207110000_native_derived_step_scan_queue.rollback.sql
set local lock_timeout = '5s';

do $native_scan_queue_guard$
declare
  v_expected record;
  v_md5 text;
begin
  for v_expected in
    select * from (values
      ('private.request_scoped_automatic_quote_impl(uuid,public.vendor_name[])', '4f34507db3118a1ae1e2dfa04e97ea4b', 'ef15aaf0fc93908ee7c723528bc1c6b5')
    ) as expected(signature, md5_a, md5_b)
  loop
    select pg_catalog.md5(p.prosrc) into v_md5
    from pg_catalog.pg_proc p
    where p.oid = pg_catalog.to_regprocedure(v_expected.signature);
    if v_md5 is null or v_md5 not in (v_expected.md5_a, v_expected.md5_b) then
      raise exception 'native-derived STEP scan queue migration refused: % has an unexpected body: rebase this migration onto it (md5 %)',
        v_expected.signature, coalesce(v_md5, 'missing')
        using errcode = '55000';
    end if;
  end loop;
end;
$native_scan_queue_guard$;

create or replace function public.native_conversion_pending_step_scans(
  p_limit integer default 10,
  p_settled text[] default '{}'
)
returns table (job_file_id uuid, job_id uuid, part_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select derived.id, derived.job_id, part.id
  from public.native_cad_conversions conversion
  join public.job_files derived on derived.id = conversion.output_job_file_id
  join public.parts part
    on part.cad_file_id = derived.derived_from_job_file_id
   and part.job_id = derived.job_id
   and private.quote_cad_file_id(part.id) = derived.id
  where conversion.status = 'succeeded'
    and derived.derived_from_job_file_id is not null
    and derived.content_sha256 ~ '^[0-9a-f]{64}$'
    and not exists (
      select 1
      from private.job_file_export_scans scan
      where scan.job_file_id = derived.id
        and scan.job_id = derived.job_id
        and scan.content_sha256 = derived.content_sha256
        and scan.source = 'step_header'
    )
    and not exists (
      select 1
      from private.job_export_marking_blocks block
      where block.job_id = derived.job_id
        and block.job_file_id = derived.id
        and block.source = 'step_header'
        and block.state in ('blocked_pending_review', 'confirmed_controlled')
    )
    and (derived.id::text || ':' || derived.content_sha256) <> all (coalesce(p_settled, '{}'::text[]))
  order by conversion.updated_at, derived.id, part.id
  limit greatest(1, least(coalesce(p_limit, 10), 100));
$$;
revoke all on function public.native_conversion_pending_step_scans(integer, text[]) from public, anon, authenticated;
grant execute on function public.native_conversion_pending_step_scans(integer, text[]) to service_role;

-- private.request_scoped_automatic_quote_impl
create or replace function private.request_scoped_automatic_quote_impl(
  p_job_id uuid,
  p_selected_vendors public.vendor_name[]
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_job public.jobs%rowtype;
  v_available_vendors public.vendor_name[];
  v_selected_vendors public.vendor_name[];
  v_requested_vendors public.vendor_name[];
  v_requested_service_kinds text[];
  v_service_request_line_item_id uuid;
  v_request_id uuid;
  v_quote_run_id uuid;
  v_guardrails jsonb;
  v_user_request_count integer;
  v_pending_estimated_cost_usd numeric(12, 2);
  v_estimated_new_request_cost_usd numeric(12, 2);
  v_new_request_lane_count integer;
  v_all_lane_count integer;
  v_eligibility jsonb;
  v_active_request_id uuid;
  v_active_quote_run_id uuid;
begin
  select job_row.* into v_job
  from public.jobs job_row
  where job_row.id = p_job_id;

  if v_job.id is null then
    raise exception 'Job % not found.', p_job_id;
  end if;

  if not public.user_can_edit_job(v_job.id) then
    raise exception 'You do not have permission to request quotes for job %.', p_job_id;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('quote-lane-submit:' || p_job_id::text, 0)
  );

  if v_job.archived_at is not null then
    return pg_catalog.jsonb_build_object(
      'jobId', p_job_id, 'accepted', false, 'created', false, 'deduplicated', false,
      'status', 'not_requested', 'reasonCode', 'archived',
      'reason', 'Archived parts cannot request quotes.', 'requestedVendors', '[]'::jsonb,
      'laneEligibility', '[]'::jsonb
    );
  end if;

  v_requested_service_kinds := public.normalize_requested_service_kinds(
    v_job.requested_service_kinds,
    v_job.primary_service_kind
  );
  if not exists (
    select 1 from unnest(v_requested_service_kinds) item(value)
    where item.value in ('manufacturing_quote', 'sourcing_only')
  ) then
    return pg_catalog.jsonb_build_object(
      'jobId', p_job_id, 'accepted', false, 'created', false, 'deduplicated', false,
      'status', 'not_requested', 'reasonCode', 'unsupported_service_kind',
      'reason', 'Only manufacturing quote and sourcing-only requests can start vendor quote collection.',
      'requestedVendors', '[]'::jsonb, 'laneEligibility', '[]'::jsonb
    );
  end if;

  if not exists (select 1 from public.parts part where part.job_id = p_job_id) then
    return pg_catalog.jsonb_build_object(
      'jobId', p_job_id, 'accepted', false, 'created', false, 'deduplicated', false,
      'status', 'not_requested', 'reasonCode', 'missing_part',
      'reason', 'This job does not have a part revision ready for quoting yet.',
      'requestedVendors', '[]'::jsonb, 'laneEligibility', '[]'::jsonb
    );
  end if;

  if exists (
    select 1 from public.parts part
    where part.job_id = p_job_id and part.cad_file_id is null
  ) then
    return pg_catalog.jsonb_build_object(
      'jobId', p_job_id, 'accepted', false, 'created', false, 'deduplicated', false,
      'status', 'not_requested', 'reasonCode', 'missing_cad',
      'reason', 'Upload a CAD model before requesting a quote.',
      'requestedVendors', '[]'::jsonb, 'laneEligibility', '[]'::jsonb
    );
  end if;

  if exists (
    select 1
    from public.parts part
    join public.job_files cad_file on cad_file.id = private.quote_cad_file_id(part.id)
    left join public.job_files drawing_file on drawing_file.id = part.drawing_file_id
    where part.job_id = p_job_id
      and (
        cad_file.trusted_content_sha256 is null
        or (drawing_file.id is not null and drawing_file.trusted_content_sha256 is null)
      )
  ) then
    return pg_catalog.jsonb_build_object(
      'jobId', p_job_id, 'accepted', false, 'created', false, 'deduplicated', false,
      'status', 'not_requested', 'reasonCode', 'files_still_verifying',
      'reason', 'File verification is still finishing. Try again shortly.',
      'requestedVendors', '[]'::jsonb, 'laneEligibility', '[]'::jsonb
    );
  end if;

  if exists (
    select 1 from public.parts part
    where part.job_id = p_job_id
      and not exists (
        select 1 from public.approved_part_requirements requirement
        where requirement.part_id = part.id
      )
  ) then
    return pg_catalog.jsonb_build_object(
      'jobId', p_job_id, 'accepted', false, 'created', false, 'deduplicated', false,
      'status', 'not_requested', 'reasonCode', 'missing_requirements',
      'reason', 'Finish the request details before requesting a quote.',
      'requestedVendors', '[]'::jsonb, 'laneEligibility', '[]'::jsonb
    );
  end if;

  v_available_vendors := coalesce(
    public.get_enabled_client_quote_vendors(v_job.organization_id),
    array[]::public.vendor_name[]
  );

  select coalesce(array_agg(distinct selected.vendor order by selected.vendor), array[]::public.vendor_name[])
  into v_selected_vendors
  from unnest(coalesce(p_selected_vendors, v_available_vendors)) selected(vendor)
  where selected.vendor = any(v_available_vendors);

  if coalesce(array_length(v_selected_vendors, 1), 0) = 0 then
    return pg_catalog.jsonb_build_object(
      'jobId', p_job_id, 'accepted', false, 'created', false, 'deduplicated', false,
      'status', 'not_requested', 'reasonCode', 'no_enabled_vendors',
      'reason', 'Select at least one enabled vendor for this quote request.',
      'requestedVendors', '[]'::jsonb, 'laneEligibility', '[]'::jsonb
    );
  end if;

  select count(*), count(*) filter (where state = 'requestable')
  into v_all_lane_count, v_new_request_lane_count
  from private.resolve_quote_lane_eligibility(p_job_id, v_selected_vendors);

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'vendor', lane.vendor,
    'partId', lane.part_id,
    'requestedQuantity', lane.requested_quantity,
    'state', lane.state,
    'currentOfferId', lane.current_offer_id,
    'validUntil', lane.valid_until,
    'retryAt', lane.retry_at
  ) order by lane.vendor, lane.part_id, lane.requested_quantity), '[]'::jsonb)
  into v_eligibility
  from private.resolve_quote_lane_eligibility(p_job_id, v_selected_vendors) lane;

  if v_all_lane_count = 0 then
    return pg_catalog.jsonb_build_object(
      'jobId', p_job_id, 'accepted', false, 'created', false, 'deduplicated', false,
      'status', 'not_requested', 'reasonCode', 'no_applicable_lanes',
      'reason', 'The selected vendors are not applicable to the approved part requirements.',
      'requestedVendors', pg_catalog.to_jsonb(v_selected_vendors),
      'laneEligibility', v_eligibility
    );
  end if;

  if v_new_request_lane_count = 0 then
    select lane.quote_request_id into v_active_request_id
    from private.resolve_quote_lane_eligibility(p_job_id, v_selected_vendors) lane
    where lane.state = 'active'
    order by lane.quote_request_id
    limit 1;

    if v_active_request_id is not null then
      select quote_run.id into v_active_quote_run_id
      from public.quote_runs quote_run
      where quote_run.quote_request_id = v_active_request_id
      limit 1;

      return pg_catalog.jsonb_build_object(
        'jobId', p_job_id, 'accepted', true, 'created', false, 'deduplicated', true,
        'quoteRequestId', v_active_request_id, 'quoteRunId', v_active_quote_run_id,
        'status', 'requesting', 'reasonCode', 'already_in_progress',
        'reason', 'A matching quote request is already active.',
        'requestedVendors', pg_catalog.to_jsonb(v_selected_vendors),
        'laneEligibility', v_eligibility
      );
    end if;

    return pg_catalog.jsonb_build_object(
      'jobId', p_job_id, 'accepted', false, 'created', false, 'deduplicated', false,
      'status', 'not_requested', 'reasonCode', 'all_lanes_covered',
      'reason', 'Every selected vendor and quantity is already covered. Review the current comparison or retry when eligible.',
      'requestedVendors', pg_catalog.to_jsonb(v_selected_vendors),
      'laneEligibility', v_eligibility
    );
  end if;

  -- Snapshot requestable candidates once. Re-running eligibility after the
  -- result trigger creates lanes would otherwise turn the remaining insert
  -- source into `active` and drop the later quantities/vendors.
  create temporary table if not exists pg_temp.requestable_quote_lanes (
    organization_id uuid,
    part_id uuid,
    vendor public.vendor_name,
    requested_quantity integer,
    scope_version integer,
    scope_fingerprint text,
    scope_snapshot jsonb
  ) on commit drop;
  truncate table pg_temp.requestable_quote_lanes;
  insert into pg_temp.requestable_quote_lanes
  select
    lane.organization_id, lane.part_id, lane.vendor, lane.requested_quantity,
    lane.scope_version, lane.scope_fingerprint, lane.scope_snapshot
  from private.resolve_quote_lane_eligibility(p_job_id, v_selected_vendors) lane
  where lane.state = 'requestable';

  v_guardrails := public.get_quote_request_guardrails(v_job.organization_id);
  if coalesce((v_guardrails ->> 'enabled')::boolean, true) then
    select count(*)::integer into v_user_request_count
    from public.quote_requests request_row
    where request_row.organization_id = v_job.organization_id
      and request_row.requested_by = auth.uid()
      and request_row.created_at >= timezone('utc', now()) - make_interval(
        mins => coalesce((v_guardrails ->> 'userWindowMinutes')::integer, 60)
      );

    if v_user_request_count >= coalesce((v_guardrails ->> 'userMaxRequestsPerWindow')::integer, 5) then
      return pg_catalog.jsonb_build_object(
        'jobId', p_job_id, 'accepted', false, 'created', false, 'deduplicated', false,
        'status', 'not_requested', 'reasonCode', 'rate_limited_user',
        'reason', 'You have reached the quote request limit for now. Try again later or contact your estimator.',
        'requestedVendors', pg_catalog.to_jsonb(v_selected_vendors),
        'laneEligibility', v_eligibility
      );
    end if;

    v_pending_estimated_cost_usd := public.get_quote_request_pending_estimated_cost_usd(v_job.organization_id);
    v_estimated_new_request_cost_usd := round(
      v_new_request_lane_count::numeric
      * coalesce((v_guardrails ->> 'defaultCostPerRequestedLaneUsd')::numeric, 75.00),
      2
    );
    if v_pending_estimated_cost_usd + v_estimated_new_request_cost_usd
      > coalesce((v_guardrails ->> 'orgPendingCostCeilingUsd')::numeric, 500.00) then
      return pg_catalog.jsonb_build_object(
        'jobId', p_job_id, 'accepted', false, 'created', false, 'deduplicated', false,
        'status', 'not_requested', 'reasonCode', 'org_cost_ceiling_reached',
        'reason', 'Quote requests are temporarily paused while vendor requests are still in flight.',
        'requestedVendors', pg_catalog.to_jsonb(v_selected_vendors),
        'laneEligibility', v_eligibility
      );
    end if;
  end if;

  select coalesce(array_agg(distinct lane.vendor order by lane.vendor), array[]::public.vendor_name[])
  into v_requested_vendors
  from pg_temp.requestable_quote_lanes lane;

  insert into public.service_request_line_items (
    organization_id, project_id, job_id, service_type, scope, status, service_detail
  ) values (
    v_job.organization_id, v_job.project_id, p_job_id,
    'manufacturing_quote', 'part', 'open',
    public.build_manufacturing_quote_service_detail(p_job_id)
  )
  on conflict (job_id, service_type, scope) where job_id is not null do update
  set organization_id = excluded.organization_id,
      project_id = coalesce(excluded.project_id, public.service_request_line_items.project_id),
      service_detail = coalesce(public.service_request_line_items.service_detail, '{}'::jsonb) || excluded.service_detail,
      updated_at = timezone('utc', now())
  returning id into v_service_request_line_item_id;

  insert into public.quote_requests (
    organization_id, job_id, requested_by, requested_vendors,
    service_request_line_item_id, status
  ) values (
    v_job.organization_id, p_job_id, auth.uid(), v_requested_vendors,
    v_service_request_line_item_id, 'queued'
  ) returning id into v_request_id;

  insert into public.quote_runs (
    quote_request_id, job_id, organization_id, initiated_by, status, requested_auto_publish
  ) values (
    v_request_id, p_job_id, v_job.organization_id, auth.uid(), 'queued', false
  ) returning id into v_quote_run_id;

  insert into public.vendor_quote_results (
    quote_run_id, part_id, organization_id, vendor, requested_quantity, status
  )
  select v_quote_run_id, lane.part_id, lane.organization_id,
    lane.vendor, lane.requested_quantity, 'queued'
  from pg_temp.requestable_quote_lanes lane;

  -- Reserve exactly the requestable immutable scopes in this transaction.
  -- The worker's service-only registration call later verifies that the bytes
  -- and manufacturing payload about to be disclosed still match this record.
  insert into public.quote_request_lanes (
    organization_id, quote_request_id, quote_run_id, vendor_quote_result_id,
    part_id, vendor, requested_quantity, scope_version, scope_fingerprint,
    scope_snapshot
  )
  select
    lane.organization_id, v_request_id, v_quote_run_id, result.id,
    lane.part_id, lane.vendor, lane.requested_quantity, lane.scope_version,
    lane.scope_fingerprint, lane.scope_snapshot
  from pg_temp.requestable_quote_lanes lane
  join public.vendor_quote_results result
    on result.quote_run_id = v_quote_run_id
    and result.part_id = lane.part_id
    and result.vendor = lane.vendor
    and result.requested_quantity = lane.requested_quantity;


  insert into public.work_queue (
    organization_id, job_id, part_id, quote_run_id, task_type, payload
  )
  select
    v_job.organization_id, p_job_id, result.part_id, v_quote_run_id,
    'run_vendor_quote',
    pg_catalog.jsonb_build_object(
      'quoteRequestId', v_request_id,
      'quoteRunId', v_quote_run_id,
      'serviceRequestLineItemId', v_service_request_line_item_id,
      'partId', result.part_id,
      'vendor', result.vendor,
      'vendorQuoteResultId', result.id,
      'requestedQuantity', result.requested_quantity,
      'source', 'client-request-quote'
    )
  from public.vendor_quote_results result
  where result.quote_run_id = v_quote_run_id;

  update public.jobs set status = 'quoting' where id = p_job_id;

  perform public.log_audit_event(
    v_job.organization_id,
    'job.quote_run_started',
    pg_catalog.jsonb_build_object(
      'quoteRequestId', v_request_id,
      'quoteRunId', v_quote_run_id,
      'serviceRequestLineItemId', v_service_request_line_item_id,
      'clientTriggered', true,
      'requestedVendors', v_requested_vendors,
      'requestedLaneCount', v_new_request_lane_count
    ),
    p_job_id,
    null
  );

  return pg_catalog.jsonb_build_object(
    'jobId', p_job_id, 'accepted', true, 'created', true, 'deduplicated', false,
    'quoteRequestId', v_request_id, 'quoteRunId', v_quote_run_id,
    'serviceRequestLineItemId', v_service_request_line_item_id,
    'status', 'queued', 'reasonCode', null, 'reason', null,
    'requestedVendors', pg_catalog.to_jsonb(v_requested_vendors),
    'laneEligibility', v_eligibility
  );
end;
$$;
revoke all on function private.request_scoped_automatic_quote_impl(uuid, public.vendor_name[]) from public, anon, authenticated, service_role;
grant execute on function private.request_scoped_automatic_quote_impl(uuid, public.vendor_name[]) to postgres;
