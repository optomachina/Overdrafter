-- Custom vs COTS selection: user override on items and jobs, RLS, re-import
-- survival, and fabrication-quote refusal. Synthetic rows only; rolls back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(47);

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data)
values
  ('c0750000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'cots-editor@example.test', timezone('utc', now()), '{"provider":"email"}'::jsonb),
  ('c0750000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'cots-outsider@example.test', timezone('utc', now()), '{"provider":"email"}'::jsonb);

insert into public.organizations (id, name, slug)
values
  ('c0750000-0000-4000-8000-000000000010', 'COTS org', 'cots-org'),
  ('c0750000-0000-4000-8000-000000000011', 'COTS other org', 'cots-other-org');

insert into public.organization_memberships (organization_id, user_id, role)
values
  ('c0750000-0000-4000-8000-000000000010', 'c0750000-0000-4000-8000-000000000001', 'client'),
  ('c0750000-0000-4000-8000-000000000011', 'c0750000-0000-4000-8000-000000000002', 'client');

insert into public.projects (id, organization_id, owner_user_id, name)
values ('c0750000-0000-4000-8000-000000000030', 'c0750000-0000-4000-8000-000000000010', 'c0750000-0000-4000-8000-000000000001', 'COTS project');

insert into public.project_memberships (project_id, user_id, role)
values ('c0750000-0000-4000-8000-000000000030', 'c0750000-0000-4000-8000-000000000001', 'owner');

insert into public.jobs (id, organization_id, created_by, title, project_id)
values ('c0750000-0000-4000-8000-000000000020', 'c0750000-0000-4000-8000-000000000010', 'c0750000-0000-4000-8000-000000000001', 'COTS upload', 'c0750000-0000-4000-8000-000000000030');

insert into public.project_jobs (project_id, job_id, created_by)
values ('c0750000-0000-4000-8000-000000000030', 'c0750000-0000-4000-8000-000000000020', 'c0750000-0000-4000-8000-000000000001');

insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_path, original_name, normalized_name, file_kind)
values
  ('c0750000-0000-4000-8000-000000000040', 'c0750000-0000-4000-8000-000000000020', 'c0750000-0000-4000-8000-000000000010', 'c0750000-0000-4000-8000-000000000001', 'cots/pack.zip', 'Pack.zip', 'pack.zip', 'cad'),
  ('c0750000-0000-4000-8000-000000000041', 'c0750000-0000-4000-8000-000000000020', 'c0750000-0000-4000-8000-000000000010', 'c0750000-0000-4000-8000-000000000001', 'cots/bracket.sldprt', 'Bracket.SLDPRT', 'bracket', 'cad');

-- ---------------------------------------------------------------- definitions
select ok((select prosecdef from pg_catalog.pg_proc where oid = 'public.api_set_custom_or_cots(text,uuid,uuid)'::regprocedure),
  'the RPC is SECURITY DEFINER');
select is((select proconfig from pg_catalog.pg_proc where oid = 'public.api_set_custom_or_cots(text,uuid,uuid)'::regprocedure),
  array['search_path=pg_catalog'], 'the RPC pins search_path');
select ok(has_function_privilege('authenticated', 'public.api_set_custom_or_cots(text,uuid,uuid)', 'execute'),
  'authenticated can call the RPC');
select ok(not has_function_privilege('anon', 'public.api_set_custom_or_cots(text,uuid,uuid)', 'execute'),
  'anon cannot call the RPC');
select ok(not has_function_privilege('service_role', 'public.api_set_custom_or_cots(text,uuid,uuid)', 'execute'),
  'service_role cannot call the RPC');
select ok(not has_function_privilege('authenticated', 'private.job_is_marked_cots(uuid)', 'execute'),
  'the COTS helper is not callable by authenticated');
select ok(not has_function_privilege('service_role', 'private.job_is_marked_cots(uuid)', 'execute'),
  'the COTS helper is not callable by service_role');
select ok(to_regprocedure('public.job_is_marked_cots(uuid)') is null,
  'the COTS helper is not exposed in the public schema');
select ok(not has_function_privilege('authenticated', 'private.job_is_marked_reference(uuid)', 'execute'), 'the Reference helper is not callable by authenticated');
select ok(not has_function_privilege('service_role', 'private.job_is_marked_reference(uuid)', 'execute'), 'the Reference helper is not callable by service_role');
select ok(to_regprocedure('public.job_is_marked_reference(uuid)') is null, 'the Reference helper is not exposed in the public schema');
select ok(not has_function_privilege('authenticated', 'private.refuse_cots_fabrication_quote()', 'execute'),
  'the quote trigger function is not callable by authenticated');

-- ---------------------------------------------------------------- item override + re-import
create temporary table t (key text primary key, id uuid) on commit drop;
grant all on t to public;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c0750000-0000-4000-8000-000000000001","role":"authenticated"}', true);
insert into t values ('import', public.cad_import_request('c0750000-0000-4000-8000-000000000040', 'packgo_zip'));
reset role;

set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select lives_ok($$select public.cad_import_progress((select id from t where key = 'import'), 1, 2, 0)$$, 'the worker marks the import running');
insert into t select 'bracket', item_version_id from public.cad_import_resolve_item(
  (select id from t where key = 'import'), 1, 'part', 'BR-1', 'Bracket.SLDPRT', 'Bracket',
  'c0750000-0000-4000-8000-000000000041', repeat('a', 64), true, 'catalog_part_number', null, null, null);
select is((select item.is_purchased from public.items item join public.item_versions v on v.item_id = item.id where v.id = (select id from t where key = 'bracket')),
  true, 'the importer guess is purchased');
select is((select item.custom_or_cots_override from public.items item join public.item_versions v on v.item_id = item.id where v.id = (select id from t where key = 'bracket')),
  null, 'a new item has no user override');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c0750000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((public.api_set_custom_or_cots('custom', (select item_id from public.item_versions where id = (select id from t where key = 'bracket')), null) ->> 'selection'),
  'custom', 'the editor can mark a purchased item Custom');
reset role;

select is((select item.custom_or_cots_override from public.items item join public.item_versions v on v.item_id = item.id where v.id = (select id from t where key = 'bracket')),
  'custom', 'the override is stored on the item');
select is((select item.is_purchased from public.items item join public.item_versions v on v.item_id = item.id where v.id = (select id from t where key = 'bracket')),
  true, 'the importer guess is left in place');

-- Resolve the item id as the table owner: an outsider cannot read item_versions, so a
-- subquery run under their role would pass a null target instead of reaching the permission check.
insert into t select 'bracket_item', item_id from public.item_versions where id = (select id from t where key = 'bracket');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c0750000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok(
  $$select public.api_set_custom_or_cots('cots', (select id from t where key = 'bracket_item'), null)$$,
  'P0001',
  'You do not have permission to edit this part.',
  'a user outside the organization cannot change the override');
select throws_ok(
  $$select public.api_set_custom_or_cots('cots', 'c0750000-0000-4000-8000-000000000099', null)$$,
  'P0001',
  'You do not have permission to edit this part.',
  'a missing item returns the same permission error as a forbidden item');
reset role;

select is((select item.custom_or_cots_override from public.items item join public.item_versions v on v.item_id = item.id where v.id = (select id from t where key = 'bracket')),
  'custom', 'the refused call wrote nothing');

-- Re-import: the worker may ratchet is_purchased again; the override must stay.
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select lives_ok(
  $$select public.cad_import_resolve_item(
    (select id from t where key = 'import'), 1, 'part', 'BR-1', 'Bracket.SLDPRT', 'Bracket',
    'c0750000-0000-4000-8000-000000000041', repeat('b', 64), true, 'catalog_part_number', null, null, null)$$,
  'a re-import of the same purchased part is accepted');
reset role;

select is((select item.custom_or_cots_override from public.items item join public.item_versions v on v.item_id = item.id where v.id = (select id from t where key = 'bracket')),
  'custom', 'the user override survives a re-import');
select is((select item.is_purchased from public.items item join public.item_versions v on v.item_id = item.id where v.id = (select id from t where key = 'bracket')),
  true, 'the importer guess can still be purchased after re-import');

-- ---------------------------------------------------------------- job override + quote refusal
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c0750000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((public.api_set_custom_or_cots('cots', null, 'c0750000-0000-4000-8000-000000000020') ->> 'selection'),
  'cots', 'the editor can mark a plain-upload job COTS');
select throws_ok(
  $$select public.api_request_quote_scoped('c0750000-0000-4000-8000-000000000020', '{}')$$,
  'P0001',
  'cots_parts_are_not_quoted',
  'requesting a quote for a COTS job is refused');
select throws_ok(
  $$select public.api_get_xometry_beta_dispatch_scope('c0750000-0000-4000-8000-000000000020', 'inch')$$,
  'P0001',
  'cots_parts_are_not_quoted',
  'the Xometry scope RPC refuses a COTS job');
select is((public.api_request_quotes(array['c0750000-0000-4000-8000-000000000020']::uuid[]) -> 0 ->> 'reasonCode'),
  'cots_parts_are_not_quoted', 'a batch quote request returns a per-job result for a COTS job instead of aborting');
select is((public.api_request_quotes(array['c0750000-0000-4000-8000-000000000020']::uuid[]) -> 0 ->> 'status'),
  'not_requested', 'the COTS batch entry is not_requested');
reset role;

select is((select custom_or_cots_override from public.jobs where id = 'c0750000-0000-4000-8000-000000000020'),
  'cots', 'the job override is stored');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c0750000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok(
  $$select public.api_set_custom_or_cots('custom', null, 'c0750000-0000-4000-8000-000000000020')$$,
  'P0001',
  'You do not have permission to edit job c0750000-0000-4000-8000-000000000020.',
  'a user outside the organization cannot change a job override');
select throws_ok(
  $$select public.api_set_custom_or_cots('custom', null, 'c0750000-0000-4000-8000-000000000099')$$,
  'P0001',
  'You do not have permission to edit job c0750000-0000-4000-8000-000000000099.',
  'a missing job returns a permission error instead of revealing existence');
select throws_ok(
  $$select public.api_get_xometry_beta_dispatch_scope('c0750000-0000-4000-8000-000000000020', 'inch')$$,
  'P0001',
  'You do not have permission to request quotes for job c0750000-0000-4000-8000-000000000020.',
  'the scope RPC denies an outsider before revealing the job COTS selection');
select throws_ok(
  $$select public.api_get_xometry_beta_dispatch_scope('c0750000-0000-4000-8000-000000000099', 'inch')$$,
  'P0001',
  'You do not have permission to request quotes for job c0750000-0000-4000-8000-000000000099.',
  'the scope RPC returns a permission error for a missing job');
select throws_ok(
  $$select public.api_request_quote_scoped('c0750000-0000-4000-8000-000000000020', '{}')$$,
  'P0001',
  'You do not have permission to request quotes for job c0750000-0000-4000-8000-000000000020.',
  'the quote RPC denies an outsider before revealing the job COTS selection');
select throws_ok(
  $$select public.api_request_quotes(array['c0750000-0000-4000-8000-000000000020']::uuid[])$$,
  'P0001',
  'You do not have permission to request quotes for job c0750000-0000-4000-8000-000000000020.',
  'the batch RPC denies an outsider before revealing the job COTS selection');
reset role;

-- The quote_requests trigger refuses a COTS job even from a direct insert.
select throws_ok(
  $$insert into public.quote_requests (job_id, organization_id, requested_by, status, request_mode)
    values ('c0750000-0000-4000-8000-000000000020', 'c0750000-0000-4000-8000-000000000010', 'c0750000-0000-4000-8000-000000000001', 'queued', 'automatic')$$,
  'P0001',
  'cots_parts_are_not_quoted',
  'inserting a quote request for a COTS job is refused');

-- The permit trigger fires before the table constraints, so a bare job id is enough to reach it.
select throws_ok(
  $$insert into private.xometry_beta_dispatch_permits (job_id)
    values ('c0750000-0000-4000-8000-000000000020')$$,
  'P0001',
  'cots_parts_are_not_quoted',
  'inserting a dispatch permit for a COTS job is refused');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c0750000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok(
  $$select public.api_set_custom_or_cots('maybe', null, 'c0750000-0000-4000-8000-000000000020')$$,
  'P0001',
  'invalid_custom_or_cots',
  'an unknown selection is refused');
select throws_ok(
  $$select public.api_set_custom_or_cots('cots', 'c0750000-0000-4000-8000-000000000020', 'c0750000-0000-4000-8000-000000000020')$$,
  'P0001',
  'custom_or_cots_target_required',
  'the RPC requires exactly one of item or job');
reset role;


set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c0750000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is(public.api_set_custom_or_cots('reference', null, 'c0750000-0000-4000-8000-000000000020')->>'selection', 'reference', 'editor can set Reference');
select is(public.api_set_custom_or_cots('reference', (select item_id from public.item_versions where id = (select id from t where key = 'bracket')), null)->>'selection', 'reference', 'editor can set an item Reference');
select throws_ok($$select public.api_request_quote_scoped('c0750000-0000-4000-8000-000000000020', '{}')$$, 'P0001', 'reference_parts_are_not_quoted', 'Reference quote refused');
select throws_ok($$select public.api_get_xometry_beta_dispatch_scope('c0750000-0000-4000-8000-000000000020', 'inch')$$, 'P0001', 'reference_parts_are_not_quoted', 'Reference scope refused');
select is(public.api_request_quotes(array['c0750000-0000-4000-8000-000000000020']::uuid[])->0->>'reasonCode', 'reference_parts_are_not_quoted', 'Reference batch result');
reset role;
select throws_ok($$insert into private.xometry_beta_dispatch_permits (job_id) values ('c0750000-0000-4000-8000-000000000020')$$, 'P0001', 'reference_parts_are_not_quoted', 'Reference permit refused');

select throws_ok(
  $$insert into public.quote_requests (job_id, organization_id, requested_by, status, request_mode)
    values ('c0750000-0000-4000-8000-000000000020', 'c0750000-0000-4000-8000-000000000010', 'c0750000-0000-4000-8000-000000000001', 'queued', 'automatic')$$,
  'P0001', 'reference_parts_are_not_quoted', 'inserting a quote request for a Reference job is refused');

select * from finish();
rollback;
