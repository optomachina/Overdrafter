-- OVD-1152: synthetic grant visibility and rollback, in a disposable database.
begin;
select plan(8);
\set meter_fixture_limit 20
\ir fixtures/free_quote_meter_setup.inc

insert into private.xometry_beta_quantity_grants
  (organization_id, job_id, requested_quantity, scope_version, scope_fingerprint,
   grant_reason, granted_by_actor, granted_by_role)
select organization_id, job_id, 10, 1, 'synthetic-fingerprint',
  'synthetic grant', 'fixture actor', 'fixture'
from free_meter_fixture.context;

select free_meter_fixture.set_identity((select user_id from free_meter_fixture.context));
set local role authenticated;
select is(public.api_get_quantity_scope('00000000-0000-4000-8000-000000008813') -> 'grantedQuantity',
  '10'::jsonb, 'job editor receives the request grant quantity');
select is(public.api_get_quantity_scope('00000000-0000-4000-8000-000000008813') ->> 'grant',
  'request', 'the quantity belongs to the selected request grant');
select is(public.api_get_quantity_scope('00000000-0000-4000-8000-000000008821') -> 'grantedQuantity',
  'null'::jsonb, 'another job without a grant returns JSON null');
reset role;

insert into auth.users (id, aud, role, email, email_confirmed_at)
values ('00000000-0000-4000-8000-000000001152', 'authenticated', 'authenticated',
  'ovd1152-other@example.test', timezone('utc', now()));
select free_meter_fixture.set_identity('00000000-0000-4000-8000-000000001152');
set local role authenticated;
select throws_like($$select public.api_get_quantity_scope('00000000-0000-4000-8000-000000008813')$$,
  'You do not have permission to request quotes for job %', 'another user cannot read the grant');
reset role;
select ok(not pg_catalog.has_function_privilege('anon', 'public.api_get_quantity_scope(uuid)', 'EXECUTE')
  and pg_catalog.has_function_privilege('authenticated', 'public.api_get_quantity_scope(uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('service_role', 'public.api_get_quantity_scope(uuid)', 'EXECUTE'),
  'RPC execute privileges remain unchanged');
select ok((select prosecdef and proconfig = array['search_path=pg_catalog'] from pg_catalog.pg_proc
  where oid = 'public.api_get_quantity_scope(uuid)'::regprocedure),
  'RPC remains a security definer with the pinned search path');

select free_meter_fixture.set_identity((select user_id from free_meter_fixture.context));
savepoint ovd1152_rollback;
\ir fixtures/ovd1152_quantity_scope_rollback.inc
select (not (public.api_get_quantity_scope('00000000-0000-4000-8000-000000008813') ? 'grantedQuantity'))::text
  as old_shape,
  (public.api_get_quantity_scope('00000000-0000-4000-8000-000000008813') ->> 'grant') as old_grant \gset
rollback to savepoint ovd1152_rollback;
release savepoint ovd1152_rollback;
select ok(:'old_shape'::boolean, 'rollback restores the old JSON shape');
select is(:'old_grant'::text, 'request'::text, 'rollback preserves request grant behavior');
select * from finish();
rollback;
