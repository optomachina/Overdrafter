-- Rollback for 20261207100000_native_derived_step_quote.sql.
-- Restores the previous bodies of the ten functions the migration changed by
-- reversing its fragment replacements (each result is pinned by md5 to the
-- body the earlier migration defined) and drops private.quote_cad_file_id and
-- private.patch_function_body. The trusted hashes the migration recorded on
-- derived STEP rows (backfill and conversions completed since) are NOT cleared:
-- they equal the stored content hash and nothing else reads them as a signal
-- once the functions are restored. Clear them by hand only if the converter
-- hash must be re-verified: update public.job_files set trusted_content_sha256
-- = null where derived_from_job_file_id is not null.
-- Quotes that were dispatched against a derived STEP keep their permits and
-- snapshots; those name the derived file id.
set local lock_timeout = '5s';

-- Refuses a body a later migration has changed (private.patch_function_body
-- checks each md5 pin); already restored bodies are left alone.
do $native_derived_step_restore$
begin
  -- The helper only goes away with a completed rollback, so its absence means
  -- the bodies are already restored and a second pass has nothing to do.
  if pg_catalog.to_regprocedure('private.patch_function_body(text,text,text,text[])') is null then
    return;
  end if;

-- public.native_conversion_complete
perform private.patch_function_body(
  'public.native_conversion_complete(uuid,text,text,text,bigint,text,jsonb)',
  '46e56a0922dafd3ab253873ec426bf5c', '2172b182892062c0d8f4f0511bcbeb58',
  array[
    $old$    storage_bucket, storage_path, content_sha256, trusted_content_sha256, size_bytes, derived_from_job_file_id)$old$,
    $new$    storage_bucket, storage_path, content_sha256, size_bytes, derived_from_job_file_id)$new$,
    $old$    v_source.storage_bucket, p_step_path, p_step_sha256, p_step_sha256, p_step_bytes, v_source.id)$old$,
    $new$    v_source.storage_bucket, p_step_path, p_step_sha256, p_step_bytes, v_source.id)$new$
  ]
);

-- private.build_quote_lane_scope_snapshot
perform private.patch_function_body(
  'private.build_quote_lane_scope_snapshot(uuid,public.vendor_name,integer)',
  '4da2c9ca6d425dd08c1e7740cbdd6f07', '7bba5484b3152a1c76ade8c03fb0e68d',
  array[
    $old$  left join public.job_files cad_file on cad_file.id = private.quote_cad_file_id(part.id)$old$,
    $new$  left join public.job_files cad_file on cad_file.id = part.cad_file_id$new$
  ]
);

-- private.resolve_xometry_beta_dispatch_scope_with_access
perform private.patch_function_body(
  'private.resolve_xometry_beta_dispatch_scope_with_access(uuid,text,uuid)',
  '92c9d6ffa705efbb2f703f83267c708f', '4fd2484f5bfe9b524f5916b7e99ec88e',
  array[
    $old$  where file_row.id = private.quote_cad_file_id(v_part.id);$old$,
    $new$  where file_row.id = v_part.cad_file_id;$new$
  ]
);

-- private.resolve_provider_dispatch_scope
perform private.patch_function_body(
  'private.resolve_provider_dispatch_scope(uuid,public.vendor_name,text)',
  '7e767a71ab733a9454f5decb2f4f62ef', '76d439c044e929c378dda9979ff4a544',
  array[
    $old$  select file_row.* into v_cad from public.job_files file_row where file_row.id = private.quote_cad_file_id(v_part.id);$old$,
    $new$  select file_row.* into v_cad from public.job_files file_row where file_row.id = v_part.cad_file_id;$new$
  ]
);

-- public.api_register_quote_request_lane
perform private.patch_function_body(
  'public.api_register_quote_request_lane(uuid,jsonb)',
  '425ececf67cb4a752ab1a552fdb65844', 'a6f07215914c1d595d29a295be2303e7',
  array[
    $old$  where id = private.quote_cad_file_id(v_part.id);$old$,
    $new$  where id = v_part.cad_file_id;$new$
  ]
);

-- public.api_authorize_provider_worker_dispatch
perform private.patch_function_body(
  'public.api_authorize_provider_worker_dispatch(uuid,uuid,jsonb,text,timestamptz)',
  '3ad07612834580a009b8b695f5e57321', '254e6ce84f67dae43d9664adf4b85673',
  array[
    $old$    union
    select private.quote_cad_file_id(part.id) from public.parts part where part.job_id = v_permit.job_id
    union$old$,
    $new$    union$new$,
    $old$    or private.quote_cad_file_id(v_part.id) is distinct from v_permit.cad_file_id$old$,
    $new$    or v_part.cad_file_id is distinct from v_permit.cad_file_id$new$
  ]
);

-- private.export_control_scan_denial
perform private.patch_function_body(
  'private.export_control_scan_denial(uuid,uuid)',
  '2d09f94e99bab7cbad823fd9c769553a', '9bbdbbd516d6cf5dd1c662b9e19aae08',
  array[
    $old$  v_cad public.job_files%rowtype;
  v_cad_id uuid;$old$,
    $new$  v_cad public.job_files%rowtype;$new$,
    $old$  v_cad_id := private.quote_cad_file_id(v_part.id);
  if v_cad_id is not null then
    select file_row.* into v_cad from public.job_files file_row where file_row.id = v_cad_id;$old$,
    $new$  if v_part.cad_file_id is not null then
    select file_row.* into v_cad from public.job_files file_row where file_row.id = v_part.cad_file_id;$new$,
    $old$      v_cad.id,$old$,
    $new$      v_part.cad_file_id,$new$
  ]
);

-- public.api_record_export_control_clean_scan
perform private.patch_function_body(
  'public.api_record_export_control_clean_scan(uuid,uuid,uuid,text,text)',
  'a3ae52b3cef0b4d05c257073ee21fbd9', 'cbe98f885fa2851b263b76a2e22c9071',
  array[
    $old$      and v_file.id in (part.cad_file_id, private.quote_cad_file_id(part.id), part.drawing_file_id)$old$,
    $new$      and v_file.id in (part.cad_file_id, part.drawing_file_id)$new$
  ]
);

-- private.job_export_scan_state
perform private.patch_function_body(
  'private.job_export_scan_state(uuid)',
  'abe0d912ad893b3767d4b818702d7f42', 'd071f97f06142efe0ffa86ac73fa3d4a',
  array[
    $old$                  private.quote_cad_file_id(part.id) = file_row.id$old$,
    $new$                  part.cad_file_id = file_row.id$new$
  ]
);

-- private.queue_export_marking_rescans
perform private.patch_function_body(
  'private.queue_export_marking_rescans(uuid)',
  '99e7ebbe734cedfa6065ef4edabd0c51', '4a0493fc7bc8c74152a0051ac6fbe889',
  array[
    $old$          and file_row.id in (private.quote_cad_file_id(part.id), part.drawing_file_id)$old$,
    $new$          and file_row.id in (part.cad_file_id, part.drawing_file_id)$new$,
    $old$              private.quote_cad_file_id(part.id) = file_row.id$old$,
    $new$              part.cad_file_id = file_row.id$new$
  ]
);
end;
$native_derived_step_restore$;

do $native_derived_step_dependents_guard$
begin
  if exists (
    select 1 from pg_catalog.pg_proc p
    where p.pronamespace in ('private'::regnamespace, 'public'::regnamespace)
      and p.prosrc like '%quote_cad_file_id%'
  ) then
    raise exception 'native-derived STEP rollback refused: a function still calls private.quote_cad_file_id; roll back 20261207110000_native_derived_step_scan_queue first'
      using errcode = '55000';
  end if;
end;
$native_derived_step_dependents_guard$;

drop function if exists private.quote_cad_file_id(uuid);
drop function if exists private.patch_function_body(text, text, text, text[]);
