-- Package-member native files enqueue for STEP conversion; derived STEPs still do not.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(8);

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data)
values ('00000000-0000-4000-8000-0000006f0011', 'authenticated', 'authenticated', 'pkg-native@example.test', now(), '{"provider":"email"}'::jsonb);
insert into public.organizations (id, name, slug) values ('00000000-0000-4000-8000-0000006f0001', 'Package native test', 'package-native-conversion-test');
insert into public.organization_memberships (organization_id, user_id, role)
values ('00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'client');
insert into public.jobs (id, organization_id, created_by, title, status)
values ('00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'Package', 'uploaded');

insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind)
values ('00000000-0000-4000-8000-0000006f1000', '00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'job-files', 'pkg/zip', 'assembly.zip', 'assembly', 'cad');
select is((select count(*)::int from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1000'), 0, 'a zip is not a native file and does not enqueue');

insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind, derived_from_job_file_id)
values ('00000000-0000-4000-8000-0000006f1001', '00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'job-files', 'pkg/member-prt', 'BRACKET.SLDPRT', 'bracket', 'cad', '00000000-0000-4000-8000-0000006f1000');
select is((select count(*)::int from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1001'), 1, 'a derived part member enqueues once');

insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind, derived_from_job_file_id)
values ('00000000-0000-4000-8000-0000006f1002', '00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'job-files', 'pkg/member-asm', 'FIXTURE.SLDASM', 'fixture', 'cad', '00000000-0000-4000-8000-0000006f1000');
select is((select count(*)::int from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1002'), 1, 'a derived assembly member enqueues once');

insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind, derived_from_job_file_id)
values ('00000000-0000-4000-8000-0000006f1003', '00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'job-files', 'pkg/member-step', 'BRACKET.step', 'bracket', 'cad', '00000000-0000-4000-8000-0000006f1001');
select is((select count(*)::int from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1003'), 0, 'a derived STEP still does not enqueue');

-- Backfill: a member inserted with the trigger off is queued by the migration statement.
alter table public.job_files disable trigger native_conversion_enqueue;
insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind, derived_from_job_file_id)
values ('00000000-0000-4000-8000-0000006f1004', '00000000-0000-4000-8000-0000006f0101', '00000000-0000-4000-8000-0000006f0001', '00000000-0000-4000-8000-0000006f0011', 'job-files', 'pkg/legacy', 'LEGACY.SLDPRT', 'legacy', 'cad', '00000000-0000-4000-8000-0000006f1000');
alter table public.job_files enable trigger native_conversion_enqueue;
select is((select count(*)::int from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1004'), 0, 'legacy member has no row before backfill');
insert into public.native_cad_conversions (organization_id, job_id, source_job_file_id)
select organization_id, job_id, id from public.job_files
where file_kind = 'cad' and lower(original_name) ~ '\.(sldprt|sldasm)$' and derived_from_job_file_id is not null
on conflict (source_job_file_id) do nothing;
select is((select count(*)::int from public.native_cad_conversions where source_job_file_id = '00000000-0000-4000-8000-0000006f1004'), 1, 'backfill queues the legacy member');
select is((select count(*)::int from public.native_cad_conversions where source_job_file_id in ('00000000-0000-4000-8000-0000006f1001', '00000000-0000-4000-8000-0000006f1002', '00000000-0000-4000-8000-0000006f1004')), 3, 'backfill is idempotent for members that already have a row');

select ok(not has_function_privilege('authenticated', 'public.native_conversion_enqueue()', 'execute'), 'authenticated cannot call the enqueue function');

select * from finish();
rollback;
