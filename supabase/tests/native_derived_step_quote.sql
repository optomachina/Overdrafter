-- Native-derived STEP quoting (migration 20261207100000). Synthetic fixtures; all changes roll back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(27);

update public.native_cad_conversions set status = 'failed' where status in ('queued', 'claimed');

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data)
values ('00000000-0000-4000-8000-0000006f0011', 'authenticated', 'authenticated', 'derived-step@example.test', now(), '{"provider":"email"}'::jsonb);
insert into public.organizations (id, name, slug)
values ('00000000-0000-4000-8000-0000006f0001', 'Derived step test', 'derived-step-quote-test');
insert into public.organization_memberships (organization_id, user_id, role)
values ('00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'client');
insert into public.jobs (id, organization_id, created_by, title, status)
values ('00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'Derived step', 'extracting');

-- One native part (converts), one plain STEP part, one native part that never converts.
insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind, content_sha256, trusted_content_sha256) values
('00000000-0000-4000-8000-0000006f1001', '00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'job-files', 'derived-step/native-a', 'bracket.SLDPRT', 'bracket', 'cad', repeat('a', 64), repeat('a', 64)),
('00000000-0000-4000-8000-0000006f1002', '00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'job-files', 'derived-step/plain', 'plate.step', 'plate', 'cad', repeat('b', 64), repeat('b', 64)),
('00000000-0000-4000-8000-0000006f1003', '00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'job-files', 'derived-step/native-b', 'spacer.SLDPRT', 'spacer', 'cad', repeat('c', 64), repeat('c', 64));
insert into public.parts (id, job_id, organization_id, name, normalized_key, cad_file_id) values
('00000000-0000-4000-8000-0000006f2001', '00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', 'bracket', 'bracket', '00000000-0000-4000-8000-0000006f1001'),
('00000000-0000-4000-8000-0000006f2002', '00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', 'plate', 'plate', '00000000-0000-4000-8000-0000006f1002'),
('00000000-0000-4000-8000-0000006f2003', '00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', 'spacer', 'spacer', '00000000-0000-4000-8000-0000006f1003');
insert into public.approved_part_requirements (
  part_id, organization_id, approved_by, material, finish,
  tightest_tolerance_inch, quantity, quote_quantities, applicable_vendors, spec_snapshot
) values (
  '00000000-0000-4000-8000-0000006f2001', '00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011',
  '6061-T6 Aluminum', 'As machined', 0.0050, 1, array[1], array['xometry']::public.vendor_name[],
  '{"process":"CNC milling","tightestToleranceInch":0.0050}'::jsonb
);

select ok(not has_function_privilege('anon', 'private.quote_cad_file_id(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.quote_cad_file_id(uuid)', 'execute')
  and has_function_privilege('service_role', 'private.quote_cad_file_id(uuid)', 'execute'),
  'only the service role can execute the quote CAD helper');

select ok(not has_function_privilege('anon', 'public.api_worker_quote_cad_file_id(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.api_worker_quote_cad_file_id(uuid)', 'execute')
  and has_function_privilege('service_role', 'public.api_worker_quote_cad_file_id(uuid)', 'execute'),
  'only the service role can execute the worker quote CAD RPC');
select ok((select p.prosecdef and p.proconfig = array['search_path=pg_catalog'] from pg_catalog.pg_proc p
  where p.oid = 'public.api_worker_quote_cad_file_id(uuid)'::regprocedure),
  'the worker quote CAD RPC is security definer with a pinned search path');
select is(public.api_worker_quote_cad_file_id('00000000-0000-4000-8000-0000006f2001'), '00000000-0000-4000-8000-0000006f1001'::uuid,
  'the worker RPC returns the part own CAD file before conversion');

select is(private.quote_cad_file_id('00000000-0000-4000-8000-0000006f2001'), '00000000-0000-4000-8000-0000006f1001'::uuid,
  'a native part without a conversion quotes its own CAD file');
select is(private.quote_cad_file_id('00000000-0000-4000-8000-0000006f2002'), '00000000-0000-4000-8000-0000006f1002'::uuid,
  'a STEP part quotes its own CAD file');
select is(private.quote_cad_file_id('00000000-0000-4000-8000-0000006f2003'), '00000000-0000-4000-8000-0000006f1003'::uuid,
  'a native part that has not converted quotes its own CAD file');
select is(private.quote_cad_file_id(null), null::uuid, 'no part, no file');

-- Only the first file's conversion is claimed; the other native file stays unconverted.
update public.native_cad_conversions set status = 'failed' where source_job_file_id = '00000000-0000-4000-8000-0000006f1003';
select is((select count(*)::int from public.native_conversion_claim('worker-a') where source_job_file_id = '00000000-0000-4000-8000-0000006f1001'), 1, 'worker claims the conversion');
select is(
  (select private.quote_cad_file_id('00000000-0000-4000-8000-0000006f2001')),
  '00000000-0000-4000-8000-0000006f1001'::uuid,
  'a claimed conversion does not change the quote CAD file');

-- A derived STEP row that no succeeded conversion produced is never preferred.
insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind, content_sha256, derived_from_job_file_id) values
('00000000-0000-4000-8000-0000006f1009', '00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'job-files', 'derived-step/orphan', 'spacer.step', 'spacer', 'cad', repeat('9', 64), '00000000-0000-4000-8000-0000006f1003');
select is(private.quote_cad_file_id('00000000-0000-4000-8000-0000006f2003'), '00000000-0000-4000-8000-0000006f1003'::uuid,
  'a derived STEP without a succeeded conversion is not used');

select lives_ok(format($$select public.native_conversion_complete(%L::uuid, 'worker-a', %L, %L, 4096, 'sw-test', '[]'::jsonb)$$,
  (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1001'),
  'derived/' || (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1001') || '/bracket.step',
  repeat('d', 64)), 'the worker completes the conversion');

select is((select trusted_content_sha256 from public.job_files where derived_from_job_file_id = '00000000-0000-4000-8000-0000006f1001'), repeat('d', 64),
  'completion records the converter hash as the derived STEP trusted hash');
select is((select content_sha256 from public.job_files where derived_from_job_file_id = '00000000-0000-4000-8000-0000006f1001'), repeat('d', 64),
  'completion stores the same content hash');
select is(private.quote_cad_file_id('00000000-0000-4000-8000-0000006f2001'),
  (select output_job_file_id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1001'),
  'after conversion the part quotes the derived STEP');
select is(public.api_worker_quote_cad_file_id('00000000-0000-4000-8000-0000006f2001'),
  (select output_job_file_id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1001'),
  'the worker RPC returns the derived STEP the database chose after conversion');
select is((select cad_file_id from public.parts where id = '00000000-0000-4000-8000-0000006f2001'), '00000000-0000-4000-8000-0000006f1001'::uuid,
  'the part keeps the native file as its official CAD file');

select is(private.build_quote_lane_scope_snapshot('00000000-0000-4000-8000-0000006f2001', 'xometry', 1) #>> '{part,cad,fileId}',
  (select output_job_file_id::text from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1001'),
  'the scope snapshot names the derived STEP');
select is(private.build_quote_lane_scope_snapshot('00000000-0000-4000-8000-0000006f2001', 'xometry', 1) #>> '{part,cad,sha256}', repeat('d', 64),
  'the scope snapshot carries the derived STEP trusted hash');
select is(private.build_quote_lane_scope_snapshot('00000000-0000-4000-8000-0000006f2001', 'xometry', 1) #>> '{part,cad,name}', 'bracket.step',
  'the scope snapshot names the derived STEP file');

-- Export control stays fail-closed: the derived STEP needs its own clean step_header scan.
select is(private.export_control_scan_denial('00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f2001'), 'export_scan_missing',
  'a converted part is refused until its derived STEP has a clean header scan');
select is(private.export_control_scan_denial('00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f2003'), null,
  'a native part that never converted keeps the existing native policy (verified hash only)');

set local role service_role;
select throws_ok(format($$select public.api_record_export_control_clean_scan(%L::uuid, '00000000-0000-4000-8000-0000006f2002', %L::uuid, 'step_header', %L)$$,
  '00000000-0000-4000-8000-0000006f0101', (select output_job_file_id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1001'), repeat('d', 64)),
  'P0001', 'export_scan_invalid', 'a derived STEP scan cannot be attributed to an unrelated part');
select lives_ok(format($$select public.api_record_export_control_clean_scan(%L::uuid, '00000000-0000-4000-8000-0000006f2001', %L::uuid, 'step_header', %L)$$,
  '00000000-0000-4000-8000-0000006f0101', (select output_job_file_id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1001'), repeat('d', 64)),
  'the worker records a clean header scan for the derived STEP');
select throws_ok(format($$select public.api_record_export_control_clean_scan(%L::uuid, '00000000-0000-4000-8000-0000006f2001', %L::uuid, 'step_header', %L)$$,
  '00000000-0000-4000-8000-0000006f0101', (select output_job_file_id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1001'), repeat('e', 64)),
  'P0001', 'export_content_hash_mismatch', 'a scan of different bytes than the derived STEP is rejected');
reset role;

select is(private.export_control_scan_denial('00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f2001'), null,
  'with a clean header scan the converted part clears the export gate');
select is(private.export_control_scan_denial('00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f2002'), 'export_scan_missing',
  'an uploaded STEP part is still refused without its own scan');

select * from finish();
rollback;
