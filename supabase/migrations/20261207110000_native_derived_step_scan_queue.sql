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
-- The body change goes through private.patch_function_body (created by
-- 20261207100000), which pins the body before and after by md5.
--
-- Rollback: supabase/rollbacks/20261207110000_native_derived_step_scan_queue.rollback.sql
set local lock_timeout = '5s';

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
select private.patch_function_body(
  'private.request_scoped_automatic_quote_impl(uuid,public.vendor_name[])',
  '4f34507db3118a1ae1e2dfa04e97ea4b', 'ef15aaf0fc93908ee7c723528bc1c6b5',
  array[
    $old$    join public.job_files cad_file on cad_file.id = part.cad_file_id$old$,
    $new$    join public.job_files cad_file on cad_file.id = private.quote_cad_file_id(part.id)$new$
  ]
);
