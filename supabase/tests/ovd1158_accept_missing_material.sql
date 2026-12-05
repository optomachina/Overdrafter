-- OVD-1158: synthetic records; all changes, including the rollback drill, are transactional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(40);

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data) values
 ('11580000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'ovd1158@example.test', now(), '{"provider":"email"}');
insert into public.organizations (id, name, slug) values
 ('11580000-0000-4000-8000-000000000003', 'Synthetic', 'ovd1158');
insert into public.organization_memberships (organization_id, user_id, role) values
 ('11580000-0000-4000-8000-000000000003', '11580000-0000-4000-8000-000000000001', 'client');
insert into public.jobs (id, organization_id, created_by, title, status) values
 ('11580000-0000-4000-8000-000000000004', '11580000-0000-4000-8000-000000000003', '11580000-0000-4000-8000-000000000001', 'Synthetic', 'ready_to_quote');
insert into public.parts (id, job_id, organization_id, name, normalized_key) values
 ('11580000-0000-4000-8000-000000000005', '11580000-0000-4000-8000-000000000004', '11580000-0000-4000-8000-000000000003', 'Synthetic', 'ovd1158');
select set_config('request.jwt.claims', '{"sub":"11580000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_notes => 'Deburr', p_confirm_request_details => true)$q$, 'notes-only save with omitted material succeeds');
reset role;
select is((select material from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000005'), '', 'missing material stays empty');
select is((select spec_snapshot ->> 'notes' from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000005'), 'Deburr', 'notes persist');
select ok((select not (spec_snapshot #> '{projectPartProperties,overrides}' ?| array['material','description','process']) from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000005'), 'no material, description, or process override');
select ok((select request_details_saved_at is not null from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000005'), 'explicit-save marker remains supported');
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_material => null)$q$, 'null material succeeds');
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_material => '')$q$, 'empty material succeeds');
select throws_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_material => '   ')$q$, 'P0001', 'Material is required for manufacturing quote requests.', 'explicit whitespace-only material remains invalid');
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_description => 'Untitled part', p_material => 'Unknown material')$q$, 'placeholders are accepted without existing overrides');
reset role;
select ok((select not (spec_snapshot #> '{projectPartProperties,overrides}' ?| array['material','description']) and material = '' and description is null from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000005'), 'placeholders create no overrides or stored values');
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_description => '  uNtItLeD pArT  ', p_material => '  uNkNoWn MaTeRiAl  ')$q$, 'padded mixed-case placeholders are accepted');
reset role;
select ok((select not (spec_snapshot #> '{projectPartProperties,overrides}' ?| array['material','description']) and material = '' and description is null from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000005'), 'padded mixed-case placeholders create no overrides');
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_description => 'Mounting bracket', p_material => '  6061 Aluminum  ')$q$, 'typed material and description succeed');
reset role;
select is((select material from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000005'), '6061 Aluminum', 'typed material persists');
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_notes => 'Notes only', p_untouched_fields => array['description','material','process'])$q$, 'notes-only save preserves existing overrides');
reset role;
select ok((select material = '6061 Aluminum' and description = 'Mounting bracket' and spec_snapshot #>> '{projectPartProperties,overrides,material}' = '6061 Aluminum' and spec_snapshot #>> '{projectPartProperties,overrides,description}' = 'Mounting bracket' and spec_snapshot ->> 'notes' = 'Notes only' from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000005'), 'notes-only save retains stored values and overrides');
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_description => 'Untitled part', p_material => 'Unknown material')$q$, 'old client placeholders are accepted');
reset role;
select ok((select material = '6061 Aluminum' and description = 'Mounting bracket' and spec_snapshot #>> '{projectPartProperties,overrides,material}' = '6061 Aluminum' and spec_snapshot #>> '{projectPartProperties,overrides,description}' = 'Mounting bracket' from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000005'), 'placeholders preserve existing values and overrides');
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_description => '', p_material => null, p_untouched_fields => array['description','material','process'])$q$, 'explicitly untouched fields preserve overrides');
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_description => null, p_material => '', p_untouched_fields => array['description','material','process'])$q$, 'untouched null and empty fields preserve overrides');
reset role;
select ok((select material = '6061 Aluminum' and description = 'Mounting bracket' and spec_snapshot #>> '{projectPartProperties,overrides,material}' = '6061 Aluminum' and spec_snapshot #>> '{projectPartProperties,overrides,description}' = 'Mounting bracket' from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000005'), 'null and empty inputs retain values and overrides');
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_description => ' UNTITLED PART ', p_material => ' UNKNOWN MATERIAL ', p_process => 'CNC')$q$, 'padded uppercase placeholders preserve typed values and process can be set');
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_notes => 'Omitted process', p_untouched_fields => array['description','material','process'])$q$, 'notes-only save with existing process override succeeds');
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_process => null, p_untouched_fields => array['description','material','process'])$q$, 'untouched null process preserves existing override');
reset role;
select ok((select material = '6061 Aluminum' and description = 'Mounting bracket' and spec_snapshot #>> '{projectPartProperties,overrides,process}' = 'CNC' and spec_snapshot ->> 'process' = 'CNC' from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000005'), 'padded placeholders and omitted or null process preserve existing overrides');
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_description => null, p_material => '', p_process => null)$q$, 'explicit null and empty clear values without the untouched signal');
reset role;
select ok((select description is null and material = '' and spec_snapshot ->> 'process' is null from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000005'), 'explicit clears do not restore prior values');
set local role authenticated;
select throws_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_material => '   ')$q$, 'P0001', 'Material is required for manufacturing quote requests.', 'whitespace-only material remains invalid with an existing value');
reset role;
select ok(not has_function_privilege('anon', 'public.api_update_client_part_request(uuid,text[],text,text,text,text,text,text,text,text,numeric,text,text,integer,integer[],date,jsonb,jsonb,jsonb,jsonb,boolean,boolean,text[])', 'execute'), 'anonymous execution remains revoked');
select is((select proconfig from pg_proc where oid = 'public.api_update_client_part_request(uuid,text[],text,text,text,text,text,text,text,text,numeric,text,text,integer,integer[],date,jsonb,jsonb,jsonb,jsonb,boolean,boolean,text[])'::regprocedure), array['search_path=pg_catalog'], 'search path remains restricted');
-- A saved default is retained when an older client sends placeholders or no material.
insert into public.jobs (id, organization_id, created_by, title, status) values
 ('11580000-0000-4000-8000-000000000006', '11580000-0000-4000-8000-000000000003', '11580000-0000-4000-8000-000000000001', 'Synthetic default', 'ready_to_quote');
insert into public.parts (id, job_id, organization_id, name, normalized_key) values
 ('11580000-0000-4000-8000-000000000007', '11580000-0000-4000-8000-000000000006', '11580000-0000-4000-8000-000000000003', 'Synthetic default', 'ovd1158-default');
insert into public.drawing_extractions (part_id, organization_id, extractor_version, extraction) values
 ('11580000-0000-4000-8000-000000000007', '11580000-0000-4000-8000-000000000003', 'synthetic', '{"description":"Bracket","material":{"normalized":"7075"}}');
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000006', p_requested_service_kinds => array['manufacturing_quote'], p_description => 'Untitled part', p_material => 'Unknown material')$q$, 'placeholders defer to real defaults');
reset role;
select ok((select material = '7075' and description = 'Bracket' and not (spec_snapshot #> '{projectPartProperties,overrides}' ?| array['material','description']) from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000007'), 'real defaults remain and placeholders create no overrides');
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000006', p_requested_service_kinds => array['manufacturing_quote'], p_material => null, p_untouched_fields => array['description','material','process'])$q$, 'untouched material defers to the saved default');
reset role;
select ok((select material = '7075' and not (spec_snapshot #> '{projectPartProperties,overrides}' ? 'material') from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000007'), 'null material creates no override over a real default');
-- Seed a synthetic process default and verify omitted and null inputs do not mask it.
update public.approved_part_requirements
set spec_snapshot = jsonb_set(spec_snapshot, '{projectPartProperties,defaults,process}', '"Milling"'::jsonb)
where part_id = '11580000-0000-4000-8000-000000000007';
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000006', p_requested_service_kinds => array['manufacturing_quote'], p_notes => 'Default process', p_untouched_fields => array['description','material','process'])$q$, 'notes-only save with process default succeeds');
reset role;
select ok((select not (spec_snapshot #> '{projectPartProperties,overrides}' ? 'process') and spec_snapshot ->> 'process' = 'Milling' from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000007'), 'omitted process creates no override over the default');
set local role authenticated;
select lives_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000006', p_requested_service_kinds => array['manufacturing_quote'], p_process => null, p_untouched_fields => array['description','material','process'])$q$, 'untouched null process succeeds with a default');
reset role;
select ok((select not (spec_snapshot #> '{projectPartProperties,overrides}' ? 'process') and spec_snapshot ->> 'process' = 'Milling' from public.approved_part_requirements where part_id = '11580000-0000-4000-8000-000000000007'), 'null process creates no override over the default');
savepoint rollback_drill;
\ir fixtures/ovd1158_rollback.inc
select is((select md5(prosrc) from pg_proc where oid = 'public.api_update_client_part_request(uuid,text[],text,text,text,text,text,text,text,text,numeric,text,text,integer,integer[],date,jsonb,jsonb,jsonb,jsonb,boolean,boolean)'::regprocedure), '6c3f5b1ecb184add7b18aa60e7f8ed8f', 'rollback restores exact OVD-1171 body');
set local role authenticated;
select throws_ok($q$select public.api_update_client_part_request(p_job_id => '11580000-0000-4000-8000-000000000004', p_requested_service_kinds => array['manufacturing_quote'], p_material => '')$q$, 'P0001', 'Material is required for manufacturing quote requests.', 'rollback restores rejection of missing material');
reset role;
rollback to savepoint rollback_drill;
select * from finish();
rollback;
