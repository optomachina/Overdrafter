-- Native-derived STEP scan queue and automatic-quote eligibility (migration 20261207110000).
-- Synthetic fixtures; all changes roll back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(23);

update public.native_cad_conversions set status = 'failed' where status in ('queued', 'claimed');

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data)
values ('00000000-0000-4000-8000-000000700011', 'authenticated', 'authenticated', 'scan-queue@example.test', now(), '{"provider":"email"}'::jsonb);
insert into public.organizations (id, name, slug)
values ('00000000-0000-4000-8000-000000700001', 'Scan queue test', 'derived-step-scan-queue-test');
insert into public.organization_memberships (organization_id, user_id, role)
values ('00000000-0000-4000-8000-000000700001', '00000000-0000-4000-8000-000000700011', 'client');
insert into public.jobs (id, organization_id, created_by, title, status)
values ('00000000-0000-4000-8000-000000700101', '00000000-0000-4000-8000-000000700001', '00000000-0000-4000-8000-000000700011', 'Scan queue', 'extracting');

insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind, content_sha256, trusted_content_sha256) values
('00000000-0000-4000-8000-000000701001', '00000000-0000-4000-8000-000000700101', '00000000-0000-4000-8000-000000700001', '00000000-0000-4000-8000-000000700011', 'job-files', 'scan-queue/native', 'bracket.SLDPRT', 'bracket', 'cad', repeat('a', 64), repeat('a', 64)),
('00000000-0000-4000-8000-000000701002', '00000000-0000-4000-8000-000000700101', '00000000-0000-4000-8000-000000700001', '00000000-0000-4000-8000-000000700011', 'job-files', 'scan-queue/plain', 'plate.step', 'plate', 'cad', repeat('b', 64), repeat('b', 64));
insert into public.parts (id, job_id, organization_id, name, normalized_key, cad_file_id) values
('00000000-0000-4000-8000-000000702001', '00000000-0000-4000-8000-000000700101', '00000000-0000-4000-8000-000000700001', 'bracket', 'bracket', '00000000-0000-4000-8000-000000701001'),
('00000000-0000-4000-8000-000000702002', '00000000-0000-4000-8000-000000700101', '00000000-0000-4000-8000-000000700001', 'plate', 'plate', '00000000-0000-4000-8000-000000701002');

select ok(not has_function_privilege('anon', 'public.native_conversion_pending_step_scans(integer, text[])', 'execute')
  and not has_function_privilege('authenticated', 'public.native_conversion_pending_step_scans(integer, text[])', 'execute')
  and has_function_privilege('service_role', 'public.native_conversion_pending_step_scans(integer, text[])', 'execute'),
  'only the service role can list pending derived STEP scans');

select is((select count(*)::int from public.native_conversion_pending_step_scans(10) where job_id = '00000000-0000-4000-8000-000000700101'), 0,
  'nothing is pending before a conversion succeeds (an uploaded STEP is scanned by extraction, not here)');

-- Eligibility before conversion: the native file is the quote CAD file and is trusted.
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000700011', true);
select isnt(private.request_scoped_automatic_quote_impl('00000000-0000-4000-8000-000000700101', '{xometry}'::public.vendor_name[]) ->> 'reasonCode', 'files_still_verifying',
  'an unconverted part is judged by its own CAD file hash');

select is((select count(*)::int from public.native_conversion_claim('worker-a') where source_job_file_id = '00000000-0000-4000-8000-000000701001'), 1, 'worker claims the conversion');
select lives_ok(format($$select public.native_conversion_complete(%L::uuid, 'worker-a', %L, %L, 4096, 'sw-test', '[]'::jsonb)$$,
  (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-000000701001'),
  'derived/' || (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-000000701001') || '/bracket.step',
  repeat('d', 64)), 'the worker completes the conversion');

select is((select array_agg(part_id) from public.native_conversion_pending_step_scans(10) where job_id = '00000000-0000-4000-8000-000000700101'),
  array['00000000-0000-4000-8000-000000702001'::uuid],
  'the converted part is pending a derived STEP scan, once, and the uploaded STEP part is not');
select is((select job_file_id from public.native_conversion_pending_step_scans(10) where job_id = '00000000-0000-4000-8000-000000700101'),
  (select output_job_file_id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-000000701001'),
  'the pending file is the derived STEP');
select is((select count(*)::int from public.native_conversion_pending_step_scans(null) where job_id = '00000000-0000-4000-8000-000000700101'), 1,
  'a null limit uses the default');

-- Eligibility judges the derived STEP's hash, not the native file's.
update public.job_files set trusted_content_sha256 = null where derived_from_job_file_id = '00000000-0000-4000-8000-000000701001';
select is(private.request_scoped_automatic_quote_impl('00000000-0000-4000-8000-000000700101', '{xometry}'::public.vendor_name[]) ->> 'reasonCode', 'files_still_verifying',
  'a derived STEP without a verified hash keeps the part in files_still_verifying even though the native file is verified');
update public.job_files set trusted_content_sha256 = repeat('d', 64) where derived_from_job_file_id = '00000000-0000-4000-8000-000000701001';
select isnt(private.request_scoped_automatic_quote_impl('00000000-0000-4000-8000-000000700101', '{xometry}'::public.vendor_name[]) ->> 'reasonCode', 'files_still_verifying',
  'with the derived STEP verified the part passes the verification check');

-- The scan of record removes the file from the queue; the gate itself is unchanged.
select is(private.export_control_scan_denial('00000000-0000-4000-8000-000000700101', '00000000-0000-4000-8000-000000702001'), 'export_scan_missing',
  'export control still refuses the converted part before its derived STEP is scanned');
-- The part page scan state and the owner's requeue cover the file the dispatch
-- denial checks. With the uploaded STEP scanned, the unscanned derived STEP is
-- the only thing left, and it must not read as complete.
set local role service_role;
select lives_ok($$select public.api_record_export_control_clean_scan('00000000-0000-4000-8000-000000700101', '00000000-0000-4000-8000-000000702002', '00000000-0000-4000-8000-000000701002', 'step_header', repeat('b', 64))$$,
  'the uploaded STEP part gets its clean header scan');
reset role;
select is(private.job_export_scan_state('00000000-0000-4000-8000-000000700101'), 'missing',
  'the scan state reports the unscanned derived STEP, matching the dispatch denial');
select is(private.queue_export_marking_rescans('00000000-0000-4000-8000-000000700101'), 1,
  'the requeue picks up exactly the derived STEP');
select is((select payload ->> 'jobFileId' from public.work_queue
  where job_id = '00000000-0000-4000-8000-000000700101' and task_type::text = 'export_marking_rescan'),
  (select output_job_file_id::text from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-000000701001'),
  'the queued rescan names the derived STEP, not the native file');
delete from public.work_queue where job_id = '00000000-0000-4000-8000-000000700101';

set local role service_role;
select lives_ok(format($$select public.api_record_export_control_clean_scan(%L::uuid, '00000000-0000-4000-8000-000000702001', %L::uuid, 'step_header', %L)$$,
  '00000000-0000-4000-8000-000000700101', (select output_job_file_id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-000000701001'), repeat('d', 64)),
  'the worker records the clean header scan');
reset role;
select is((select count(*)::int from public.native_conversion_pending_step_scans(10) where job_id = '00000000-0000-4000-8000-000000700101'), 0,
  'a scanned derived STEP leaves the queue');
select is(private.export_control_scan_denial('00000000-0000-4000-8000-000000700101', '00000000-0000-4000-8000-000000702001'), null,
  'the unchanged gate clears the converted part once its derived STEP has a clean scan');
select is(private.job_export_scan_state('00000000-0000-4000-8000-000000700101'), 'complete',
  'the scan state is complete once the derived STEP has its scan');

-- A blocked or incomplete header never becomes a scan row. Ten such files must
-- not hide a newer converted file from the queue.
insert into public.jobs (id, organization_id, created_by, title, status)
values ('00000000-0000-4000-8000-000000700102', '00000000-0000-4000-8000-000000700001', '00000000-0000-4000-8000-000000700011', 'Scan queue stuck', 'extracting');
insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind, content_sha256, trusted_content_sha256)
select ('00000000-0000-4000-8000-0000007020' || lpad(n::text, 2, '0'))::uuid, '00000000-0000-4000-8000-000000700102', '00000000-0000-4000-8000-000000700001',
  '00000000-0000-4000-8000-000000700011', 'job-files', 'scan-queue/stuck-native-' || n, 'stuck' || n || '.SLDPRT', 'stuck' || n, 'cad', repeat('a', 64), repeat('a', 64)
from generate_series(1, 21) n;
insert into public.parts (id, job_id, organization_id, name, normalized_key, cad_file_id)
select ('00000000-0000-4000-8000-0000007030' || lpad(n::text, 2, '0'))::uuid, '00000000-0000-4000-8000-000000700102', '00000000-0000-4000-8000-000000700001',
  'stuck' || n, 'stuck' || n, ('00000000-0000-4000-8000-0000007020' || lpad(n::text, 2, '0'))::uuid
from generate_series(1, 21) n;
-- Derived STEPs 1-10 are blocked, 11-20 are settled by the worker (incomplete
-- header), 21 is the newest and sorts last.
insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind, content_sha256, trusted_content_sha256, derived_from_job_file_id)
select ('00000000-0000-4000-8000-0000007040' || lpad(n::text, 2, '0'))::uuid, '00000000-0000-4000-8000-000000700102', '00000000-0000-4000-8000-000000700001',
  '00000000-0000-4000-8000-000000700011', 'job-files', 'derived/stuck-' || n || '/stuck.step', 'stuck' || n || '.step', 'stuck' || n, 'cad', repeat('c', 64), repeat('c', 64),
  ('00000000-0000-4000-8000-0000007020' || lpad(n::text, 2, '0'))::uuid
from generate_series(1, 21) n;
update public.native_cad_conversions conversion
set status = 'succeeded', output_job_file_id = ('00000000-0000-4000-8000-0000007040' || right(conversion.source_job_file_id::text, 2))::uuid
where conversion.job_id = '00000000-0000-4000-8000-000000700102';
insert into private.job_export_marking_blocks (job_id, organization_id, part_id, job_file_id, source, patterns, content_sha256)
select '00000000-0000-4000-8000-000000700102', '00000000-0000-4000-8000-000000700001', ('00000000-0000-4000-8000-0000007030' || lpad(n::text, 2, '0'))::uuid,
  ('00000000-0000-4000-8000-0000007040' || lpad(n::text, 2, '0'))::uuid, 'step_header', array['ITAR'], repeat('c', 64)
from generate_series(1, 10) n;

select is((select count(*)::int from public.native_conversion_pending_step_scans(100, '{}') where job_id = '00000000-0000-4000-8000-000000700102'), 11,
  'files with an open step_header marking block are not listed');
select is((select count(*)::int from public.native_conversion_pending_step_scans(100, '{}')
  where job_file_id in (select ('00000000-0000-4000-8000-0000007040' || lpad(n::text, 2, '0'))::uuid from generate_series(1, 10) n)), 0,
  'a blocked file is never listed again, so it cannot hold a queue slot');
select is((select count(*)::int from private.job_file_export_scans where job_id = '00000000-0000-4000-8000-000000700102'), 0,
  'no scan row exists for a blocked file, so it cannot be treated as clean');

-- Ten incomplete (settled) files ahead of a newer file do not hide it.
select ok((select array_agg(job_file_id) from public.native_conversion_pending_step_scans(1,
  (select array_agg(('00000000-0000-4000-8000-0000007040' || lpad(n::text, 2, '0')) || ':' || repeat('c', 64)) from generate_series(11, 20) n))
  where job_id = '00000000-0000-4000-8000-000000700102') = array['00000000-0000-4000-8000-000000704021'::uuid],
  'with ten blocked and ten settled files ahead of it, the newer converted file is still listed with limit 1');

select * from finish();
rollback;
