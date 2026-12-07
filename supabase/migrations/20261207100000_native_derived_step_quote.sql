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
--      it is that STEP; otherwise it is parts.cad_file_id, unchanged.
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
-- Each existing function is changed through private.patch_function_body, which
-- states only the changed fragments and pins the body before and after by md5
-- (it refuses a body a later migration changed). Signatures, grants and
-- ownership are unchanged. No data is deleted. Rollback: supabase/rollbacks/20261207100000_native_derived_step_quote.rollback.sql
set local lock_timeout = '5s';

-- Rewrites one function body by exact text replacement, so a migration states
-- only what changed instead of repeating the whole body. The current body must
-- match the md5 pin of the state the change was written against (p_from_md5)
-- or already be the result (p_to_md5, so a re-run is harmless); anything else
-- means a later migration changed it and this one must be rebased. Each
-- fragment must occur exactly once, and the result must match p_to_md5, so the
-- pinned bodies stay byte identical to what a whole-body restatement produced.
-- Header, grants and ownership are untouched. Callable by the migration owner
-- only; the rollback of this migration drops it.
create or replace function private.patch_function_body(
  p_signature text,
  p_from_md5 text,
  p_to_md5 text,
  p_replacements text[]
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_oid oid := pg_catalog.to_regprocedure(p_signature);
  v_source text;
  v_patched text;
  v_index integer;
begin
  select proc.prosrc into v_source from pg_catalog.pg_proc proc where proc.oid = v_oid;
  if v_source is null then
    raise exception 'function body patch refused: % does not exist', p_signature using errcode = '55000';
  end if;
  if pg_catalog.md5(v_source) = p_to_md5 then
    return;
  end if;
  if pg_catalog.md5(v_source) <> p_from_md5 then
    raise exception 'function body patch refused: % has an unexpected body (md5 %); rebase this change onto it',
      p_signature, pg_catalog.md5(v_source) using errcode = '55000';
  end if;
  v_patched := v_source;
  for v_index in 1 .. pg_catalog.array_length(p_replacements, 1) by 2 loop
    if (pg_catalog.length(v_patched) - pg_catalog.length(pg_catalog.replace(v_patched, p_replacements[v_index], '')))
      <> pg_catalog.length(p_replacements[v_index]) then
      raise exception 'function body patch refused: a fragment of % is missing or ambiguous', p_signature
        using errcode = '55000';
    end if;
    v_patched := pg_catalog.replace(v_patched, p_replacements[v_index], p_replacements[v_index + 1]);
  end loop;
  if pg_catalog.md5(v_patched) <> p_to_md5 then
    raise exception 'function body patch refused: % would not match its pinned result', p_signature
      using errcode = '55000';
  end if;
  execute pg_catalog.replace(pg_catalog.pg_get_functiondef(v_oid), v_source, v_patched);
end;
$$;
revoke all on function private.patch_function_body(text, text, text, text[])
  from public, anon, authenticated, service_role;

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
select private.patch_function_body(
  'public.native_conversion_complete(uuid,text,text,text,bigint,text,jsonb)',
  '2172b182892062c0d8f4f0511bcbeb58', '46e56a0922dafd3ab253873ec426bf5c',
  array[
    $old$    storage_bucket, storage_path, content_sha256, size_bytes, derived_from_job_file_id)$old$,
    $new$    storage_bucket, storage_path, content_sha256, trusted_content_sha256, size_bytes, derived_from_job_file_id)$new$,
    $old$    v_source.storage_bucket, p_step_path, p_step_sha256, p_step_bytes, v_source.id)$old$,
    $new$    v_source.storage_bucket, p_step_path, p_step_sha256, p_step_sha256, p_step_bytes, v_source.id)$new$
  ]
);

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
select private.patch_function_body(
  'private.build_quote_lane_scope_snapshot(uuid,public.vendor_name,integer)',
  '7bba5484b3152a1c76ade8c03fb0e68d', '4da2c9ca6d425dd08c1e7740cbdd6f07',
  array[
    $old$  left join public.job_files cad_file on cad_file.id = part.cad_file_id$old$,
    $new$  left join public.job_files cad_file on cad_file.id = private.quote_cad_file_id(part.id)$new$
  ]
);

-- private.resolve_xometry_beta_dispatch_scope_with_access
select private.patch_function_body(
  'private.resolve_xometry_beta_dispatch_scope_with_access(uuid,text,uuid)',
  '4fd2484f5bfe9b524f5916b7e99ec88e', '92c9d6ffa705efbb2f703f83267c708f',
  array[
    $old$  where file_row.id = v_part.cad_file_id;$old$,
    $new$  where file_row.id = private.quote_cad_file_id(v_part.id);$new$
  ]
);

-- private.resolve_provider_dispatch_scope
select private.patch_function_body(
  'private.resolve_provider_dispatch_scope(uuid,public.vendor_name,text)',
  '76d439c044e929c378dda9979ff4a544', '7e767a71ab733a9454f5decb2f4f62ef',
  array[
    $old$  select file_row.* into v_cad from public.job_files file_row where file_row.id = v_part.cad_file_id;$old$,
    $new$  select file_row.* into v_cad from public.job_files file_row where file_row.id = private.quote_cad_file_id(v_part.id);$new$
  ]
);

-- public.api_register_quote_request_lane
select private.patch_function_body(
  'public.api_register_quote_request_lane(uuid,jsonb)',
  'a6f07215914c1d595d29a295be2303e7', '425ececf67cb4a752ab1a552fdb65844',
  array[
    $old$  where id = v_part.cad_file_id;$old$,
    $new$  where id = private.quote_cad_file_id(v_part.id);$new$
  ]
);

-- public.api_authorize_provider_worker_dispatch
select private.patch_function_body(
  'public.api_authorize_provider_worker_dispatch(uuid,uuid,jsonb,text,timestamptz)',
  '254e6ce84f67dae43d9664adf4b85673', '3ad07612834580a009b8b695f5e57321',
  array[
    $old$    union$old$,
    $new$    union
    select private.quote_cad_file_id(part.id) from public.parts part where part.job_id = v_permit.job_id
    union$new$,
    $old$    or v_part.cad_file_id is distinct from v_permit.cad_file_id$old$,
    $new$    or private.quote_cad_file_id(v_part.id) is distinct from v_permit.cad_file_id$new$
  ]
);

-- 4. export control stays fail-closed for the derived STEP, and the scan state
-- and requeue cover the file the denial checks
-- private.export_control_scan_denial
select private.patch_function_body(
  'private.export_control_scan_denial(uuid,uuid)',
  '9bbdbbd516d6cf5dd1c662b9e19aae08', '2d09f94e99bab7cbad823fd9c769553a',
  array[
    $old$  v_cad public.job_files%rowtype;$old$,
    $new$  v_cad public.job_files%rowtype;
  v_cad_id uuid;$new$,
    $old$  if v_part.cad_file_id is not null then
    select file_row.* into v_cad from public.job_files file_row where file_row.id = v_part.cad_file_id;$old$,
    $new$  v_cad_id := private.quote_cad_file_id(v_part.id);
  if v_cad_id is not null then
    select file_row.* into v_cad from public.job_files file_row where file_row.id = v_cad_id;$new$,
    $old$      v_part.cad_file_id,$old$,
    $new$      v_cad.id,$new$
  ]
);

-- public.api_record_export_control_clean_scan
select private.patch_function_body(
  'public.api_record_export_control_clean_scan(uuid,uuid,uuid,text,text)',
  'cbe98f885fa2851b263b76a2e22c9071', 'a3ae52b3cef0b4d05c257073ee21fbd9',
  array[
    $old$      and v_file.id in (part.cad_file_id, part.drawing_file_id)$old$,
    $new$      and v_file.id in (part.cad_file_id, private.quote_cad_file_id(part.id), part.drawing_file_id)$new$
  ]
);

-- private.job_export_scan_state
select private.patch_function_body(
  'private.job_export_scan_state(uuid)',
  'd071f97f06142efe0ffa86ac73fa3d4a', 'abe0d912ad893b3767d4b818702d7f42',
  array[
    $old$                  part.cad_file_id = file_row.id$old$,
    $new$                  private.quote_cad_file_id(part.id) = file_row.id$new$
  ]
);

-- private.queue_export_marking_rescans
select private.patch_function_body(
  'private.queue_export_marking_rescans(uuid)',
  '4a0493fc7bc8c74152a0051ac6fbe889', '99e7ebbe734cedfa6065ef4edabd0c51',
  array[
    $old$          and file_row.id in (part.cad_file_id, part.drawing_file_id)$old$,
    $new$          and file_row.id in (private.quote_cad_file_id(part.id), part.drawing_file_id)$new$,
    $old$              part.cad_file_id = file_row.id$old$,
    $new$              private.quote_cad_file_id(part.id) = file_row.id$new$
  ]
);
