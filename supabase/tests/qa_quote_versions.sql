-- Synthetic quote history only. No file bytes, worker, storage or supplier.
begin;
set local search_path = public, extensions;

create extension if not exists pgtap with schema extensions;
select plan(23);

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data)
values
  ('a4a40000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'pdm-editor@example.test', timezone('utc', now()), '{"provider":"email"}'::jsonb),
  ('a4a40000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'pdm-other@example.test', timezone('utc', now()), '{"provider":"email"}'::jsonb),
  ('a4a40000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'pdm-reader@example.test', timezone('utc', now()), '{"provider":"email"}'::jsonb);

insert into public.organizations (id, name, slug)
values
  ('a4a40000-0000-4000-8000-000000000010', 'PDM org', 'pdm-org'),
  ('a4a40000-0000-4000-8000-000000000011', 'PDM other org', 'pdm-other-org');

insert into public.organization_memberships (organization_id, user_id, role)
values
  ('a4a40000-0000-4000-8000-000000000010', 'a4a40000-0000-4000-8000-000000000001', 'client'),
  ('a4a40000-0000-4000-8000-000000000010', 'a4a40000-0000-4000-8000-000000000003', 'client'),
  ('a4a40000-0000-4000-8000-000000000011', 'a4a40000-0000-4000-8000-000000000002', 'client');


create temp table examples as
select name, stored, trusted, quoted, should_link,
 gen_random_uuid() as job, gen_random_uuid() as file_id, gen_random_uuid() as part,
 gen_random_uuid() as request, gen_random_uuid() as run_id, gen_random_uuid() as lane,
 'a4a40000-0000-4000-8000-000000000001'::uuid as actor,
 'a4a40000-0000-4000-8000-000000000010'::uuid as org
from (values
 ('both-match', 'a','a','a',true),
 ('stored-only','a',null,'a',true),
 ('trusted-only',null,'a','a',true),
 ('no-snapshot','a','a',null,true),
 ('conflict','b','b','a',false),
 ('unverified',null,null,'a',false),
 ('stored-differs','b','a','a',true),
 ('trusted-differs','a','b','a',true)
) as inputs(name,stored,trusted,quoted,should_link);

insert into public.jobs(id,organization_id,created_by,title)
select job,org,actor,name from examples;
insert into public.job_files(id,job_id,organization_id,uploaded_by,storage_path,original_name,
 normalized_name,file_kind,content_sha256,trusted_content_sha256)
select file_id,job,org,actor,'pdm/'||name||'.step',name||'.step',name,'cad',
 repeat(stored,64),repeat(trusted,64) from examples;
insert into public.parts(id,job_id,organization_id,name,normalized_key,cad_file_id)
select part,job,org,name,name,file_id from examples;
insert into public.quote_requests(id,organization_id,job_id,requested_by,requested_vendors)
select request,org,job,actor,array['xometry']::public.vendor_name[] from examples;
insert into public.quote_runs(id,job_id,organization_id,initiated_by,quote_request_id)
select run_id,job,org,actor,request from examples;
insert into public.quote_request_lanes(id,organization_id,quote_request_id,quote_run_id,
 part_id,vendor,requested_quantity,scope_fingerprint,scope_snapshot)
select lane,org,request,run_id,part,'xometry',1,repeat('c',64),
 case when quoted is null then '{}'::jsonb else
 jsonb_build_object('part',jsonb_build_object('cad',jsonb_build_object('sha256',repeat(quoted,64)))) end
from examples;
create temp view observed as
select e.name,e.should_link,p.pdm_item_version_id as version_id,p.pdm_item_id as item_id,
 l.item_version_id as lane_version,r.item_version_id as request_version,r.free_quote_item_id as allowance,
 l.scope_snapshot,l.scope_fingerprint,r.status
from examples e join public.parts p on p.id=e.part
join public.quote_requests r on r.id=e.request
join public.quote_request_lanes l on l.id=e.lane;
select ok((select count(*)=8 and bool_and(version_id is null and lane_version is null
 and request_version is null and allowance is null) from observed),'all eight synthetic histories start unlinked');
create temp table original as table observed;
savepoint unlinked;
create temp table results as select public.pdm_backfill_legacy_placements() as changes;
select ok((select count(*)=8 and count(distinct version_id)=8 and count(distinct item_id)=8 from observed),
 'each independent part gets a distinct version and item');
select is(lane_version,case when should_link then version_id else null end,
 'lane version for '||name) from observed order by name;
select ok(case when should_link then request_version=version_id and allowance=item_id
 else request_version is null and allowance is null end,'request and allowance for '||name) from observed order by name;
select ok((select count(*)=8 from observed a join original b using(name)
 where a.scope_snapshot=b.scope_snapshot and a.scope_fingerprint=b.scope_fingerprint and a.status=b.status),
 'all original scopes, fingerprints and request statuses survive');
create temp table linked as table observed;
select ok((select (changes->>'lanesPinned')::int=6 and (changes->>'quoteRequestsPinned')::int=6 from results),
 'only six of eight lanes and requests are linked');
update public.job_files f set content_sha256=repeat('d',64),trusted_content_sha256=repeat('d',64)
from examples e where f.id=e.file_id and e.should_link;
select ok((select count(*)=6 from examples e join public.job_files f on f.id=e.file_id
 where f.content_sha256=repeat('d',64) and f.trusted_content_sha256=repeat('d',64)),
 'linked fixture file hashes have now changed');
create temp table replay as select public.pdm_backfill_legacy_placements() as changes;
select ok((select (changes->>'lanesPinned')::int=0 and (changes->>'quoteRequestsPinned')::int=0
 and (changes->>'partsLinked')::int=0 from replay)
 and not exists(table linked except all table observed) and not exists(table observed except all table linked),
 'replay does not repoint, clear or create links when stored hashes change');
rollback to savepoint unlinked;
select ok(not exists(table original except all table observed) and not exists(table observed except all table original),
 'rolling back the transaction restores all eight unlinked histories');
select * from finish();
rollback;
