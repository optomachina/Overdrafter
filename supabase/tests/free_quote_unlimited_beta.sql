-- Plan PR 5: beta-allowlisted users get unlimited free quotes; everyone else keeps the limit.
-- Rolls back its synthetic fixtures.
begin;
select no_plan();
\set meter_fixture_limit 1
\ir fixtures/free_quote_meter_setup.inc

select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid='private.free_quote_unlimited_users'::regclass),'allowlist RLS forced');
select ok(not has_table_privilege('authenticated','private.free_quote_unlimited_users','SELECT'),'clients cannot read the allowlist');
select ok(not has_table_privilege('authenticated','private.free_quote_unlimited_users','INSERT'),'clients cannot join the allowlist');
select ok(not has_table_privilege('anon','private.free_quote_unlimited_users','SELECT'),'anon cannot read the allowlist');
select ok(has_table_privilege('service_role','private.free_quote_unlimited_users','INSERT'),'service role manages the allowlist');
select ok(not has_function_privilege('authenticated','private.free_quote_unlimited_user(uuid)','EXECUTE'),'clients cannot probe the allowlist');

create temporary table unlimited_cases(name text primary key, request_id uuid not null);
insert into unlimited_cases values ('first', free_meter_fixture.new_request());
select is((select state from private.quote_access_admissions where quote_request_id=(select request_id from unlimited_cases where name='first')),'reserved','normal user holds the one slot');
select is((select free_quote_unlimited from public.quote_requests where id=(select request_id from unlimited_cases where name='first')),false,'normal request is not marked');
select throws_ok($$select free_meter_fixture.new_request()$$,'P0001','free_allowance_unavailable','normal user is blocked at the limit');
select free_meter_fixture.set_identity((select user_id from free_meter_fixture.context));
select is(private.free_quote_capacity((select job_id from free_meter_fixture.context))->>'remaining','0','normal user sees zero remaining');
select is(private.free_quote_capacity((select job_id from free_meter_fixture.context))->>'unlimited','false','normal user is not unlimited');

insert into private.free_quote_unlimited_users(user_id, note) select user_id, 'fixture beta user' from free_meter_fixture.context;
insert into unlimited_cases values ('beta-1', free_meter_fixture.new_request()), ('beta-2', free_meter_fixture.new_request());
select is((select count(*)::integer from public.quote_requests where id in (select request_id from unlimited_cases where name like 'beta-%') and free_quote_unlimited),2,'beta requests are admitted past the limit and marked');
select free_meter_fixture.set_identity((select user_id from free_meter_fixture.context));
select is(private.free_quote_capacity((select job_id from free_meter_fixture.context))->>'unlimited','true','beta user is unlimited');
select ok(private.free_quote_capacity((select job_id from free_meter_fixture.context))->'remaining'='null'::jsonb,'beta user has no remaining count to show');
select is(private.free_quote_capacity((select job_id from free_meter_fixture.context))->>'reservedCount','1','beta requests do not count against the bucket');

delete from private.free_quote_unlimited_users where user_id=(select user_id from free_meter_fixture.context);
select throws_ok($$select free_meter_fixture.new_request()$$,'P0001','free_allowance_unavailable','removing the allowlist entry restores the limit');

select * from finish();
rollback;
