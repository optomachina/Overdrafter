-- Workspace Trash (20261201210000): bulk trash/restore RPCs are for signed-in
-- users only; the purge is service_role only and the helper is private to its owner.
begin;

create extension if not exists pgtap with schema extensions;

select plan(35);

select ok(
  not has_function_privilege('anon', 'public.api_trash_items(uuid[],uuid[])', 'EXECUTE'),
  'anon cannot execute api_trash_items'
);
select ok(
  has_function_privilege('authenticated', 'public.api_trash_items(uuid[],uuid[])', 'EXECUTE'),
  'authenticated can execute api_trash_items'
);
select ok(
  not has_function_privilege('anon', 'public.api_restore_items(uuid[],uuid[])', 'EXECUTE'),
  'anon cannot execute api_restore_items'
);
select ok(
  has_function_privilege('authenticated', 'public.api_restore_items(uuid[],uuid[])', 'EXECUTE'),
  'authenticated can execute api_restore_items'
);

select ok(not has_function_privilege('anon', 'public.api_delete_trashed_project(uuid)', 'EXECUTE'), 'anon cannot delete trashed projects');
select ok(has_function_privilege('authenticated', 'public.api_delete_trashed_project(uuid)', 'EXECUTE'), 'authenticated can request trashed project deletion');

select ok(
  not has_function_privilege('anon', 'public.purge_expired_trash(interval,integer)', 'EXECUTE'),
  'anon cannot execute purge_expired_trash'
);
select ok(
  not has_function_privilege('authenticated', 'public.purge_expired_trash(interval,integer)', 'EXECUTE'),
  'authenticated cannot execute purge_expired_trash'
);
select ok(
  has_function_privilege('service_role', 'public.purge_expired_trash(interval,integer)', 'EXECUTE'),
  'service_role can execute purge_expired_trash'
);

select ok(
  not has_function_privilege('anon', 'private.trash_hard_delete_jobs(uuid[])', 'EXECUTE'),
  'anon cannot execute trash_hard_delete_jobs'
);
select ok(
  not has_function_privilege('authenticated', 'private.trash_hard_delete_jobs(uuid[])', 'EXECUTE'),
  'authenticated cannot execute trash_hard_delete_jobs'
);
select ok(
  not has_function_privilege('service_role', 'private.trash_hard_delete_jobs(uuid[])', 'EXECUTE'),
  'service_role cannot execute trash_hard_delete_jobs directly'
);

select ok(not has_table_privilege('anon', 'private.storage_cleanup_queue', 'SELECT'), 'anon cannot read cleanup queue');
select ok(not has_table_privilege('authenticated', 'private.storage_cleanup_queue', 'SELECT'), 'authenticated cannot read cleanup queue');
select ok(not has_function_privilege('anon', 'public.claim_storage_cleanup(integer)', 'EXECUTE'), 'anon cannot claim cleanup');
select ok(not has_function_privilege('authenticated', 'public.claim_storage_cleanup(integer)', 'EXECUTE'), 'authenticated cannot claim cleanup');
select ok(has_function_privilege('service_role', 'public.claim_storage_cleanup(integer)', 'EXECUTE'), 'service role can claim cleanup');
select ok(not has_function_privilege('anon', 'public.complete_storage_cleanup(bigint[],jsonb,bigint[])', 'EXECUTE'), 'anon cannot complete cleanup');
select ok(not has_function_privilege('authenticated', 'public.complete_storage_cleanup(bigint[],jsonb,bigint[])', 'EXECUTE'), 'authenticated cannot complete cleanup');
select ok(has_function_privilege('service_role', 'public.complete_storage_cleanup(bigint[],jsonb,bigint[])', 'EXECUTE'), 'service role can complete cleanup');

-- Legacy rows receive a full retention period from cutover.
insert into auth.users (id, aud, role, email, email_confirmed_at) values
 ('c0000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'trash-owner@example.test', now()),
 ('c0000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'trash-other@example.test', now());
insert into public.organizations (id, name, slug) values ('c0000000-0000-4000-8000-000000000003', 'Trash test', 'trash-test');
insert into public.organization_memberships (organization_id, user_id, role) values ('c0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'client');
insert into public.projects (id, organization_id, owner_user_id, name, archived_at) values
 ('c0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'Project', now() - interval '1 day');
insert into public.project_memberships (project_id, user_id, role) values ('c0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000001', 'owner');
insert into public.jobs (id, organization_id, created_by, title, archived_at) values
 ('c0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'Legacy', now() - interval '90 days'),
 ('c0000000-0000-4000-8000-000000000006', 'c0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'Together', now() - interval '1 day');
insert into public.project_jobs (project_id, job_id, created_by) values
 ('c0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000001'),
 ('c0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000006', 'c0000000-0000-4000-8000-000000000001');
select is(jsonb_array_length(private.trash_hard_delete_jobs(array['c0000000-0000-4000-8000-000000000005'::uuid])->'deletedJobIds'), 0, 'legacy job is not a purge candidate');
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal1"}', true);
select is(jsonb_array_length(public.api_trash_items(array[]::uuid[], array['c0000000-0000-4000-8000-000000000004'::uuid])->'failures'), 1, 'foreign archived project is rejected');
select set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal1"}', true);
select public.api_restore_items(array[]::uuid[], array['c0000000-0000-4000-8000-000000000004'::uuid]);
select ok((select archived_at is not null from public.jobs where id = 'c0000000-0000-4000-8000-000000000005'), 'independently trashed job stays in Trash');
select ok((select archived_at is null from public.jobs where id = 'c0000000-0000-4000-8000-000000000006'), 'job trashed with project is restored');

-- Cleanup queue fences references to pending, claimed, and removed objects.
insert into private.storage_cleanup_queue (storage_bucket, storage_path, source, claimed_at, done_at) values
 ('job-files', 'fence-pending', 'test', null, null),
 ('job-files', 'fence-claimed', 'test', now(), null),
 ('job-files', 'fence-removed', 'test', null, now());
insert into public.organization_file_blobs (organization_id, content_sha256, storage_path)
values ('c0000000-0000-4000-8000-000000000003', 'fence-pending', 'fence-pending');
select is((select last_error from private.storage_cleanup_queue where storage_path = 'fence-pending'), 're-referenced', 'pending cleanup is spared');
select throws_ok($$ insert into public.organization_file_blobs (organization_id, content_sha256, storage_path) values ('c0000000-0000-4000-8000-000000000003', 'fence-claimed', 'fence-claimed') $$, 'P0001', 'storage_cleanup_in_progress', 'claimed cleanup blocks reference');
select throws_ok($$ insert into public.organization_file_blobs (organization_id, content_sha256, storage_path) values ('c0000000-0000-4000-8000-000000000003', 'fence-removed', 'fence-removed') $$, 'P0001', 'file_upload_object_missing', 'removed object blocks reference');

insert into public.projects (id, organization_id, owner_user_id, name) values
 ('c0000000-0000-4000-8000-000000000010', 'c0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'A'),
 ('c0000000-0000-4000-8000-000000000011', 'c0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'B');
insert into public.project_memberships (project_id, user_id, role) values
 ('c0000000-0000-4000-8000-000000000010', 'c0000000-0000-4000-8000-000000000001', 'owner'),
 ('c0000000-0000-4000-8000-000000000011', 'c0000000-0000-4000-8000-000000000001', 'owner');
insert into public.jobs (id, organization_id, created_by, title, archived_at) values
 ('c0000000-0000-4000-8000-000000000012', 'c0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'Shared', null),
 ('c0000000-0000-4000-8000-000000000013', 'c0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'Independent', now() - interval '1 hour');
insert into public.project_jobs (project_id, job_id, created_by)
select p.id, j.id, 'c0000000-0000-4000-8000-000000000001' from public.projects p cross join public.jobs j
where p.id in ('c0000000-0000-4000-8000-000000000010', 'c0000000-0000-4000-8000-000000000011')
  and j.id in ('c0000000-0000-4000-8000-000000000012', 'c0000000-0000-4000-8000-000000000013');
select public.api_archive_project('c0000000-0000-4000-8000-000000000010');
select public.api_archive_project('c0000000-0000-4000-8000-000000000011');
select is((select count(*) from private.job_trash_causes where job_id = 'c0000000-0000-4000-8000-000000000012'), 2::bigint, 'both projects recorded');
select public.api_unarchive_project('c0000000-0000-4000-8000-000000000010');
select ok((select archived_at is null from public.jobs where id = 'c0000000-0000-4000-8000-000000000012'), 'restore A restores shared job');
select public.api_unarchive_project('c0000000-0000-4000-8000-000000000011');
select ok((select archived_at is not null from public.jobs where id = 'c0000000-0000-4000-8000-000000000013'), 'independent job remains trashed');
select public.api_archive_project('c0000000-0000-4000-8000-000000000010');
select public.api_archive_project('c0000000-0000-4000-8000-000000000011');
select public.api_unarchive_project('c0000000-0000-4000-8000-000000000011');
select ok((select archived_at is null from public.jobs where id = 'c0000000-0000-4000-8000-000000000012'), 'restore B restores shared job');
select public.api_unarchive_project('c0000000-0000-4000-8000-000000000010');
select ok((select archived_at is not null from public.jobs where id = 'c0000000-0000-4000-8000-000000000013'), 'independent job remains trashed in reverse order');
select is((select count(*) from private.job_trash_causes where job_id = 'c0000000-0000-4000-8000-000000000012'), 0::bigint, 'restored job has no causes');

-- Unauthenticated callers are refused before any item is touched.
set local role authenticated;
select set_config('request.jwt.claims', '{}', true);
select throws_ok(
  $$ select public.api_trash_items(array[gen_random_uuid()], array[]::uuid[]) $$,
  null,
  'api_trash_items requires verified auth'
);
select throws_ok(
  $$ select public.api_restore_items(array[gen_random_uuid()], array[]::uuid[]) $$,
  null,
  'api_restore_items requires verified auth'
);
reset role;

select * from finish();

rollback;
