-- OVD-1309. Exercise the estimator form RPC, separate from inbox completion.
begin;
select plan(21);

create temporary table intake_ids on commit drop as
select gen_random_uuid() as org_id, gen_random_uuid() as job_id, gen_random_uuid() as part_id,
       gen_random_uuid() as buyer_id, gen_random_uuid() as estimator_id;
grant select on intake_ids to authenticated;

insert into auth.users (id, aud, role, email, email_confirmed_at)
select buyer_id, 'authenticated', 'authenticated', 'manual-buyer@example.test', now() from intake_ids
union all
select estimator_id, 'authenticated', 'authenticated', 'manual-estimator@example.test', now() from intake_ids;

insert into public.organizations (id, name, slug)
select org_id, 'Synthetic quote status', 'synthetic-quote-status' from intake_ids;

insert into public.organization_memberships (organization_id, user_id, role)
select org_id, buyer_id, 'client' from intake_ids;
insert into public.organization_memberships (organization_id, user_id, role)
select org_id, estimator_id, 'internal_estimator' from intake_ids;

insert into public.jobs (id, organization_id, created_by, title, status)
select job_id, org_id, buyer_id, 'Synthetic bracket', 'uploaded' from intake_ids;
insert into public.parts (id, job_id, organization_id, name, normalized_key, quantity)
select part_id, job_id, org_id, 'Bracket', 'bracket', 1 from intake_ids;

create temp view captured as
 select q.id as run_id, q.requested_auto_publish as auto_publish,
 r.id as rid,r.vendor::text as vendor,r.status::text as state,r.requested_quantity as qty,
 r.total_price_usd as summary,r.lead_time_business_days as lead,r.quote_url as url,
 r.raw_payload->>'source' as origin,o.supplier,o.total_price_usd as price,
 o.lead_time_business_days as days,o.quote_ref as ref,o.sourcing,o.geographic_origin as location
 from public.quote_runs q join intake_ids i on q.job_id=i.job_id
 join public.vendor_quote_results r on r.quote_run_id=q.id and r.part_id=i.part_id
 join public.vendor_quote_offers o on o.vendor_quote_result_id=r.id;
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($sql$select public.api_record_manual_vendor_quote(
 p_job_id=>job_id,p_part_id=>part_id,p_vendor=>'xometry',p_status=>'official_quote_received',
 p_summary_note=>null,p_source_text=>null,p_quote_url=>null,
 p_offers=>'[{"laneLabel":"Primary offer","totalPriceUsd":19.5,"leadTimeBusinessDays":8,"unitPriceUsd":null,"quoteRef":"DEMO-xometry-aabbccdd","quoteDateIso":null,"validUntilIso":null,"validityDurationDays":null,"validitySource":null,"validityTerms":null,"sourcing":null,"tier":null,"process":null,"material":null,"finish":null,"notes":null}]'::jsonb,p_artifacts=>'[]'::jsonb) from intake_ids$sql$,
 'original xometry form input accepted');
reset role;
select ok((select count(*)=1 and bool_and(price=19.5 and summary=price and lead=days and days=8
 and ref='DEMO-xometry-aabbccdd' and qty=1 and supplier='Xometry' and origin='manual-quote-intake'
 and url is null and state='official_quote_received' and location='unknown' and sourcing is null)
 from captured where vendor='xometry'),'xometry recorded with Xometry, required fields and unknown geography');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($sql$select public.api_record_manual_vendor_quote(
 p_job_id=>job_id,p_part_id=>part_id,p_vendor=>'fictiv',p_status=>'official_quote_received',
 p_summary_note=>null,p_source_text=>null,p_quote_url=>null,
 p_offers=>'[{"laneLabel":"Primary offer","totalPriceUsd":31.25,"leadTimeBusinessDays":4,"unitPriceUsd":null,"quoteRef":"DEMO-fictiv-aabbccdd","quoteDateIso":null,"validUntilIso":null,"validityDurationDays":null,"validitySource":null,"validityTerms":null,"sourcing":null,"tier":null,"process":null,"material":null,"finish":null,"notes":null}]'::jsonb,p_artifacts=>'[]'::jsonb) from intake_ids$sql$,
 'original fictiv form input accepted');
reset role;
select ok((select count(*)=1 and bool_and(price=31.25 and summary=price and lead=days and days=4
 and ref='DEMO-fictiv-aabbccdd' and qty=1 and supplier='Fictiv' and origin='manual-quote-intake'
 and url is null and state='official_quote_received' and location='unknown' and sourcing is null)
 from captured where vendor='fictiv'),'fictiv recorded with Fictiv, required fields and unknown geography');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($sql$select public.api_record_manual_vendor_quote(
 p_job_id=>job_id,p_part_id=>part_id,p_vendor=>'rmfg',p_status=>'official_quote_received',
 p_summary_note=>null,p_source_text=>null,p_quote_url=>null,
 p_offers=>'[{"laneLabel":"Primary offer","totalPriceUsd":15,"leadTimeBusinessDays":5,"unitPriceUsd":null,"quoteRef":"DEMO-rmfg-aabbccdd","quoteDateIso":null,"validUntilIso":null,"validityDurationDays":null,"validitySource":null,"validityTerms":null,"sourcing":"Domestic","tier":null,"process":null,"material":null,"finish":null,"notes":null}]'::jsonb,p_artifacts=>'[]'::jsonb) from intake_ids$sql$,
 'original rmfg form input accepted');
reset role;
select ok((select count(*)=1 and bool_and(price=15 and summary=price and lead=days and days=5
 and ref='DEMO-rmfg-aabbccdd' and qty=1 and supplier='Rmfg' and origin='manual-quote-intake'
 and url is null and state='official_quote_received' and location='unknown' and sourcing='Domestic')
 from captured where vendor='rmfg'),'rmfg recorded with Rmfg, required fields and unknown geography');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($sql$select public.api_record_manual_vendor_quote(
 p_job_id=>job_id,p_part_id=>part_id,p_vendor=>'quickparts',p_status=>'official_quote_received',
 p_summary_note=>null,p_source_text=>null,p_quote_url=>null,
 p_offers=>'[{"laneLabel":"Primary offer","totalPriceUsd":48.75,"leadTimeBusinessDays":11,"unitPriceUsd":null,"quoteRef":"DEMO-quickparts-aabbccdd","quoteDateIso":null,"validUntilIso":null,"validityDurationDays":null,"validitySource":null,"validityTerms":null,"sourcing":null,"tier":null,"process":null,"material":null,"finish":null,"notes":null}]'::jsonb,p_artifacts=>'[]'::jsonb) from intake_ids$sql$,
 'original quickparts form input accepted');
reset role;
select ok((select count(*)=1 and bool_and(price=48.75 and summary=price and lead=days and days=11
 and ref='DEMO-quickparts-aabbccdd' and qty=1 and supplier='Quickparts' and origin='manual-quote-intake'
 and url is null and state='official_quote_received' and location='unknown' and sourcing is null)
 from captured where vendor='quickparts'),'quickparts recorded with Quickparts, required fields and unknown geography');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($sql$select public.api_record_manual_vendor_quote(
 p_job_id=>job_id,p_part_id=>part_id,p_vendor=>'sendcutsend',p_status=>'official_quote_received',
 p_summary_note=>null,p_source_text=>null,p_quote_url=>null,
 p_offers=>'[{"laneLabel":"Primary offer","totalPriceUsd":22.25,"leadTimeBusinessDays":6,"unitPriceUsd":null,"quoteRef":"DEMO-sendcutsend-aabbccdd","quoteDateIso":null,"validUntilIso":null,"validityDurationDays":null,"validitySource":null,"validityTerms":null,"sourcing":null,"tier":null,"process":null,"material":null,"finish":null,"notes":null}]'::jsonb,p_artifacts=>'[]'::jsonb) from intake_ids$sql$,
 'original sendcutsend form input accepted');
reset role;
select ok((select count(*)=1 and bool_and(price=22.25 and summary=price and lead=days and days=6
 and ref='DEMO-sendcutsend-aabbccdd' and qty=1 and supplier='SendCutSend' and origin='manual-quote-intake'
 and url is null and state='official_quote_received' and location='unknown' and sourcing is null)
 from captured where vendor='sendcutsend'),'sendcutsend recorded with SendCutSend, required fields and unknown geography');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($sql$select public.api_record_manual_vendor_quote(
 p_job_id=>job_id,p_part_id=>part_id,p_vendor=>'oshcut',p_status=>'official_quote_received',
 p_summary_note=>null,p_source_text=>null,p_quote_url=>null,
 p_offers=>'[{"laneLabel":"Primary offer","totalPriceUsd":21.25,"leadTimeBusinessDays":7,"unitPriceUsd":null,"quoteRef":"DEMO-oshcut-aabbccdd","quoteDateIso":null,"validUntilIso":null,"validityDurationDays":null,"validitySource":null,"validityTerms":null,"sourcing":null,"tier":null,"process":null,"material":null,"finish":null,"notes":null}]'::jsonb,p_artifacts=>'[]'::jsonb) from intake_ids$sql$,
 'original oshcut form input accepted');
reset role;
select ok((select count(*)=1 and bool_and(price=21.25 and summary=price and lead=days and days=7
 and ref='DEMO-oshcut-aabbccdd' and qty=1 and supplier='Oshcut' and origin='manual-quote-intake'
 and url is null and state='official_quote_received' and location='unknown' and sourcing is null)
 from captured where vendor='oshcut'),'oshcut recorded with Oshcut, required fields and unknown geography');
select ok((select count(*)=6 and count(distinct run_id)=1 and count(distinct rid)=6 and bool_and(not auto_publish) from captured),'six original results in the same manual run');
create temp table original as table captured;
savepoint before_correction;
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($sql$select public.api_record_manual_vendor_quote(
 p_job_id=>job_id,p_part_id=>part_id,p_vendor=>'rmfg',p_status=>'official_quote_received',
 p_summary_note=>null,p_source_text=>null,p_quote_url=>null,
 p_offers=>'[{"laneLabel":"Primary offer","totalPriceUsd":15,"leadTimeBusinessDays":5,"unitPriceUsd":null,"quoteRef":"DEMO-rmfg-aabbccdd","quoteDateIso":null,"validUntilIso":null,"validityDurationDays":null,"validitySource":null,"validityTerms":null,"sourcing":"Domestic","tier":null,"process":null,"material":null,"finish":null,"notes":null,"supplier":"RMFG"}]'::jsonb,p_artifacts=>'[]'::jsonb) from intake_ids$sql$,
 'explicit display name rmfg form input accepted');
reset role;
select ok((select count(*)=1 and bool_and(supplier='RMFG' and location='unknown' and url is null)
 from captured where vendor='rmfg'),'RMFG display name survives without changing origin');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($sql$select public.api_record_manual_vendor_quote(
 p_job_id=>job_id,p_part_id=>part_id,p_vendor=>'oshcut',p_status=>'official_quote_received',
 p_summary_note=>null,p_source_text=>null,p_quote_url=>null,
 p_offers=>'[{"laneLabel":"Primary offer","totalPriceUsd":21.25,"leadTimeBusinessDays":7,"unitPriceUsd":null,"quoteRef":"DEMO-oshcut-aabbccdd","quoteDateIso":null,"validUntilIso":null,"validityDurationDays":null,"validitySource":null,"validityTerms":null,"sourcing":null,"tier":null,"process":null,"material":null,"finish":null,"notes":null,"supplier":"OSH Cut"}]'::jsonb,p_artifacts=>'[]'::jsonb) from intake_ids$sql$,
 'explicit display name oshcut form input accepted');
reset role;
select ok((select count(*)=1 and bool_and(supplier='OSH Cut' and location='unknown' and url is null)
 from captured where vendor='oshcut'),'OSH Cut display name survives without changing origin');
select ok((select count(*)=6 and bool_and((to_jsonb(a)-'supplier')=(to_jsonb(b)-'supplier'))
 from original a join captured b on a.rid=b.rid),'same six result IDs, amounts, lead times, scope labels and source apart from the two display names');
select ok((select status='internal_review' from public.jobs j join intake_ids i on i.job_id=j.id),'stays in review');
select ok((not exists(select 1 from public.published_quote_packages p join public.quote_runs q on q.id=p.quote_run_id join intake_ids i on i.job_id=q.job_id)),'nothing published');
rollback to savepoint before_correction;
select ok((not exists(table original except all table captured) and not exists(table captured except all table original)),'savepoint restores original six inputs');
select * from finish();
rollback;
