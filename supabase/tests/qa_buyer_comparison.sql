-- Disposable database smoke check only. All changes roll back.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(46);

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

set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"97800000-0000-4000-8000-000000000911","role":"authenticated","aal":"aal1"}',
  true
); -- NOSONAR: deterministic fixture identity

select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Untitled part","partNumber":null,"revision":null,"material":"Aluminum 6061-T6","finish":null,"threads":null,"tightestToleranceInch":null,"quantity":5,"quoteQuantities":[5,10,5,0]}$row$::jsonb),false),'Repository partial request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each((pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951') -> 'clientExtraction')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"partial","reviewFields":["finish"],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":2,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Repository partial extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Untitled part","partNumber":null,"revision":null,"material":"Unknown material","finish":null,"threads":null,"tightestToleranceInch":null,"quantity":3,"quoteQuantities":[3]}$row$::jsonb),false),'Repository complete request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each((pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955') -> 'clientExtraction')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":1,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Repository complete extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Untitled part","partNumber":null,"revision":null,"material":"Unknown material","finish":null,"threads":null,"tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Repository noDrawing request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each((pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956') -> 'clientExtraction')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":false,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Repository noDrawing extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Untitled part","partNumber":null,"revision":null,"material":"Unknown material","finish":null,"threads":null,"tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Repository queued request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each((pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953') -> 'clientExtraction')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"queued","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Repository queued extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Untitled part","partNumber":null,"revision":null,"material":"Unknown material","finish":null,"threads":null,"tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Repository failed request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each((pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954') -> 'clientExtraction')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"failed","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":"pdf_parse_failed","lastFailureMessage":"The PDF could not be parsed."}$row$::jsonb),false),'Repository failed extraction');
select ok(coalesce((not exists(select from jsonb_array_elements(public.api_list_client_part_metadata(
 array['97800000-0000-4000-8000-000000000931']::uuid[])) p where not p ? 'requestMetadata')),false),'Repository retains public request metadata wrapper');
reset role;
savepoint repository_control;
\ir fixtures/qa_metadata_rehearsal.inc
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"97800000-0000-4000-8000-000000000911","role":"authenticated","aal":"aal1"}',
  true
); -- NOSONAR: deterministic fixture identity

select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Mounting bracket","partNumber":"1093-05589","revision":null,"material":"Aluminum 6061-T6","finish":"Black anodize","threads":"1/4-20 UNC","tightestToleranceInch":null,"quantity":5,"quoteQuantities":[5,10]}$row$::jsonb),false),'Observed variant partial request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"partial","reviewFields":["finish"],"missingFields":["revision","tightestToleranceInch"],"warningCount":1,"warnings":[],"pageCount":2,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Observed variant partial extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Spacer","partNumber":"SP-100","revision":"C","material":"304 Stainless Steel","finish":"Passivate","threads":"","tightestToleranceInch":0.0005,"quantity":3,"quoteQuantities":[3]}$row$::jsonb),false),'Observed variant complete request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":1,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Observed variant complete extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Block","partNumber":"BLK-1","revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Observed variant noDrawing request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":["revision","material","finish","tightestToleranceInch"],"warningCount":1,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":false,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Observed variant noDrawing extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":null,"partNumber":null,"revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Observed variant queued request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"queued","reviewFields":[],"missingFields":["description","partNumber","revision","material","finish","tightestToleranceInch"],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Observed variant queued extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":null,"partNumber":null,"revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Observed variant failed request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"failed","reviewFields":[],"missingFields":["description","partNumber","revision","material","finish","tightestToleranceInch"],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":"pdf_parse_failed","lastFailureMessage":"The PDF could not be parsed."}$row$::jsonb),false),'Observed variant failed extraction');
select ok(coalesce((not exists(select from jsonb_array_elements(public.api_list_client_part_metadata(
 array['97800000-0000-4000-8000-000000000931']::uuid[])) p where not p ? 'requestMetadata')),false),'Observed variant retains public request metadata wrapper');
reset role;
\ir fixtures/qa_buyer_undo.inc
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"97800000-0000-4000-8000-000000000911","role":"authenticated","aal":"aal1"}',
  true
); -- NOSONAR: deterministic fixture identity

select ok(coalesce((not (pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951') ? 'requestMetadata')),false),'wrapper inverse removes only the extended request view on this probe');
select ok(coalesce((pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')->>'finish'='Black anodize'),false),'wrapper inverse retains drawing finish');
reset role;
\ir fixtures/qa_buyer_apply.inc
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"97800000-0000-4000-8000-000000000911","role":"authenticated","aal":"aal1"}',
  true
); -- NOSONAR: deterministic fixture identity

select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Mounting bracket","partNumber":"1093-05589","revision":null,"material":"Aluminum 6061-T6","finish":"Black anodize","threads":"1/4-20 UNC","tightestToleranceInch":null,"quantity":5,"quoteQuantities":[5,10]}$row$::jsonb),false),'Replayed wrapper partial request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"partial","reviewFields":["finish"],"missingFields":["revision","tightestToleranceInch"],"warningCount":1,"warnings":[],"pageCount":2,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Replayed wrapper partial extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Spacer","partNumber":"SP-100","revision":"C","material":"304 Stainless Steel","finish":"Passivate","threads":"","tightestToleranceInch":0.0005,"quantity":3,"quoteQuantities":[3]}$row$::jsonb),false),'Replayed wrapper complete request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":1,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Replayed wrapper complete extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Block","partNumber":"BLK-1","revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Replayed wrapper noDrawing request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":["revision","material","finish","tightestToleranceInch"],"warningCount":1,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":false,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Replayed wrapper noDrawing extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":null,"partNumber":null,"revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Replayed wrapper queued request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"queued","reviewFields":[],"missingFields":["description","partNumber","revision","material","finish","tightestToleranceInch"],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Replayed wrapper queued extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":null,"partNumber":null,"revision":null,"material":null,"finish":null,"threads":"","tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Replayed wrapper failed request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"failed","reviewFields":[],"missingFields":["description","partNumber","revision","material","finish","tightestToleranceInch"],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":"pdf_parse_failed","lastFailureMessage":"The PDF could not be parsed."}$row$::jsonb),false),'Replayed wrapper failed extraction');
select ok(coalesce((not exists(select from jsonb_array_elements(public.api_list_client_part_metadata(
 array['97800000-0000-4000-8000-000000000931']::uuid[])) p where not p ? 'requestMetadata')),false),'Replayed wrapper retains public request metadata wrapper');
reset role;
rollback to savepoint repository_control;
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"97800000-0000-4000-8000-000000000911","role":"authenticated","aal":"aal1"}',
  true
); -- NOSONAR: deterministic fixture identity

select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Untitled part","partNumber":null,"revision":null,"material":"Aluminum 6061-T6","finish":null,"threads":null,"tightestToleranceInch":null,"quantity":5,"quoteQuantities":[5,10,5,0]}$row$::jsonb),false),'Restored control partial request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each((pg_temp.ovd978_part('97800000-0000-4000-8000-000000000951') -> 'clientExtraction')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"partial","reviewFields":["finish"],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":2,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Restored control partial extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Untitled part","partNumber":null,"revision":null,"material":"Unknown material","finish":null,"threads":null,"tightestToleranceInch":null,"quantity":3,"quoteQuantities":[3]}$row$::jsonb),false),'Restored control complete request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each((pg_temp.ovd978_part('97800000-0000-4000-8000-000000000955') -> 'clientExtraction')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":1,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Restored control complete extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Untitled part","partNumber":null,"revision":null,"material":"Unknown material","finish":null,"threads":null,"tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Restored control noDrawing request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each((pg_temp.ovd978_part('97800000-0000-4000-8000-000000000956') -> 'clientExtraction')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"succeeded","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":false,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Restored control noDrawing extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Untitled part","partNumber":null,"revision":null,"material":"Unknown material","finish":null,"threads":null,"tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Restored control queued request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each((pg_temp.ovd978_part('97800000-0000-4000-8000-000000000953') -> 'clientExtraction')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"queued","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":null,"lastFailureMessage":null}$row$::jsonb),false),'Restored control queued extraction');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each(pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954')) x where x.key=any(array['description','partNumber','revision','material','finish','threads','tightestToleranceInch','quantity','quoteQuantities']))=$row${"description":"Untitled part","partNumber":null,"revision":null,"material":"Unknown material","finish":null,"threads":null,"tightestToleranceInch":null,"quantity":1,"quoteQuantities":[1]}$row$::jsonb),false),'Restored control failed request');
select ok(coalesce(((select jsonb_object_agg(x.key,x.value) from jsonb_each((pg_temp.ovd978_part('97800000-0000-4000-8000-000000000954') -> 'clientExtraction')) x where x.key=any(array['lifecycle','reviewFields','missingFields','warningCount','warnings','pageCount','hasCadFile','hasDrawingFile','lastFailureCode','lastFailureMessage']))=$row${"lifecycle":"failed","reviewFields":[],"missingFields":[],"warningCount":0,"warnings":[],"pageCount":0,"hasCadFile":true,"hasDrawingFile":true,"lastFailureCode":"pdf_parse_failed","lastFailureMessage":"The PDF could not be parsed."}$row$::jsonb),false),'Restored control failed extraction');
select ok(coalesce((not exists(select from jsonb_array_elements(public.api_list_client_part_metadata(
 array['97800000-0000-4000-8000-000000000931']::uuid[])) p where not p ? 'requestMetadata')),false),'Restored control retains public request metadata wrapper');
reset role;
select * from finish();
rollback;
