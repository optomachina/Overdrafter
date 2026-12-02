-- Workspace Trash (20261201210000): bulk trash/restore RPCs are for signed-in
-- users only; the purge is service_role only and the helper is private to its owner.
begin;

create extension if not exists pgtap with schema extensions;

select plan(22);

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
select ok(not has_function_privilege('anon', 'public.complete_storage_cleanup(bigint[],jsonb)', 'EXECUTE'), 'anon cannot complete cleanup');
select ok(not has_function_privilege('authenticated', 'public.complete_storage_cleanup(bigint[],jsonb)', 'EXECUTE'), 'authenticated cannot complete cleanup');
select ok(has_function_privilege('service_role', 'public.complete_storage_cleanup(bigint[],jsonb)', 'EXECUTE'), 'service role can complete cleanup');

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
