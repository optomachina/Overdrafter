-- OVD-1171: synthetic only. The rollback drill remains inside this transaction.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(21);
savepoint rollback_drill;
\ir fixtures/ovd1158_rollback.inc
\ir fixtures/ovd1171_rollback.inc
select hasnt_column('public','approved_part_requirements','request_details_saved_at','rollback removes marker');
select hasnt_column('public','drawing_extractions','content_read_at','rollback removes read timestamp');
select is((select md5(prosrc) from pg_proc where oid = 'public.api_update_client_part_request(uuid,text[],text,text,text,text,text,text,text,text,numeric,text,text,integer,integer[],date,jsonb,jsonb,jsonb,jsonb,boolean)'::regprocedure), '2f184e048127be1ae423d906cda314bb', 'rollback restores public.api_update_client_part_request');
select is((select md5(prosrc) from pg_proc where oid = 'public.api_list_client_part_metadata(uuid[])'::regprocedure), 'a195ef0e6fa0d766369b404638832123', 'rollback restores public.api_list_client_part_metadata');
select is((select md5(prosrc) from pg_proc where oid = 'public.api_auto_approve_job_requirements(uuid)'::regprocedure), '44e892cb7312b93d520b4769b7f77544', 'rollback restores public.api_auto_approve_job_requirements');
-- Apply the migration over a synthetic pre-existing row and verify it is untouched.
insert into auth.users (id,aud,role,email,email_confirmed_at,raw_app_meta_data) values
 ('11710000-0000-4000-8000-000000000011','authenticated','authenticated','ovd1171-legacy@example.test',now(),'{"provider":"email"}');
insert into public.organizations (id,name,slug) values ('11710000-0000-4000-8000-000000000012','Legacy synthetic','ovd1171-legacy');
insert into public.jobs (id,organization_id,created_by,title,status) values ('11710000-0000-4000-8000-000000000013','11710000-0000-4000-8000-000000000012','11710000-0000-4000-8000-000000000011','Legacy synthetic','ready_to_quote');
insert into public.parts (id,job_id,organization_id,name,normalized_key) values ('11710000-0000-4000-8000-000000000014','11710000-0000-4000-8000-000000000013','11710000-0000-4000-8000-000000000012','Legacy part','legacy');
insert into public.drawing_extractions (part_id,organization_id,extractor_version,extraction,updated_at) values ('11710000-0000-4000-8000-000000000014','11710000-0000-4000-8000-000000000012','synthetic','{}','2020-01-01 00:00:00+00');
create temp table legacy_extraction_before as select updated_at from public.drawing_extractions where part_id = '11710000-0000-4000-8000-000000000014';
\ir ../migrations/20261204230000_ovd1171_request_details_saved_marker.sql
select is((select updated_at from public.drawing_extractions where part_id = '11710000-0000-4000-8000-000000000014'),(select updated_at from legacy_extraction_before),'migration preserves existing extraction updated_at');
select is((select content_read_at from public.drawing_extractions where part_id = '11710000-0000-4000-8000-000000000014'),null::timestamptz,'migration leaves existing content read time null');
rollback to savepoint rollback_drill;
insert into auth.users (id,aud,role,email,email_confirmed_at,raw_app_meta_data) values
 ('11710000-0000-4000-8000-000000000001','authenticated','authenticated','ovd1171-editor@example.test',now(),'{"provider":"email"}'),
 ('11710000-0000-4000-8000-000000000002','authenticated','authenticated','ovd1171-outsider@example.test',now(),'{"provider":"email"}');
insert into public.organizations (id,name,slug) values ('11710000-0000-4000-8000-000000000003','Synthetic','ovd1171');
insert into public.organization_memberships (organization_id,user_id,role) values ('11710000-0000-4000-8000-000000000003','11710000-0000-4000-8000-000000000001','client');
insert into public.jobs (id,organization_id,created_by,title,status) values ('11710000-0000-4000-8000-000000000004','11710000-0000-4000-8000-000000000003','11710000-0000-4000-8000-000000000001','Synthetic','ready_to_quote');
insert into public.parts (id,job_id,organization_id,name,normalized_key) values ('11710000-0000-4000-8000-000000000005','11710000-0000-4000-8000-000000000004','11710000-0000-4000-8000-000000000003','Part A','a');
insert into public.drawing_extractions (part_id,organization_id,extractor_version,extraction,content_read_at) values ('11710000-0000-4000-8000-000000000005','11710000-0000-4000-8000-000000000003','synthetic','{"material":{"normalized":"6061"},"reviewFields":["partNumber"]}',now() - interval '1 day');
select set_config('request.jwt.claims','{"sub":"11710000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal1"}',true);
set local role authenticated;
select public.api_update_client_part_request(p_job_id => '11710000-0000-4000-8000-000000000004',p_material => '6061');
reset role;
select is((select request_details_saved_at from public.approved_part_requirements where part_id = '11710000-0000-4000-8000-000000000005'),null::timestamptz,'default call does not confirm');
set local role authenticated;
select public.api_update_client_part_request(p_job_id => '11710000-0000-4000-8000-000000000004',p_material => '6061',p_confirm_request_details => true);
reset role;
select ok((select request_details_saved_at is not null from public.approved_part_requirements where part_id = '11710000-0000-4000-8000-000000000005'),'explicit save sets marker');
create temp table saved_marker as select request_details_saved_at as value from public.approved_part_requirements where part_id = '11710000-0000-4000-8000-000000000005';
set local role authenticated;
select ok((public.api_list_client_part_metadata(array['11710000-0000-4000-8000-000000000004'::uuid]) -> 0 -> 'projectPartProperties' ->> 'requestDetailsSavedAt') is not null,'metadata exposes marker');
select public.api_update_client_part_request(p_job_id => '11710000-0000-4000-8000-000000000004',p_material => '6061',p_process => 'CNC');
reset role;
select is((select request_details_saved_at from public.approved_part_requirements where part_id = '11710000-0000-4000-8000-000000000005'),(select value from saved_marker),'default call preserves marker');
select set_config('request.jwt.claims','{"sub":"11710000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal1"}',true);
set local role authenticated;
select throws_ok($$select public.api_update_client_part_request(p_job_id => '11710000-0000-4000-8000-000000000004',p_material => '6061',p_confirm_request_details => true)$$,'P0001','You do not have permission to edit job 11710000-0000-4000-8000-000000000004.','outsider cannot confirm');
reset role;
select is((select request_details_saved_at from public.approved_part_requirements where part_id = '11710000-0000-4000-8000-000000000005'),(select value from saved_marker),'denied save leaves marker unchanged');
insert into public.parts (id,job_id,organization_id,name,normalized_key) values ('11710000-0000-4000-8000-000000000006','11710000-0000-4000-8000-000000000004','11710000-0000-4000-8000-000000000003','Part B','b');
insert into public.drawing_extractions (part_id,organization_id,extractor_version,extraction) values ('11710000-0000-4000-8000-000000000006','11710000-0000-4000-8000-000000000003','synthetic','{"material":{"normalized":"6061"}}');
select public.api_auto_approve_job_requirements('11710000-0000-4000-8000-000000000004');
-- Simulate a pre-migration row whose read time predates the explicit save.
alter table public.drawing_extractions disable trigger touch_drawing_extractions_updated_at;
update public.drawing_extractions set status = 'needs_review', content_read_at = null, updated_at = (select value - interval '1 day' from saved_marker) where part_id = '11710000-0000-4000-8000-000000000005';
alter table public.drawing_extractions enable trigger touch_drawing_extractions_updated_at;
create temp table legacy_read_before as select updated_at from public.drawing_extractions where part_id = '11710000-0000-4000-8000-000000000005';
create temp table part_b_read_before as select content_read_at from public.drawing_extractions where part_id = '11710000-0000-4000-8000-000000000006';
create temp table extraction_updates (part_id uuid);
create function pg_temp.record_extraction_update() returns trigger language plpgsql as $$ begin insert into extraction_updates values (new.part_id); return new; end $$;
create trigger ovd1171_track_updates after update on public.drawing_extractions for each row execute function pg_temp.record_extraction_update();
update public.drawing_extractions set extraction = extraction || '{"revision":"B"}'::jsonb where part_id = '11710000-0000-4000-8000-000000000006';
select public.api_auto_approve_job_requirements('11710000-0000-4000-8000-000000000004');
select is((select status::text from public.drawing_extractions where part_id = '11710000-0000-4000-8000-000000000005'),'approved','part B auto-approval transitions part A');
select is((select content_read_at from public.drawing_extractions where part_id = '11710000-0000-4000-8000-000000000005'),(select updated_at from legacy_read_before),'status transition freezes legacy part A read time');
select ok((select updated_at > (select updated_at from legacy_read_before) from public.drawing_extractions where part_id = '11710000-0000-4000-8000-000000000005'),'status transition advances legacy row updated_at');
select is((select count(*) from extraction_updates where part_id = '11710000-0000-4000-8000-000000000005'),1::bigint,'auto-approval updates part A once');
select set_config('request.jwt.claims','{"sub":"11710000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal1"}',true);
set local role authenticated;
select ok((select (item -> 'clientExtraction' ->> 'contentReadAt')::timestamptz < (item -> 'projectPartProperties' ->> 'requestDetailsSavedAt')::timestamptz from jsonb_array_elements(public.api_list_client_part_metadata(array['11710000-0000-4000-8000-000000000004'::uuid])) item where item ->> 'partId' = '11710000-0000-4000-8000-000000000005'),'part A remains confirmed in metadata after status transition');
reset role;
select ok((select content_read_at > (select content_read_at from part_b_read_before) from public.drawing_extractions where part_id = '11710000-0000-4000-8000-000000000006'),'part B content write advances its read timestamp');
select is((select request_details_saved_at from public.approved_part_requirements where part_id = '11710000-0000-4000-8000-000000000005'),(select value from saved_marker),'part B extraction does not change part A marker');
update public.drawing_extractions set status = 'needs_review' where part_id = '11710000-0000-4000-8000-000000000005';
select public.api_auto_approve_job_requirements('11710000-0000-4000-8000-000000000004');
select is((select content_read_at from public.drawing_extractions where part_id = '11710000-0000-4000-8000-000000000005'),(select updated_at from legacy_read_before),'later status transitions preserve the frozen read time');
select * from finish();
rollback;
