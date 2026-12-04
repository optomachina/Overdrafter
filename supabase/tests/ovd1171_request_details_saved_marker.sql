-- OVD-1171: synthetic only. The rollback drill remains inside this transaction.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(12);
savepoint rollback_drill;
\ir fixtures/ovd1158_rollback.inc
\ir fixtures/ovd1171_rollback.inc
select hasnt_column('public','approved_part_requirements','request_details_saved_at','rollback removes marker');
select is((select md5(prosrc) from pg_proc where oid = 'public.api_update_client_part_request(uuid,text[],text,text,text,text,text,text,text,text,numeric,text,text,integer,integer[],date,jsonb,jsonb,jsonb,jsonb,boolean)'::regprocedure), '2f184e048127be1ae423d906cda314bb', 'rollback restores public.api_update_client_part_request');
select is((select md5(prosrc) from pg_proc where oid = 'public.api_list_client_part_metadata(uuid[])'::regprocedure), 'a195ef0e6fa0d766369b404638832123', 'rollback restores public.api_list_client_part_metadata');
select is((select md5(prosrc) from pg_proc where oid = 'public.api_auto_approve_job_requirements(uuid)'::regprocedure), '44e892cb7312b93d520b4769b7f77544', 'rollback restores public.api_auto_approve_job_requirements');
rollback to savepoint rollback_drill;
insert into auth.users (id,aud,role,email,email_confirmed_at,raw_app_meta_data) values
 ('11710000-0000-4000-8000-000000000001','authenticated','authenticated','ovd1171-editor@example.test',now(),'{"provider":"email"}'),
 ('11710000-0000-4000-8000-000000000002','authenticated','authenticated','ovd1171-outsider@example.test',now(),'{"provider":"email"}');
insert into public.organizations (id,name,slug) values ('11710000-0000-4000-8000-000000000003','Synthetic','ovd1171');
insert into public.organization_memberships (organization_id,user_id,role) values ('11710000-0000-4000-8000-000000000003','11710000-0000-4000-8000-000000000001','client');
insert into public.jobs (id,organization_id,created_by,title,status) values ('11710000-0000-4000-8000-000000000004','11710000-0000-4000-8000-000000000003','11710000-0000-4000-8000-000000000001','Synthetic','ready_to_quote');
insert into public.parts (id,job_id,organization_id,name,normalized_key) values ('11710000-0000-4000-8000-000000000005','11710000-0000-4000-8000-000000000004','11710000-0000-4000-8000-000000000003','Part A','a');
insert into public.drawing_extractions (part_id,organization_id,extractor_version,extraction) values ('11710000-0000-4000-8000-000000000005','11710000-0000-4000-8000-000000000003','synthetic','{"material":{"normalized":"6061"},"reviewFields":["partNumber"]}');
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
create temp table extraction_updates (part_id uuid);
create function pg_temp.record_extraction_update() returns trigger language plpgsql as $$ begin insert into extraction_updates values (new.part_id); return new; end $$;
create trigger ovd1171_track_updates after update on public.drawing_extractions for each row execute function pg_temp.record_extraction_update();
update public.drawing_extractions set extraction = extraction || '{"revision":"B"}'::jsonb where part_id = '11710000-0000-4000-8000-000000000006';
select public.api_auto_approve_job_requirements('11710000-0000-4000-8000-000000000004');
select is((select count(*) from extraction_updates where part_id = '11710000-0000-4000-8000-000000000005'),0::bigint,'part B extraction does not touch unchanged part A status');
select is((select request_details_saved_at from public.approved_part_requirements where part_id = '11710000-0000-4000-8000-000000000005'),(select value from saved_marker),'part B extraction does not change part A marker');
select * from finish();
rollback;
