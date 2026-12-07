-- Rollback for 20261207110000_native_derived_step_scan_queue.sql.
-- Drops the pending-scan listing and restores the previous body of
-- private.request_scoped_automatic_quote_impl (from 20260812044000).
-- No data changes. Scan rows the worker already recorded stay (append only).
set local lock_timeout = '5s';

drop function if exists public.native_conversion_pending_step_scans(integer, text[]);

do $native_derived_step_restore$
begin
  -- The helper only goes away with a completed rollback, so its absence means
  -- the bodies are already restored and a second pass has nothing to do.
  if pg_catalog.to_regprocedure('private.patch_function_body(text,text,text,text[])') is null then
    return;
  end if;

-- private.request_scoped_automatic_quote_impl
perform private.patch_function_body(
  'private.request_scoped_automatic_quote_impl(uuid,public.vendor_name[])',
  'ef15aaf0fc93908ee7c723528bc1c6b5', '4f34507db3118a1ae1e2dfa04e97ea4b',
  array[
    $old$    join public.job_files cad_file on cad_file.id = private.quote_cad_file_id(part.id)$old$,
    $new$    join public.job_files cad_file on cad_file.id = part.cad_file_id$new$
  ]
);
end;
$native_derived_step_restore$;
