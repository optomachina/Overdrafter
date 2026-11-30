-- PR 5 (free-quote beta allowlist) rollback draft: authorized migration window only, one transaction.
-- Restores private.record_quote_access_admission to its OVD-987 body (20261101130000, md5
-- 7c5f710bccffddd8562974ae489e803c) and private.free_quote_capacity to its 20261002182714 body (md5
-- 2fa5443a2fd07cf160ee53ee269f33a8) byte for byte, then drops private.free_quote_unlimited_user and the
-- private.free_quote_unlimited_users allowlist. Allowlisted users are limited again for new admissions.
-- quote_requests.free_quote_unlimited values already set are kept (the restored bodies never read them),
-- so requests marked while the allowlist was live count against their bucket again after rollback.

set local lock_timeout = '5s';

do $pr5_rollback_guard$
declare
  v_expected record;
  v_md5 text;
begin
  for v_expected in
    select * from (values
      ('private.record_quote_access_admission(uuid,uuid,text,uuid)', '65ce7d82f1f83abcd44a1074c3a46a68', '7c5f710bccffddd8562974ae489e803c'),
      ('private.free_quote_capacity(uuid)', 'ec30fa2f30a4da8a81b912b1dca6650f', '2fa5443a2fd07cf160ee53ee269f33a8')
    ) as expected(signature, applied_md5, previous_md5)
  loop
    select pg_catalog.md5(p.prosrc) into v_md5
    from pg_catalog.pg_proc p
    where p.oid = pg_catalog.to_regprocedure(v_expected.signature);
    if v_md5 is null or v_md5 not in (v_expected.applied_md5, v_expected.previous_md5) then
      raise exception 'PR5 rollback refused: % has an unexpected body (md5 %)', v_expected.signature, coalesce(v_md5, 'missing')
        using errcode = '55000';
    end if;
  end loop;
end;
$pr5_rollback_guard$;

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
    select count(*) into v_occupied from private.quote_access_admissions
      where bucket_id = p_bucket_id and state in ('reserved', 'consumed');
    if v_occupied >= v_limit then raise exception 'free_allowance_unavailable'; end if;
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
  return v_id;
end;
$$;
revoke all on function private.record_quote_access_admission(uuid,uuid,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.record_quote_access_admission(uuid,uuid,text,uuid) to postgres;

create or replace function private.free_quote_capacity(p_job_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = pg_catalog as $$
declare v_policy jsonb; v_consumed bigint; v_reserved bigint;
begin
  perform public.require_verified_auth();
  if not public.user_can_edit_job(p_job_id) then raise exception 'quote_access_forbidden'; end if;
  v_policy := private.resolve_free_quote_policy(p_job_id, auth.uid());
  if (v_policy ->> 'configured')::boolean is not true then
    return jsonb_build_object('configured', false, 'eligible', false, 'reasonCode', 'free_policy_unavailable',
      'policyRevision', null, 'windowStart', null, 'windowEnd', null, 'completedLimit', null,
      'completedCount', null, 'reservedCount', null, 'remaining', null);
  end if;
  select count(*) filter (where state = 'consumed'), count(*) filter (where state = 'reserved')
    into v_consumed, v_reserved from private.quote_access_admissions where bucket_id = (v_policy ->> 'bucketId')::uuid;
  return jsonb_build_object('configured', true, 'eligible', true, 'reasonCode', 'eligible',
    'policyRevision', v_policy -> 'policyRevision', 'windowStart', v_policy -> 'windowStart', 'windowEnd', v_policy -> 'windowEnd',
    'completedLimit', v_policy -> 'completedLimit', 'completedCount', v_consumed, 'reservedCount', v_reserved,
    'remaining', greatest((v_policy ->> 'completedLimit')::bigint - v_consumed - v_reserved, 0));
end;
$$;
revoke all on function private.free_quote_capacity(uuid) from public, anon, authenticated, service_role;
grant execute on function private.free_quote_capacity(uuid) to postgres;

drop function if exists private.free_quote_unlimited_user(uuid);
drop table if exists private.free_quote_unlimited_users;
