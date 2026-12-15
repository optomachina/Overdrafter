-- OVD-1251: api_record_step_structure records a STEP scan result once, for a job
-- editor, on a .step/.stp CAD file only. Synthetic fixtures only; rolls back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(22);

\set owner 12510000-0000-4000-8000-000000000001
\set outsider 12510000-0000-4000-8000-000000000002
\set unverified 12510000-0000-4000-8000-000000000003
\set org 12510000-0000-4000-8000-000000000010
\set job 12510000-0000-4000-8000-000000000020
\set step_file 12510000-0000-4000-8000-000000000031
\set stp_file 12510000-0000-4000-8000-000000000032
\set iges_file 12510000-0000-4000-8000-000000000033
\set pdf_file 12510000-0000-4000-8000-000000000034
\set missing_file 12510000-0000-4000-8000-0000000000ff
\set rpc 'public.api_record_step_structure(uuid,text)'
\set no_permission 'You do not have permission to edit this file.'
\set unverified_message 'Verify your email or sign in with Google, Microsoft, or Apple before performing this action.'

select col_type_is('public', 'job_files', 'step_structure', 'text', 'step_structure is text');
select col_is_null('public', 'job_files', 'step_structure', 'step_structure is nullable');
select col_hasnt_default('public', 'job_files', 'step_structure', 'step_structure has no default');
select is((select count(*)::int from public.job_files where step_structure is not null), 0,
  'every pre-existing job file is unscanned (null)');

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data)
select id, 'authenticated', 'authenticated', email,
  case when verified then timezone('utc', now()) end, '{"provider":"email"}'::jsonb
from (values
  (:'owner'::uuid, 'ovd1251-owner@example.test', true),
  (:'outsider'::uuid, 'ovd1251-outsider@example.test', true),
  (:'unverified'::uuid, 'ovd1251-unverified@example.test', false)
) fixture(id, email, verified);
insert into public.organizations (id, name, slug)
values (:'org', 'OVD-1251 STEP structure fixture', 'ovd1251-step-structure-fixture');
insert into public.organization_memberships (organization_id, user_id, role)
values (:'org', :'owner', 'client'), (:'org', :'unverified', 'client');
insert into public.jobs (id, organization_id, created_by, title, status)
values (:'job', :'org', :'owner', 'STEP structure fixture', 'extracting');
insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket,
                             storage_path, original_name, normalized_name, file_kind)
values
  (:'step_file', :'job', :'org', :'owner', 'job-files', 'ovd1251/1', 'Bracket.step', 'bracket', 'cad'),
  (:'stp_file', :'job', :'org', :'owner', 'job-files', 'ovd1251/2', 'PLATE.STP', 'plate', 'cad'),
  (:'iges_file', :'job', :'org', :'owner', 'job-files', 'ovd1251/3', 'frame.iges', 'frame', 'cad'),
  (:'pdf_file', :'job', :'org', :'owner', 'job-files', 'ovd1251/4', 'bracket.pdf', 'bracket', 'drawing');

select throws_ok(format('update public.job_files set step_structure = %L where id = %L', 'subassembly', :'step_file'),
  '23514', 'new row for relation "job_files" violates check constraint "job_files_step_structure_check"',
  'the check constraint rejects any value but assembly or part');

select ok(has_function_privilege('authenticated', :'rpc', 'EXECUTE'), 'authenticated can execute');
select ok(not has_function_privilege('anon', :'rpc', 'EXECUTE'), 'anon cannot execute');
select ok(not has_function_privilege('service_role', :'rpc', 'EXECUTE'), 'service_role cannot execute');
select ok(not has_function_privilege('public', :'rpc', 'EXECUTE'), 'PUBLIC cannot execute');

set local role anon;
select throws_ok(format('select public.api_record_step_structure(%L, %L)', :'step_file', 'part'),
  '42501', 'permission denied for function api_record_step_structure', 'anon call is refused');
reset role;
set local role service_role;
select throws_ok(format('select public.api_record_step_structure(%L, %L)', :'step_file', 'part'),
  '42501', 'permission denied for function api_record_step_structure', 'service_role call is refused');
reset role;

select set_config('request.jwt.claims', jsonb_build_object('sub', :'unverified', 'role', 'authenticated', 'aal', 'aal1')::text, true);
set local role authenticated;
select throws_ok(format('select public.api_record_step_structure(%L, %L)', :'step_file', 'part'),
  'P0001', :'unverified_message', 'unverified org member is refused');
reset role;

select set_config('request.jwt.claims', jsonb_build_object('sub', :'outsider', 'role', 'authenticated', 'aal', 'aal1')::text, true);
set local role authenticated;
select throws_ok(format('select public.api_record_step_structure(%L, %L)', :'step_file', 'part'),
  'P0001', :'no_permission', 'verified non-editor of the job is refused');
reset role;

select set_config('request.jwt.claims', jsonb_build_object('sub', :'owner', 'role', 'authenticated', 'aal', 'aal1')::text, true);
set local role authenticated;
select throws_ok(format('select public.api_record_step_structure(%L, %L)', :'missing_file', 'part'),
  'P0001', :'no_permission', 'unknown file id is refused like a file the caller cannot edit');
select throws_ok(format('select public.api_record_step_structure(%L, %L)', :'step_file', 'subassembly'),
  'P0001', 'invalid_step_structure', 'a structure other than assembly or part is refused');
select throws_ok(format('select public.api_record_step_structure(%L, null)', :'step_file'),
  'P0001', 'invalid_step_structure', 'a null structure is refused');
select throws_ok(format('select public.api_record_step_structure(%L, %L)', :'iges_file', 'part'),
  'P0001', 'step_structure_requires_step_file', 'a non-STEP CAD file is refused');
select throws_ok(format('select public.api_record_step_structure(%L, %L)', :'pdf_file', 'part'),
  'P0001', 'step_structure_requires_step_file', 'a drawing file is refused');

select is(public.api_record_step_structure(:'step_file', 'assembly'), 'assembly',
  'editor records assembly on a .step file');
select is(public.api_record_step_structure(:'stp_file', 'part'), 'part',
  'editor records part on an upper-case .STP file');
select is(public.api_record_step_structure(:'step_file', 'part'), 'assembly',
  'a second call with another value is a no-op that returns the stored value');
reset role;

select results_eq(
  format($q$select original_name, step_structure from public.job_files
            where job_id = %L order by storage_path$q$, :'job'),
  $q$values ('Bracket.step'::text, 'assembly'::text), ('PLATE.STP', 'part'),
            ('frame.iges', null), ('bracket.pdf', null)$q$,
  'only the two STEP files were written, and the first value stands');

select * from finish();
rollback;
