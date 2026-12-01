-- Synthetic conversion lifecycle and access checks; all changes roll back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(61);
update public.native_cad_conversions set status = 'failed' where status in ('queued', 'claimed');
insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data)
values ('00000000-0000-4000-8000-0000006e0011', 'authenticated', 'authenticated', 'native@example.test', now(), '{"provider":"email"}'::jsonb),
('00000000-0000-4000-8000-0000006e0099', 'authenticated', 'authenticated', 'native-outsider@example.test', now(), '{"provider":"email"}'::jsonb);
insert into public.organizations (id, name, slug) values ('00000000-0000-4000-8000-0000006e0001', 'Native test', 'native-conversion-test');
insert into public.organization_memberships (organization_id, user_id, role) values ('00000000-0000-4000-8000-0000006e0001', '00000000-0000-4000-8000-0000006e0011', 'client');
insert into public.jobs (id, organization_id, created_by, title, status) values ('00000000-0000-4000-8000-0000006e0101', '00000000-0000-4000-8000-0000006e0001', '00000000-0000-4000-8000-0000006e0011', 'Native', 'extracting');
insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind) values
('00000000-0000-4000-8000-0000006e1001', '00000000-0000-4000-8000-0000006e0101', '00000000-0000-4000-8000-0000006e0001', '00000000-0000-4000-8000-0000006e0011', 'job-files', 'native/1', 'bracket.SLDPRT', 'bracket', 'cad');
select is((select count(*)::int from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 1, 'native upload enqueues once');
select ok(not has_function_privilege('authenticated', 'public.native_conversion_claim(text)', 'execute'), 'authenticated cannot claim');
select ok(not has_table_privilege('authenticated', 'public.native_cad_conversions', 'insert'), 'authenticated cannot insert queue rows');
select is((select count(*)::int from public.native_conversion_claim('worker-a') where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 1, 'worker claims queued conversion');
select ok(not has_function_privilege('authenticated', 'public.native_conversion_record_resolutions(uuid, text, jsonb)', 'execute'), 'authenticated cannot record resolutions');
select ok(not has_function_privilege('anon', 'public.native_conversion_record_resolutions(uuid, text, jsonb)', 'execute'), 'anonymous cannot record resolutions');
select throws_ok(format('select public.native_conversion_record_resolutions(%L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-b', '[]'), 'P0001', 'conversion not claimed by worker', 'another worker cannot record resolutions');
select throws_ok(format('select public.native_conversion_record_resolutions(%L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', '{"name":"Pad.SLDPRT"}'), 'P0001', 'invalid reference resolutions', 'non-array resolutions rejected');
select throws_ok(format('select public.native_conversion_record_resolutions(%L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', '[1]'), 'P0001', 'invalid reference resolutions', 'non-object resolution rejected');
update public.native_cad_conversions set lease_expires_at = now() + interval '1 minute' where source_job_file_id = '00000000-0000-4000-8000-0000006e1001';
select is(public.native_conversion_record_resolutions((select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', '[{"name":"Pad Hanger Rod 1-4-20 Nylon.SLDPRT","status":"missing","tier":null},{"name":"Dolly Frame Weldment TS1.5.SLDPRT","status":"resolved","tier":"project"}]'::jsonb), 2, 'worker records resolutions');
select is((select lease_expires_at from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), now() + interval '10 minutes', 'recording extends the lease');
update public.native_cad_conversions set lease_expires_at = now() + interval '20 minutes' where source_job_file_id = '00000000-0000-4000-8000-0000006e1001';
select is(public.native_conversion_record_resolutions((select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', '[{"name":"pad hanger rod 1-4-20 nylon.sldprt","status":"resolved","tier":"owner"}]'::jsonb), 2, 'same name merges');
select is((select lease_expires_at from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), now() + interval '20 minutes', 'recording never shortens the lease');
select is((select reference_resolutions from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'),
  '[{"name":"Dolly Frame Weldment TS1.5.SLDPRT","status":"resolved","tier":"project"},{"name":"pad hanger rod 1-4-20 nylon.sldprt","status":"resolved","tier":"owner"}]'::jsonb, 'later call wins for the same name');
select throws_ok(format('select public.native_conversion_record_resolutions(%L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', '[{"name":"Caster.SLDPRT","status":"missing","referencedBy":"Dolly Configs r3.SLDASM"}]'), 'P0001', 'invalid reference resolutions', 'referencedBy as a string rejected');
do $$ begin perform public.native_conversion_record_resolutions((select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', '[{"name":"Caster.SLDPRT","status":"missing","tier":null,"referencedBy":["Dolly Configs r3.SLDASM"]}]'::jsonb); end $$;
select is((select reference_resolutions -> 2 from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'),
  '{"name":"Caster.SLDPRT","status":"missing","tier":null,"referencedBy":["Dolly Configs r3.SLDASM"]}'::jsonb, 'entry with referencedBy records');
select ok(not has_function_privilege('authenticated', 'public.native_conversion_record_export(uuid, text, text, jsonb)', 'execute'), 'authenticated cannot record exports');
select ok(not has_function_privilege('anon', 'public.native_conversion_record_export(uuid, text, text, jsonb)', 'execute'), 'anonymous cannot record exports');
select throws_ok(format('select public.native_conversion_record_export(%L, %L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-b', 'SheetMetal-Rivet', '[]'), 'P0001', 'conversion not claimed by worker', 'another worker cannot record an export');
select throws_ok(format('select public.native_conversion_record_export(%L, %L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', 'SheetMetal-Rivet', '{"name":"Dolly Deck HDPE.SLDPRT","reason":"suppressed","instances":1}'), 'P0001', 'invalid conversion export', 'non-array dropped references rejected');
select throws_ok(format('select public.native_conversion_record_export(%L, %L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', 'SheetMetal-Rivet', '[{"name":"Dolly Deck HDPE.SLDPRT","reason":"hidden","instances":1}]'), 'P0001', 'invalid conversion export', 'unknown drop reason rejected');
select throws_ok(format('select public.native_conversion_record_export(%L, %L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', 'SheetMetal-Rivet', '[{"name":"C:/CAD/Dolly Deck HDPE.SLDPRT","reason":"suppressed","instances":1}]'), 'P0001', 'invalid conversion export', 'path in a dropped name rejected');
select throws_ok(format('select public.native_conversion_record_export(%L, %L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', repeat('c', 256), '[]'), 'P0001', 'invalid conversion export', 'over-long configuration rejected');
select is(public.native_conversion_record_export((select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', 'SheetMetal-Rivet', '[{"name":"dolly frame weldment ts1.5.sldprt","reason":"suppressed","instances":1},{"name":"Dolly Deck HDPE.SLDPRT","reason":"suppressed","instances":1}]'::jsonb), 4, 'worker records an export');
select is((select reference_resolutions -> 0 from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'),
  '{"name":"Dolly Frame Weldment TS1.5.SLDPRT","status":"dropped","tier":"project","reason":"suppressed","instances":1}'::jsonb, 'dropped merges into the resolved entry and keeps its tier');
select is((select reference_resolutions -> 3 from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'),
  '{"name":"Dolly Deck HDPE.SLDPRT","status":"dropped","reason":"suppressed","instances":1,"tier":null,"jobId":null,"jobFileId":null}'::jsonb, 'unknown dropped name is appended');
select is((select exported_configuration from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'SheetMetal-Rivet', 'exported configuration recorded');
select throws_ok(format('select public.native_conversion_fail(%L, %L, %L)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-b', 'error'), 'P0001', 'conversion not claimed by worker', 'another worker cannot fail it');
select throws_ok(format('select public.native_conversion_complete(%L, %L, %L, %L, 10, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', 'wrong/output.step', repeat('a',64), '2022', '[]'), 'P0001', 'invalid conversion output', 'invalid path rejected');
select is(public.native_conversion_fail((select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', repeat('x', 2100)), 'queued', 'first failure retries');
select is((select char_length(error) from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 2000, 'error is bounded');
select is((select count(*)::int from public.native_conversion_claim('worker-a') where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 1, 'retry can be claimed');
select is((select reference_resolutions from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), '[]'::jsonb, 'a new claim resets resolutions');
select is((select exported_configuration from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), null::text, 'a new claim resets the exported configuration');
update public.native_cad_conversions set lease_expires_at = now() - interval '1 second' where source_job_file_id = '00000000-0000-4000-8000-0000006e1001';
select throws_ok(format('select public.native_conversion_record_resolutions(%L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', '[]'), 'P0001', 'conversion not claimed by worker', 'expired lease cannot record resolutions');
select lives_ok(format('select public.native_conversion_record_export(%L, %L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', '8020', '[]'), 'an expired lease still records the export, like complete');
select lives_ok((select format('select public.native_conversion_complete(%L, %L, %L, %L, 10, %L, %L::jsonb)', id, 'worker-a', 'derived/' || id || '/bracket.step', repeat('a',64), '2022', '["missing.sldprt"]') from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'completion creates STEP');
select is((select status from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'succeeded', 'conversion succeeds');
select throws_ok(format('select public.native_conversion_record_resolutions(%L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', '[]'), 'P0001', 'conversion not claimed by worker', 'unclaimed conversion cannot record resolutions');
select throws_ok(format('select public.native_conversion_record_export(%L, %L, %L, %L::jsonb)', (select id from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'worker-a', '8020', '[]'), 'P0001', 'conversion not claimed by worker', 'unclaimed conversion cannot record an export');
select is((select count(*)::int from public.job_files where derived_from_job_file_id = '00000000-0000-4000-8000-0000006e1001' and original_name = 'bracket.step'), 1, 'derived STEP references source');
select is((select cad_file_id from public.job_part_file_set('00000000-0000-4000-8000-0000006e0101') where normalized_name = 'bracket'), '00000000-0000-4000-8000-0000006e1001'::uuid, 'derived STEP does not replace source in file set');
select is((select count(*)::int from public.native_cad_conversions where job_id = '00000000-0000-4000-8000-0000006e0101'), 1, 'derived STEP does not enqueue');
-- Requeue: a job editor can convert a finished file again; the last result stays until the new run completes.
select ok(not has_function_privilege('anon', 'public.native_conversion_requeue(uuid)', 'execute'), 'anonymous cannot requeue');
select ok(has_function_privilege('authenticated', 'public.native_conversion_requeue(uuid)', 'execute'), 'authenticated may call requeue');
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000006e0099', true);
select throws_ok($sql$select public.native_conversion_requeue('00000000-0000-4000-8000-0000006e1001')$sql$, '42501', 'conversion not found', 'non-member cannot requeue');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000006e0011', true);
select is(public.native_conversion_requeue('00000000-0000-4000-8000-0000006e1001'), 'succeeded', 'a conversion that changed in the last 2 minutes is not requeued');
reset role;
select is((select status from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'succeeded', 'the cooldown leaves the conversion unchanged');
-- touch_updated_at would overwrite a backdated updated_at; the trigger change rolls back with the test.
alter table public.native_cad_conversions disable trigger touch_native_cad_conversions_updated_at;
update public.native_cad_conversions set updated_at = now() - interval '3 minutes' where source_job_file_id = '00000000-0000-4000-8000-0000006e1001';
alter table public.native_cad_conversions enable trigger touch_native_cad_conversions_updated_at;
set local role authenticated;
select is(public.native_conversion_requeue('00000000-0000-4000-8000-0000006e1001'), 'queued', 'owner requeues a succeeded conversion');
reset role;
select is((select status || ':' || attempts || ':' || coalesce(error, '-') || ':' || coalesce(claimed_by, '-') from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'queued:0:-:-', 'requeue resets status, attempts, error and claim');
select ok((select output_job_file_id is not null and missing_references = '["missing.sldprt"]'::jsonb from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'requeue keeps the last result');
set local role authenticated;
select is(public.native_conversion_requeue('00000000-0000-4000-8000-0000006e1001'), 'queued', 'a queued conversion is unchanged');
reset role;
select is((select count(*)::int from public.native_conversion_claim('worker-a') where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 1, 'requeued conversion can be claimed');
set local role authenticated;
select is(public.native_conversion_requeue('00000000-0000-4000-8000-0000006e1001'), 'claimed', 'a claimed conversion is unchanged');
reset role;
select is((select status from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'claimed', 'claimed status is kept');
select lives_ok((select format('select public.native_conversion_complete(%L, %L, %L, %L, 10, %L, %L::jsonb)', id, 'worker-a', 'derived/' || id || '/bracket-2.step', repeat('b',64), '2022', '[]') from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 'a second completion of the same conversion succeeds');
select is((select count(*)::int from public.job_files where derived_from_job_file_id = '00000000-0000-4000-8000-0000006e1001'), 2, 'each completion adds its own derived STEP');
-- deny: anon public.native_cad_conversions
set local role anon;
select throws_ok('select * from public.native_cad_conversions', '42501', null, 'anonymous cannot read conversions');
select throws_ok($sql$select public.native_conversion_requeue('00000000-0000-4000-8000-0000006e1001')$sql$, '42501', null, 'anonymous cannot execute requeue');
reset role;
-- deny: other_user public.native_cad_conversions
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000006e0099', true);
select is((select count(*)::int from public.native_cad_conversions where job_id = '00000000-0000-4000-8000-0000006e0101'), 0, 'unrelated user cannot read conversions');
reset role;
-- deny: role_boundary public.native_cad_conversions
set local role authenticated;
select throws_ok($sql$select public.native_conversion_claim('worker')$sql$, '42501', null, 'authenticated cannot claim');
reset role;
select * from finish();
rollback;
