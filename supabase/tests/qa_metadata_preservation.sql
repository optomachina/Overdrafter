-- One synthetic transaction. Both original OVD-1011 guards remain unchanged.
-- The OVD-978 inverse here explicitly restores the superseded 1011 body.
-- No other session can see an intermediate definition. No schema history is written.
\set ON_ERROR_STOP on
-- Disposable database smoke check only. All changes roll back.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(125);

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data)
values
  ('97800000-0000-4000-8000-000000000911', 'authenticated', 'authenticated',
   'ovd978-member@example.test', timezone('utc', now()), '{"provider":"email"}'::jsonb),
  ('97800000-0000-4000-8000-000000000912', 'authenticated', 'authenticated',
   'ovd978-outsider@example.test', timezone('utc', now()), '{"provider":"email"}'::jsonb); -- NOSONAR: deterministic fixture identity

insert into public.organizations (id, name, slug)
values ('97800000-0000-4000-8000-000000000901', 'OVD-978 projection org', 'ovd978-projection'); -- NOSONAR: deterministic fixture identifier

insert into public.organization_memberships (organization_id, user_id, role)
values ('97800000-0000-4000-8000-000000000901', '97800000-0000-4000-8000-000000000911', 'client');

insert into public.jobs (id, organization_id, created_by, title, status)
values ('97800000-0000-4000-8000-000000000931', '97800000-0000-4000-8000-000000000901',
        '97800000-0000-4000-8000-000000000911', 'OVD-978 projection job', 'ready_to_quote'); -- NOSONAR: deterministic fixture identifier

insert into public.job_files (
  id, job_id, organization_id, uploaded_by, storage_bucket, storage_path,
  original_name, normalized_name, file_kind
)
select v.id::uuid, '97800000-0000-4000-8000-000000000931', '97800000-0000-4000-8000-000000000901',
       '97800000-0000-4000-8000-000000000911', 'job-files', v.path, v.name, v.name, v.kind::public.job_file_kind
from (values
  ('97800000-0000-4000-8000-000000000940', 'org/ovd978/part.step', 'part.step', 'cad'),
  ('97800000-0000-4000-8000-000000000941', 'org/ovd978/partial.pdf', 'partial.pdf', 'drawing'),
  ('97800000-0000-4000-8000-000000000943', 'org/ovd978/queued.pdf', 'queued.pdf', 'drawing'),
  ('97800000-0000-4000-8000-000000000944', 'org/ovd978/failed.pdf', 'failed.pdf', 'drawing'),
  ('97800000-0000-4000-8000-000000000945', 'org/ovd978/complete.pdf', 'complete.pdf', 'drawing')
) as v(id, path, name, kind);

insert into public.parts (id, job_id, organization_id, name, normalized_key, cad_file_id, drawing_file_id, quantity)
select v.id::uuid, '97800000-0000-4000-8000-000000000931', '97800000-0000-4000-8000-000000000901',
       v.name, v.name, '97800000-0000-4000-8000-000000000940', v.drawing::uuid, v.quantity
from (values
  ('97800000-0000-4000-8000-000000000951', 'partial', '97800000-0000-4000-8000-000000000941', 1),
  ('97800000-0000-4000-8000-000000000952', 'no-drawing', null, 1),
  ('97800000-0000-4000-8000-000000000953', 'queued', '97800000-0000-4000-8000-000000000943', 1),
  ('97800000-0000-4000-8000-000000000954', 'failed', '97800000-0000-4000-8000-000000000944', 1),
  ('97800000-0000-4000-8000-000000000955', 'complete', '97800000-0000-4000-8000-000000000945', 3),
  ('97800000-0000-4000-8000-000000000956', 'cad-only-extracted', null, 1),
  ('97800000-0000-4000-8000-000000000957', 'malformed-warnings', null, 1)
) as v(id, name, drawing, quantity);

-- The customer set material and quantities; everything else comes from the drawing.
insert into public.approved_part_requirements (
  part_id, organization_id, approved_by, material, quantity, quote_quantities
) values (
  '97800000-0000-4000-8000-000000000951', '97800000-0000-4000-8000-000000000901',
  '97800000-0000-4000-8000-000000000911', 'Aluminum 6061-T6', 5, array[5, 10, 5, 0]
);

insert into public.drawing_extractions (part_id, organization_id, extractor_version, extraction, warnings, status)
values
  ('97800000-0000-4000-8000-000000000951', '97800000-0000-4000-8000-000000000901', 'worker-pdf-v3',
   $partial_payload${"pageCount":2,"workerBuildVersion":"worker-test-build","description":"MOUNTING BRACKET","partNumber":"1093-05589","revision":null,"extractedDescriptionRaw":{"value":"MOUNTING BRACKET","confidence":0.97,"reviewNeeded":false,"reasons":[],"sourceRegion":null},"extractedPartNumberRaw":{"value":"1093-05589","confidence":0.98,"reviewNeeded":false,"reasons":[],"sourceRegion":null},"extractedRevisionRaw":{"value":null,"confidence":0,"reviewNeeded":false,"reasons":["not_found"],"sourceRegion":null},"extractedFinishRaw":{"value":"ANODIZE BLACK","confidence":0.55,"reviewNeeded":true,"reasons":["low_confidence"],"sourceRegion":null},"quoteDescription":"Mounting bracket","quoteFinish":"Black anodize","reviewFields":["finish"],"debugCandidates":{},"modelFallbackUsed":false,"modelName":null,"modelPromptVersion":null,"fieldSelections":{"description":"parser","partNumber":"parser","finish":"review"},"modelCandidates":{},"material":{"raw":"AL 6061-T6","normalized":"6061-T6 Aluminum","confidence":0.93,"reviewNeeded":false,"reasons":[]},"finish":{"raw":"ANODIZE BLACK","normalized":"Black anodize","confidence":0.55,"reviewNeeded":true,"reasons":["low_confidence"]},"generalTolerance":{"raw":null,"confidence":0},"tolerances":{"general":null,"tightest":null,"valueInch":null,"unit":null,"drawingUnits":null,"confidence":0},"notes":["BREAK ALL SHARP EDGES"],"threads":["1/4-20 UNC"," "],"geometryProjection":null}$partial_payload$::jsonb,
   '["Finish extraction needs review.","Model fallback failed for drawing extraction: 429 Rate limit reached for the extraction model in organization org-SAMPLE on tokens per min."]'::jsonb,
   'needs_review'),
  ('97800000-0000-4000-8000-000000000955', '97800000-0000-4000-8000-000000000901', 'worker-pdf-v3',
   $complete_payload${"pageCount":1,"workerBuildVersion":"worker-test-build","description":"SPACER","partNumber":"SP-100","revision":"C","extractedDescriptionRaw":{"value":"SPACER","confidence":0.99,"reviewNeeded":false,"reasons":[],"sourceRegion":null},"extractedPartNumberRaw":{"value":"SP-100","confidence":0.99,"reviewNeeded":false,"reasons":[],"sourceRegion":null},"extractedRevisionRaw":{"value":"C","confidence":0.99,"reviewNeeded":false,"reasons":[],"sourceRegion":null},"extractedFinishRaw":{"value":"PASSIVATE","confidence":0.95,"reviewNeeded":false,"reasons":[],"sourceRegion":null},"quoteDescription":"Spacer","quoteFinish":"Passivate","reviewFields":[],"debugCandidates":{},"modelFallbackUsed":false,"modelName":null,"modelPromptVersion":null,"fieldSelections":{},"modelCandidates":{},"material":{"raw":"SST 304","normalized":"304 Stainless Steel","confidence":0.96,"reviewNeeded":false,"reasons":[]},"finish":{"raw":"PASSIVATE","normalized":"Passivate","confidence":0.95,"reviewNeeded":false,"reasons":[]},"generalTolerance":{"raw":"±.005","confidence":0.9},"tolerances":{"general":"±.005","tightest":"±.0005","valueInch":0.0005,"unit":null,"drawingUnits":null,"confidence":0.9},"notes":[],"threads":[],"geometryProjection":null}$complete_payload$::jsonb,
   '["Model fallback skipped: spend cap reached (Spending is halted by an operator kill switch). Extraction used deterministic parsing only."]'::jsonb,
   'approved'),
  ('97800000-0000-4000-8000-000000000956', '97800000-0000-4000-8000-000000000901', 'worker-sim-v1',
   $noDrawing_payload${"pageCount":0,"workerBuildVersion":"worker-test-build","description":"BLOCK","partNumber":"BLK-1","revision":null,"extractedDescriptionRaw":{"value":"BLOCK","confidence":0.4,"reviewNeeded":false,"reasons":[],"sourceRegion":null},"extractedPartNumberRaw":{"value":"BLK-1","confidence":0.4,"reviewNeeded":false,"reasons":[],"sourceRegion":null},"extractedRevisionRaw":{"value":null,"confidence":0,"reviewNeeded":false,"reasons":[],"sourceRegion":null},"extractedFinishRaw":{"value":null,"confidence":0,"reviewNeeded":false,"reasons":[],"sourceRegion":null},"quoteDescription":"Block","quoteFinish":null,"reviewFields":[],"debugCandidates":{},"modelFallbackUsed":false,"modelName":null,"modelPromptVersion":null,"fieldSelections":{},"modelCandidates":{},"material":{"raw":null,"normalized":null,"confidence":0.15,"reviewNeeded":false,"reasons":[]},"finish":{"raw":null,"normalized":null,"confidence":0,"reviewNeeded":false,"reasons":[]},"generalTolerance":{"raw":null,"confidence":0},"tolerances":{"general":null,"tightest":null,"valueInch":null,"unit":null,"drawingUnits":null,"confidence":0},"notes":[],"threads":[],"geometryProjection":null}$noDrawing_payload$::jsonb,
   '["No PDF drawing was attached. Material, finish, and tolerance values require review."]'::jsonb,
   'needs_review'),
  -- Not what the worker writes (it always writes an array): a malformed column
  -- must not fail the call for every part in the job.
  ('97800000-0000-4000-8000-000000000957', '97800000-0000-4000-8000-000000000901', 'worker-sim-v1',
   '{}'::jsonb,
   '{"unexpected":"Model fallback failed for drawing extraction: stored as an object"}'::jsonb,
   'needs_review');

insert into public.work_queue (organization_id, job_id, part_id, task_type, status, payload, last_error)
values
  ('97800000-0000-4000-8000-000000000901', '97800000-0000-4000-8000-000000000931',
   '97800000-0000-4000-8000-000000000951', 'extract_part', 'completed', '{}'::jsonb, null),
  ('97800000-0000-4000-8000-000000000901', '97800000-0000-4000-8000-000000000931',
   '97800000-0000-4000-8000-000000000953', 'extract_part', 'queued', '{}'::jsonb, null),
  ('97800000-0000-4000-8000-000000000901', '97800000-0000-4000-8000-000000000931',
   '97800000-0000-4000-8000-000000000954', 'extract_part', 'failed',
   '{"failureCode":"pdf_parse_failed"}'::jsonb, 'The PDF could not be parsed.'),
  ('97800000-0000-4000-8000-000000000901', '97800000-0000-4000-8000-000000000931',
   '97800000-0000-4000-8000-000000000955', 'extract_part', 'completed', '{}'::jsonb, null);

-- ---------------------------------------------------------------------------
create function pg_temp.ovd978_part(p_part_id uuid)
returns jsonb
language sql
as $$
  select part
  from jsonb_array_elements(
    public.api_list_client_part_metadata(array['97800000-0000-4000-8000-000000000931']::uuid[])
  ) as part
  where part ->> 'partId' = p_part_id::text
$$;
grant execute on function pg_temp.ovd978_part(uuid) to authenticated;

\set member 10110000-0000-4000-8000-000000000001
\set outsider 10110000-0000-4000-8000-000000000002
\set unverified 10110000-0000-4000-8000-000000000003
\set org 10110000-0000-4000-8000-000000000010
\set job 10110000-0000-4000-8000-000000000020
\set part 10110000-0000-4000-8000-000000000030
\set empty_part 10110000-0000-4000-8000-000000000031
\set state '{"defaults":{"description":"Extracted bracket","partNumber":"BR-1","revision":"A","material":"6061","finish":"Anodized","threads":"M6","tightestToleranceInch":0.005,"process":"CNC"},"overrides":{"material":"7075"},"createdAt":"2026-11-01T00:00:00Z","updatedAt":"2026-11-01T01:00:00Z"}'

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data)
select id, 'authenticated', 'authenticated', email,
  case when verified then timezone('utc', now()) end, '{"provider":"email"}'::jsonb
from (values
  (:'member'::uuid, 'ovd1011-member@example.test', true),
  (:'outsider'::uuid, 'ovd1011-outsider@example.test', true),
  (:'unverified'::uuid, 'ovd1011-unverified@example.test', false)
) fixture(id, email, verified);
insert into public.organizations (id, name, slug)
values (:'org', 'OVD-1011 defaults fixture', 'ovd1011-defaults-fixture');
insert into public.organization_memberships (organization_id, user_id, role)
values (:'org', :'member', 'client'), (:'org', :'unverified', 'client');
insert into public.jobs (id, organization_id, created_by, title, status)
values (:'job', :'org', :'member', 'Reset defaults fixture', 'ready_to_quote');
insert into public.parts (id, job_id, organization_id, name, normalized_key)
values (:'part', :'job', :'org', 'Bracket', 'ovd1011-bracket'),
  (:'empty_part', :'job', :'org', 'No state', 'ovd1011-no-state');
insert into public.approved_part_requirements
  (part_id, organization_id, approved_by, material, quantity, quote_quantities, spec_snapshot)
values (:'part', :'org', :'member', '7075', 1, array[1],
  jsonb_build_object('projectPartProperties', :'state'::jsonb));


create function pg_temp.qa_private_body() returns text language sql stable set search_path=pg_catalog as $$
 select encode(sha256(convert_to(prosrc,'UTF8')),'hex') from pg_proc
 where oid=to_regprocedure('private.api_list_client_part_metadata(uuid[])')
$$;
create temp view qa_routines as select p.oid,p.proowner,p.prosecdef,p.proconfig,
 array(select a::text from unnest(p.proacl) a order by a::text) as acl,
 pg_get_functiondef(p.oid) as ddl
 from pg_proc p where p.oid in ('private.api_list_client_part_metadata(uuid[])'::regprocedure,
                               'public.api_list_client_part_metadata(uuid[])'::regprocedure);
create temp table qa_full as table qa_routines;
create temp table qa_results (phase text primary key, parts jsonb not null);
grant insert on qa_results to authenticated;
do $expect$ begin if pg_temp.qa_private_body() is distinct from '221e540cadc088879829be7813ac381c986c602450e5a5c385149d7b06761cde'
 then raise exception 'Unexpected metadata fixture predecessor' using errcode='55000'; end if; end $expect$;
\ir fixtures/qa_buyer_undo.inc
\ir fixtures/qa_metadata_rehearsal.inc
create temp table qa_staged as table qa_routines;
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"97800000-0000-4000-8000-000000000911","role":"authenticated","aal":"aal1"}',
  true
); -- NOSONAR: deterministic fixture identity

select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Mounting bracket","partNumber":"1093-05589","revision":null,"material":"Aluminum 6061-T6","finish":"Black anodize","threads":"1/4-20 UNC","tightestToleranceInch":null,"quantity":5,"quoteQuantities":[5,10]}$row$::jsonb),false),'Initial partial request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"partial","reviewFields":["finish"],"missingFields":["revision","tightestToleranceInch"],"warningCount":1,"warnings":[],"pageCount":2,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Initial partial extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Spacer","partNumber":"SP-100","revision":"C","material":"304 Stainless Steel","finish":"Passivate","threads":"","tightestToleranceInch":0.0005,"quantity":3,"quoteQuantities":[3]}$row$::jsonb),false),'Initial complete request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":1,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Initial complete extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Block","partNumber":"BLK-1","revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Initial noDrawing request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":["revision","material","finish","tightestToleranceInch"],"warningCount":1,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":false,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Initial noDrawing extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":null,"partNumber":null,"revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Initial queued request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"queued","reviewFields":[],"missingFields":["description","partNumber","revision","material","finish","tightestToleranceInch"],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Initial queued extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":null,"partNumber":null,"revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Initial failed request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"failed","reviewFields":[],"missingFields":["description","partNumber","revision","material","finish","tightestToleranceInch"],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":"pdf_parse_failed","lastFailureMessage":"The PDF could not be parsed."}$row$::jsonb),false),'Initial failed extraction');
select ok(coalesce(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000952') @>
 '{"lifecycle":"succeeded","hasDrawingFile":false,"hasCadFile":true,"updatedAt":null}'::jsonb,false),'Initial no drawing is terminal with no invented timestamp');
select ok(coalesce(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000957')->'warnings' = '[]'::jsonb
 and pg_temp.ovd978_part('97800000-0000-4000-8000-000000000957')->'warningCount' = '0'::jsonb,false),'Initial malformed warnings stay private');
insert into pg_temp.qa_results(phase,parts)
 select 'Initial',jsonb_agg(r order by r->>'partId') from jsonb_array_elements(
 public.api_list_client_part_metadata(array['97800000-0000-4000-8000-000000000931']::uuid[])) r;
reset role;
select ok(coalesce(((select jsonb_array_length(parts)=7 and array(select p->>'partId' from jsonb_array_elements(parts) p order by p->>'partId')=array(select '97800000-0000-4000-8000-000000000'||id::text from generate_series(951,957) id order by id) from qa_results where phase='Initial')),false),'Initial has all seven distinct fixture IDs exactly once');
select ok(coalesce(((select bool_and(not (p ? 'requestMetadata')) from qa_results a cross join lateral jsonb_array_elements(a.parts) p where a.phase='Initial')),false),'Initial has the expected wrapper shape');
select ok(not has_function_privilege('authenticated', 'private.api_list_client_part_metadata(uuid[])', 'EXECUTE'),
  'authenticated cannot bypass the verified-auth wrapper');
select ok(not has_function_privilege('anon', 'public.api_list_client_part_metadata(uuid[])', 'EXECUTE'),
  'anon still cannot execute the public wrapper');

set local role authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', :'member', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select is(jsonb_array_length(public.api_list_client_part_metadata(array[:'job']::uuid[])), 2,
  'member sees both seeded parts');
select is((select item -> 'projectPartProperties' from jsonb_array_elements(
  public.api_list_client_part_metadata(array[:'job']::uuid[])) item where item ->> 'partId' = :'part'),
  :'state'::jsonb, 'property state has exactly the client defaults, overrides and timestamps');
select is((select item #>> '{projectPartProperties,defaults,material}' from jsonb_array_elements(
  public.api_list_client_part_metadata(array[:'job']::uuid[])) item where item ->> 'partId' = :'part'),
  '6061', 'extracted default is distinct from the current overridden material');
select is((select item ->> 'material' from jsonb_array_elements(
  public.api_list_client_part_metadata(array[:'job']::uuid[])) item where item ->> 'partId' = :'part'),
  '7075', 'existing current material projection is unchanged');
select ok((select item ? 'projectPartProperties' and item -> 'projectPartProperties' = 'null'::jsonb
  from jsonb_array_elements(public.api_list_client_part_metadata(array[:'job']::uuid[])) item
  where item ->> 'partId' = :'empty_part'), 'part without stored state retains the historical null shape');

select set_config('request.jwt.claims', jsonb_build_object('sub', :'outsider', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select is(public.api_list_client_part_metadata(array[:'job']::uuid[]), '[]'::jsonb,
  'verified non-member sees nothing');
select is(public.api_list_client_part_metadata(array['10110000-0000-4000-8000-000000000099']::uuid[]), '[]'::jsonb,
  'absent and foreign jobs are indistinguishable');
select set_config('request.jwt.claims', jsonb_build_object('sub', :'unverified', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select throws_ok(format('select public.api_list_client_part_metadata(array[%L]::uuid[])', :'job'),
  'P0001', 'Verify your email or sign in with Google, Microsoft, or Apple before performing this action.',
  'unverified member is still refused before data lookup');
reset role;
select ok(coalesce((pg_temp.qa_private_body()='dd4c469985b7ed3daabe9ac08f5f5d2ffd62d5c52c05e1f2bf948d60060090ec'),false),'Initial matches the observed drawing function');
select ok(coalesce(((select count(*)=2 and bool_and(prosecdef) from qa_routines)),false),'Initial has two security definer routines');
select ok(coalesce((not exists(select 1 from (values ('anon'),('authenticated'),('service_role')) r(role_name) where has_function_privilege(r.role_name,'private.api_list_client_part_metadata(uuid[])','EXECUTE'))),false),'Initial blocks direct access to the private routine');
select throws_ok($probe$do $ovd1011_guard$
declare
  v_md5 text;
begin
  select pg_catalog.md5(p.prosrc) into v_md5
  from pg_catalog.pg_proc p
  where p.oid = pg_catalog.to_regprocedure('private.api_list_client_part_metadata(uuid[])');
  if v_md5 is null or v_md5 not in ('25cc7e1bc8c06cef379818210360f5ba', 'e56ec2ef049717b421ef2ebdd291c19d') then
    raise exception 'OVD-1011 refused: private.api_list_client_part_metadata(uuid[]) has an unexpected body'
      using errcode = '55000';
  end if;
end;
$ovd1011_guard$;$probe$, '55000', 'OVD-1011 refused: private.api_list_client_part_metadata(uuid[]) has an unexpected body','stock guard remains strict for OVD-1011 refused');
select throws_ok($probe$do $ovd1011_guard$
declare
  v_md5 text;
begin
  select pg_catalog.md5(p.prosrc) into v_md5
  from pg_catalog.pg_proc p
  where p.oid = pg_catalog.to_regprocedure('private.api_list_client_part_metadata(uuid[])');
  if v_md5 is null or v_md5 not in ('e56ec2ef049717b421ef2ebdd291c19d', '25cc7e1bc8c06cef379818210360f5ba') then
    raise exception 'OVD-1011 rollback refused: private.api_list_client_part_metadata(uuid[]) has an unexpected body'
      using errcode = '55000';
  end if;
end;
$ovd1011_guard$;$probe$, '55000', 'OVD-1011 rollback refused: private.api_list_client_part_metadata(uuid[]) has an unexpected body','stock guard remains strict for OVD-1011 rollback refused');
\ir fixtures/qa_meta_inverse.inc
select ok(coalesce((pg_temp.qa_private_body()='221e540cadc088879829be7813ac381c986c602450e5a5c385149d7b06761cde'),false),'Forward inverse targets OVD-1011');
\ir fixtures/ovd1011_client_part_metadata_defaults_rollback.inc
select ok(coalesce((pg_temp.qa_private_body()='5f0dc6f06ce5454f24fb5910e61da46eee8978b0844df7f2b5f9c0cdd5869913'),false),'Forward stock inverse restores the earlier OVD-670 body');
\ir fixtures/qa_meta_stock.inc
select ok(coalesce((pg_temp.qa_private_body()='221e540cadc088879829be7813ac381c986c602450e5a5c385149d7b06761cde'),false),'Forward stock forward reinstates OVD-1011');
do $expect$ begin if pg_temp.qa_private_body() is distinct from '221e540cadc088879829be7813ac381c986c602450e5a5c385149d7b06761cde'
 then raise exception 'Unexpected metadata fixture predecessor' using errcode='55000'; end if; end $expect$;
\ir fixtures/qa_metadata_rehearsal.inc
\ir fixtures/qa_buyer_apply.inc
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"97800000-0000-4000-8000-000000000911","role":"authenticated","aal":"aal1"}',
  true
); -- NOSONAR: deterministic fixture identity

select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Mounting bracket","partNumber":"1093-05589","revision":null,"material":"Aluminum 6061-T6","finish":"Black anodize","threads":"1/4-20 UNC","tightestToleranceInch":null,"quantity":5,"quoteQuantities":[5,10]}$row$::jsonb),false),'Forward partial request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"partial","reviewFields":["finish"],"missingFields":["revision","tightestToleranceInch"],"warningCount":1,"warnings":[],"pageCount":2,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Forward partial extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Spacer","partNumber":"SP-100","revision":"C","material":"304 Stainless Steel","finish":"Passivate","threads":"","tightestToleranceInch":0.0005,"quantity":3,"quoteQuantities":[3]}$row$::jsonb),false),'Forward complete request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":1,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Forward complete extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Block","partNumber":"BLK-1","revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Forward noDrawing request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":["revision","material","finish","tightestToleranceInch"],"warningCount":1,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":false,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Forward noDrawing extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":null,"partNumber":null,"revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Forward queued request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"queued","reviewFields":[],"missingFields":["description","partNumber","revision","material","finish","tightestToleranceInch"],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Forward queued extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":null,"partNumber":null,"revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Forward failed request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"failed","reviewFields":[],"missingFields":["description","partNumber","revision","material","finish","tightestToleranceInch"],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":"pdf_parse_failed","lastFailureMessage":"The PDF could not be parsed."}$row$::jsonb),false),'Forward failed extraction');
select ok(coalesce((not exists(select from jsonb_array_elements(public.api_list_client_part_metadata(
 array['97800000-0000-4000-8000-000000000931']::uuid[])) p where not p ? 'requestMetadata')),false),'Forward retains public request metadata wrapper');
select ok(coalesce(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000952') @>
 '{"lifecycle":"succeeded","hasDrawingFile":false,"hasCadFile":true,"updatedAt":null}'::jsonb,false),'Forward no drawing is terminal with no invented timestamp');
select ok(coalesce(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000957')->'warnings' = '[]'::jsonb
 and pg_temp.ovd978_part('97800000-0000-4000-8000-000000000957')->'warningCount' = '0'::jsonb,false),'Forward malformed warnings stay private');
insert into pg_temp.qa_results(phase,parts)
 select 'Forward',jsonb_agg(r order by r->>'partId') from jsonb_array_elements(
 public.api_list_client_part_metadata(array['97800000-0000-4000-8000-000000000931']::uuid[])) r;
reset role;
select ok(coalesce(((select jsonb_array_length(parts)=7 and array(select p->>'partId' from jsonb_array_elements(parts) p order by p->>'partId')=array(select '97800000-0000-4000-8000-000000000'||id::text from generate_series(951,957) id order by id) from qa_results where phase='Forward')),false),'Forward has all seven distinct fixture IDs exactly once');
select ok(coalesce(((select bool_and(p ? 'requestMetadata') from qa_results a cross join lateral jsonb_array_elements(a.parts) p where a.phase='Forward')),false),'Forward has the expected wrapper shape');
select ok(not has_function_privilege('authenticated', 'private.api_list_client_part_metadata(uuid[])', 'EXECUTE'),
  'authenticated cannot bypass the verified-auth wrapper');
select ok(not has_function_privilege('anon', 'public.api_list_client_part_metadata(uuid[])', 'EXECUTE'),
  'anon still cannot execute the public wrapper');

set local role authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', :'member', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select is(jsonb_array_length(public.api_list_client_part_metadata(array[:'job']::uuid[])), 2,
  'member sees both seeded parts');
select is((select item -> 'projectPartProperties' from jsonb_array_elements(
  public.api_list_client_part_metadata(array[:'job']::uuid[])) item where item ->> 'partId' = :'part'),
  :'state'::jsonb, 'property state has exactly the client defaults, overrides and timestamps');
select is((select item #>> '{projectPartProperties,defaults,material}' from jsonb_array_elements(
  public.api_list_client_part_metadata(array[:'job']::uuid[])) item where item ->> 'partId' = :'part'),
  '6061', 'extracted default is distinct from the current overridden material');
select is((select item ->> 'material' from jsonb_array_elements(
  public.api_list_client_part_metadata(array[:'job']::uuid[])) item where item ->> 'partId' = :'part'),
  '7075', 'existing current material projection is unchanged');
select ok((select item ? 'projectPartProperties' and item -> 'projectPartProperties' = 'null'::jsonb
  from jsonb_array_elements(public.api_list_client_part_metadata(array[:'job']::uuid[])) item
  where item ->> 'partId' = :'empty_part'), 'part without stored state retains the historical null shape');

select set_config('request.jwt.claims', jsonb_build_object('sub', :'outsider', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select is(public.api_list_client_part_metadata(array[:'job']::uuid[]), '[]'::jsonb,
  'verified non-member sees nothing');
select is(public.api_list_client_part_metadata(array['10110000-0000-4000-8000-000000000099']::uuid[]), '[]'::jsonb,
  'absent and foreign jobs are indistinguishable');
select set_config('request.jwt.claims', jsonb_build_object('sub', :'unverified', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select throws_ok(format('select public.api_list_client_part_metadata(array[%L]::uuid[])', :'job'),
  'P0001', 'Verify your email or sign in with Google, Microsoft, or Apple before performing this action.',
  'unverified member is still refused before data lookup');
reset role;
select ok(coalesce((pg_temp.qa_private_body()='dd4c469985b7ed3daabe9ac08f5f5d2ffd62d5c52c05e1f2bf948d60060090ec'),false),'Forward matches the observed drawing function');
select ok(coalesce(((select count(*)=2 and bool_and(prosecdef) from qa_routines)),false),'Forward has two security definer routines');
select ok(coalesce((not exists(select 1 from (values ('anon'),('authenticated'),('service_role')) r(role_name) where has_function_privilege(r.role_name,'private.api_list_client_part_metadata(uuid[])','EXECUTE'))),false),'Forward blocks direct access to the private routine');
create temp table qa_new as table qa_routines;
select ok(coalesce(((select to_jsonb(q) from qa_full q where oid='public.api_list_client_part_metadata(uuid[])'::regprocedure)=(select to_jsonb(q) from qa_new q where oid='public.api_list_client_part_metadata(uuid[])'::regprocedure)),false),'forward restores the original public request wrapper, owner and privileges');
\ir fixtures/qa_buyer_undo.inc
\ir fixtures/qa_meta_inverse.inc
select ok(coalesce((pg_temp.qa_private_body()='221e540cadc088879829be7813ac381c986c602450e5a5c385149d7b06761cde'),false),'Reversal inverse targets OVD-1011');
\ir fixtures/ovd1011_client_part_metadata_defaults_rollback.inc
select ok(coalesce((pg_temp.qa_private_body()='5f0dc6f06ce5454f24fb5910e61da46eee8978b0844df7f2b5f9c0cdd5869913'),false),'Reversal stock inverse restores the earlier OVD-670 body');
do $expect$ begin if pg_temp.qa_private_body() is distinct from '5f0dc6f06ce5454f24fb5910e61da46eee8978b0844df7f2b5f9c0cdd5869913'
 then raise exception 'Unexpected metadata fixture predecessor' using errcode='55000'; end if; end $expect$;
\ir fixtures/qa_metadata_rehearsal.inc
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"97800000-0000-4000-8000-000000000911","role":"authenticated","aal":"aal1"}',
  true
); -- NOSONAR: deterministic fixture identity

select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Mounting bracket","partNumber":"1093-05589","revision":null,"material":"Aluminum 6061-T6","finish":"Black anodize","threads":"1/4-20 UNC","tightestToleranceInch":null,"quantity":5,"quoteQuantities":[5,10]}$row$::jsonb),false),'Restored partial request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"partial","reviewFields":["finish"],"missingFields":["revision","tightestToleranceInch"],"warningCount":1,"warnings":[],"pageCount":2,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Restored partial extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Spacer","partNumber":"SP-100","revision":"C","material":"304 Stainless Steel","finish":"Passivate","threads":"","tightestToleranceInch":0.0005,"quantity":3,"quoteQuantities":[3]}$row$::jsonb),false),'Restored complete request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":1,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Restored complete extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Block","partNumber":"BLK-1","revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Restored noDrawing request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":["revision","material","finish","tightestToleranceInch"],"warningCount":1,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":false,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Restored noDrawing extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":null,"partNumber":null,"revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Restored queued request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"queued","reviewFields":[],"missingFields":["description","partNumber","revision","material","finish","tightestToleranceInch"],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Restored queued extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":null,"partNumber":null,"revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Restored failed request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"failed","reviewFields":[],"missingFields":["description","partNumber","revision","material","finish","tightestToleranceInch"],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":"pdf_parse_failed","lastFailureMessage":"The PDF could not be parsed."}$row$::jsonb),false),'Restored failed extraction');
select ok(coalesce(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000952') @>
 '{"lifecycle":"succeeded","hasDrawingFile":false,"hasCadFile":true,"updatedAt":null}'::jsonb,false),'Restored no drawing is terminal with no invented timestamp');
select ok(coalesce(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000957')->'warnings' = '[]'::jsonb
 and pg_temp.ovd978_part('97800000-0000-4000-8000-000000000957')->'warningCount' = '0'::jsonb,false),'Restored malformed warnings stay private');
insert into pg_temp.qa_results(phase,parts)
 select 'Restored',jsonb_agg(r order by r->>'partId') from jsonb_array_elements(
 public.api_list_client_part_metadata(array['97800000-0000-4000-8000-000000000931']::uuid[])) r;
reset role;
select ok(coalesce(((select jsonb_array_length(parts)=7 and array(select p->>'partId' from jsonb_array_elements(parts) p order by p->>'partId')=array(select '97800000-0000-4000-8000-000000000'||id::text from generate_series(951,957) id order by id) from qa_results where phase='Restored')),false),'Restored has all seven distinct fixture IDs exactly once');
select ok(coalesce(((select bool_and(not (p ? 'requestMetadata')) from qa_results a cross join lateral jsonb_array_elements(a.parts) p where a.phase='Restored')),false),'Restored has the expected wrapper shape');
select ok(not has_function_privilege('authenticated', 'private.api_list_client_part_metadata(uuid[])', 'EXECUTE'),
  'authenticated cannot bypass the verified-auth wrapper');
select ok(not has_function_privilege('anon', 'public.api_list_client_part_metadata(uuid[])', 'EXECUTE'),
  'anon still cannot execute the public wrapper');

set local role authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', :'member', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select is(jsonb_array_length(public.api_list_client_part_metadata(array[:'job']::uuid[])), 2,
  'member sees both seeded parts');
select is((select item -> 'projectPartProperties' from jsonb_array_elements(
  public.api_list_client_part_metadata(array[:'job']::uuid[])) item where item ->> 'partId' = :'part'),
  :'state'::jsonb, 'property state has exactly the client defaults, overrides and timestamps');
select is((select item #>> '{projectPartProperties,defaults,material}' from jsonb_array_elements(
  public.api_list_client_part_metadata(array[:'job']::uuid[])) item where item ->> 'partId' = :'part'),
  '6061', 'extracted default is distinct from the current overridden material');
select is((select item ->> 'material' from jsonb_array_elements(
  public.api_list_client_part_metadata(array[:'job']::uuid[])) item where item ->> 'partId' = :'part'),
  '7075', 'existing current material projection is unchanged');
select ok((select item ? 'projectPartProperties' and item -> 'projectPartProperties' = 'null'::jsonb
  from jsonb_array_elements(public.api_list_client_part_metadata(array[:'job']::uuid[])) item
  where item ->> 'partId' = :'empty_part'), 'part without stored state retains the historical null shape');

select set_config('request.jwt.claims', jsonb_build_object('sub', :'outsider', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select is(public.api_list_client_part_metadata(array[:'job']::uuid[]), '[]'::jsonb,
  'verified non-member sees nothing');
select is(public.api_list_client_part_metadata(array['10110000-0000-4000-8000-000000000099']::uuid[]), '[]'::jsonb,
  'absent and foreign jobs are indistinguishable');
select set_config('request.jwt.claims', jsonb_build_object('sub', :'unverified', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select throws_ok(format('select public.api_list_client_part_metadata(array[%L]::uuid[])', :'job'),
  'P0001', 'Verify your email or sign in with Google, Microsoft, or Apple before performing this action.',
  'unverified member is still refused before data lookup');
reset role;
select ok(coalesce((pg_temp.qa_private_body()='dd4c469985b7ed3daabe9ac08f5f5d2ffd62d5c52c05e1f2bf948d60060090ec'),false),'Restored matches the observed drawing function');
select ok(coalesce(((select count(*)=2 and bool_and(prosecdef) from qa_routines)),false),'Restored has two security definer routines');
select ok(coalesce((not exists(select 1 from (values ('anon'),('authenticated'),('service_role')) r(role_name) where has_function_privilege(r.role_name,'private.api_list_client_part_metadata(uuid[])','EXECUTE'))),false),'Restored blocks direct access to the private routine');
select ok(coalesce((not exists ((table qa_staged except all table qa_routines) union all (table qa_routines except all table qa_staged))),false),'Restored preserves identities, definitions, owners, grants and lookup paths');
select ok(coalesce(((select parts from qa_results where phase='Restored')=(select parts from qa_results where phase='Initial')),false),'Restored restores the entire sorted buyer response');
\ir fixtures/qa_meta_inverse.inc
select ok(coalesce((pg_temp.qa_private_body()='221e540cadc088879829be7813ac381c986c602450e5a5c385149d7b06761cde'),false),'Replay inverse targets OVD-1011');
\ir fixtures/ovd1011_client_part_metadata_defaults_rollback.inc
select ok(coalesce((pg_temp.qa_private_body()='5f0dc6f06ce5454f24fb5910e61da46eee8978b0844df7f2b5f9c0cdd5869913'),false),'Replay stock inverse restores the earlier OVD-670 body');
\ir fixtures/qa_meta_stock.inc
select ok(coalesce((pg_temp.qa_private_body()='221e540cadc088879829be7813ac381c986c602450e5a5c385149d7b06761cde'),false),'Replay stock forward reinstates OVD-1011');
do $expect$ begin if pg_temp.qa_private_body() is distinct from '221e540cadc088879829be7813ac381c986c602450e5a5c385149d7b06761cde'
 then raise exception 'Unexpected metadata fixture predecessor' using errcode='55000'; end if; end $expect$;
\ir fixtures/qa_metadata_rehearsal.inc
\ir fixtures/qa_buyer_apply.inc
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"97800000-0000-4000-8000-000000000911","role":"authenticated","aal":"aal1"}',
  true
); -- NOSONAR: deterministic fixture identity

select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Mounting bracket","partNumber":"1093-05589","revision":null,"material":"Aluminum 6061-T6","finish":"Black anodize","threads":"1/4-20 UNC","tightestToleranceInch":null,"quantity":5,"quoteQuantities":[5,10]}$row$::jsonb),false),'Replay partial request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"partial","reviewFields":["finish"],"missingFields":["revision","tightestToleranceInch"],"warningCount":1,"warnings":[],"pageCount":2,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Replay partial extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Spacer","partNumber":"SP-100","revision":"C","material":"304 Stainless Steel","finish":"Passivate","threads":"","tightestToleranceInch":0.0005,"quantity":3,"quoteQuantities":[3]}$row$::jsonb),false),'Replay complete request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":1,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Replay complete extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Block","partNumber":"BLK-1","revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Replay noDrawing request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":["revision","material","finish","tightestToleranceInch"],"warningCount":1,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":false,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Replay noDrawing extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":null,"partNumber":null,"revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Replay queued request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"queued","reviewFields":[],"missingFields":["description","partNumber","revision","material","finish","tightestToleranceInch"],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Replay queued extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":null,"partNumber":null,"revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Replay failed request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"failed","reviewFields":[],"missingFields":["description","partNumber","revision","material","finish","tightestToleranceInch"],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":"pdf_parse_failed","lastFailureMessage":"The PDF could not be parsed."}$row$::jsonb),false),'Replay failed extraction');
select ok(coalesce((not exists(select from jsonb_array_elements(public.api_list_client_part_metadata(
 array['97800000-0000-4000-8000-000000000931']::uuid[])) p where not p ? 'requestMetadata')),false),'Replay retains public request metadata wrapper');
select ok(coalesce(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000952') @>
 '{"lifecycle":"succeeded","hasDrawingFile":false,"hasCadFile":true,"updatedAt":null}'::jsonb,false),'Replay no drawing is terminal with no invented timestamp');
select ok(coalesce(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000957')->'warnings' = '[]'::jsonb
 and pg_temp.ovd978_part('97800000-0000-4000-8000-000000000957')->'warningCount' = '0'::jsonb,false),'Replay malformed warnings stay private');
insert into pg_temp.qa_results(phase,parts)
 select 'Replay',jsonb_agg(r order by r->>'partId') from jsonb_array_elements(
 public.api_list_client_part_metadata(array['97800000-0000-4000-8000-000000000931']::uuid[])) r;
reset role;
select ok(coalesce(((select jsonb_array_length(parts)=7 and array(select p->>'partId' from jsonb_array_elements(parts) p order by p->>'partId')=array(select '97800000-0000-4000-8000-000000000'||id::text from generate_series(951,957) id order by id) from qa_results where phase='Replay')),false),'Replay has all seven distinct fixture IDs exactly once');
select ok(coalesce(((select bool_and(p ? 'requestMetadata') from qa_results a cross join lateral jsonb_array_elements(a.parts) p where a.phase='Replay')),false),'Replay has the expected wrapper shape');
select ok(not has_function_privilege('authenticated', 'private.api_list_client_part_metadata(uuid[])', 'EXECUTE'),
  'authenticated cannot bypass the verified-auth wrapper');
select ok(not has_function_privilege('anon', 'public.api_list_client_part_metadata(uuid[])', 'EXECUTE'),
  'anon still cannot execute the public wrapper');

set local role authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', :'member', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select is(jsonb_array_length(public.api_list_client_part_metadata(array[:'job']::uuid[])), 2,
  'member sees both seeded parts');
select is((select item -> 'projectPartProperties' from jsonb_array_elements(
  public.api_list_client_part_metadata(array[:'job']::uuid[])) item where item ->> 'partId' = :'part'),
  :'state'::jsonb, 'property state has exactly the client defaults, overrides and timestamps');
select is((select item #>> '{projectPartProperties,defaults,material}' from jsonb_array_elements(
  public.api_list_client_part_metadata(array[:'job']::uuid[])) item where item ->> 'partId' = :'part'),
  '6061', 'extracted default is distinct from the current overridden material');
select is((select item ->> 'material' from jsonb_array_elements(
  public.api_list_client_part_metadata(array[:'job']::uuid[])) item where item ->> 'partId' = :'part'),
  '7075', 'existing current material projection is unchanged');
select ok((select item ? 'projectPartProperties' and item -> 'projectPartProperties' = 'null'::jsonb
  from jsonb_array_elements(public.api_list_client_part_metadata(array[:'job']::uuid[])) item
  where item ->> 'partId' = :'empty_part'), 'part without stored state retains the historical null shape');

select set_config('request.jwt.claims', jsonb_build_object('sub', :'outsider', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select is(public.api_list_client_part_metadata(array[:'job']::uuid[]), '[]'::jsonb,
  'verified non-member sees nothing');
select is(public.api_list_client_part_metadata(array['10110000-0000-4000-8000-000000000099']::uuid[]), '[]'::jsonb,
  'absent and foreign jobs are indistinguishable');
select set_config('request.jwt.claims', jsonb_build_object('sub', :'unverified', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select throws_ok(format('select public.api_list_client_part_metadata(array[%L]::uuid[])', :'job'),
  'P0001', 'Verify your email or sign in with Google, Microsoft, or Apple before performing this action.',
  'unverified member is still refused before data lookup');
reset role;
select ok(coalesce((pg_temp.qa_private_body()='dd4c469985b7ed3daabe9ac08f5f5d2ffd62d5c52c05e1f2bf948d60060090ec'),false),'Replay matches the observed drawing function');
select ok(coalesce(((select count(*)=2 and bool_and(prosecdef) from qa_routines)),false),'Replay has two security definer routines');
select ok(coalesce((not exists(select 1 from (values ('anon'),('authenticated'),('service_role')) r(role_name) where has_function_privilege(r.role_name,'private.api_list_client_part_metadata(uuid[])','EXECUTE'))),false),'Replay blocks direct access to the private routine');
select ok(coalesce((not exists ((table qa_new except all table qa_routines) union all (table qa_routines except all table qa_new))),false),'Replay preserves identities, definitions, owners, grants and lookup paths');
select ok(coalesce(((select parts from qa_results where phase='Replay')=(select parts from qa_results where phase='Forward')),false),'Replay restores the entire sorted buyer response');
select * from finish();
rollback;
