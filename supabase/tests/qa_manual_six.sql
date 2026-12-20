-- Only synthetic offers in one transaction. No network or vendor adapters.
-- OVD-1309. Exercise the estimator form RPC, separate from inbox completion.
begin;
select plan(32);
-- The original HTTP error came from a routine with public visible.
-- The review inverse pins pg_catalog. Verify both exact type spellings.
set local search_path = pg_catalog, public, extensions;
select is(pg_catalog.format_type('public.quote_run_status'::regtype, null),'quote_run_status','older public path renders the bare type');
set local search_path = pg_catalog, extensions;
select is(pg_catalog.format_type('public.quote_run_status'::regtype, null),'public.quote_run_status','restricted path qualifies the type');
set local search_path = public, extensions;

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

create temp view qa_manual_code as
  select prosrc,proowner,prosecdef,proconfig,proacl from pg_proc where oid='public.api_record_manual_vendor_quote(uuid,uuid,public.vendor_name,public.vendor_status,text,text,text,jsonb,jsonb)'::regprocedure;
create temp table qa_fixed as table qa_manual_code;
create temp view qa_rows as
 select q.id as run_id, q.status as run_state, q.requested_auto_publish as auto_publish,
 r.id as rid, r.vendor::text as vendor, r.status::text as state, r.requested_quantity as qty,
 r.total_price_usd as summary, r.lead_time_business_days as earliest,
 r.raw_payload->>'source' as origin, o.id as oid, o.offer_key, o.supplier,
 o.total_price_usd as price, o.lead_time_business_days as days,
 o.quote_ref as ref, o.quote_date as quoted, o.sourcing, o.due_date, o.process, o.material, o.finish
 from public.quote_runs q join intake_ids i on q.job_id=i.job_id
 join public.vendor_quote_results r on r.quote_run_id=q.id and r.part_id=i.part_id
 join public.vendor_quote_offers o on o.vendor_quote_result_id=r.id;
select ok(coalesce((not has_function_privilege('anon','public.api_record_manual_vendor_quote(uuid,uuid,public.vendor_name,public.vendor_status,text,text,text,jsonb,jsonb)','EXECUTE')),false),'anonymous role cannot record manual offers');
\ir fixtures/qa_manual_undo.inc
create temp table qa_old as table qa_manual_code;
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select throws_ok($$select public.api_record_manual_vendor_quote(job_id,part_id,'rmfg',p_offers => '[{"offerId":"rmfg-A","supplier":"RMFG","quoteRef":"SYN-rmfg-A","requestedQuantity":1,"totalPriceUsd":10,"leadTimeBusinessDays":9,"sourcing":"USA","quoteDateIso":"2026-12-15","dueDate":"2027-01-11","process":"Sheet laser cutting","material":"6061-T6","finish":"As cut"}]'::jsonb) from intake_ids$$,'42804','column "status" is of type public.quote_run_status but expression is of type text','original definition reproduces 42804 for a synthetic RMFG offer');
reset role;
select ok(coalesce((not exists(select 1 from public.quote_runs q join intake_ids i on i.job_id=q.job_id)),false),'failure leaves no partial run');
\ir fixtures/qa_manual_apply.inc
select ok(coalesce((not exists ((table qa_fixed except all table qa_manual_code) union all (table qa_manual_code except all table qa_fixed))),false),'first apply matches code, owner, settings and access');
set local role authenticated;
select set_config('request.jwt.claim.sub',buyer_id::text,true) from intake_ids;
select throws_ok($$select public.api_record_manual_vendor_quote(job_id,part_id,'rmfg',p_offers => '[{"offerId":"rmfg-A","supplier":"RMFG","quoteRef":"SYN-rmfg-A","requestedQuantity":1,"totalPriceUsd":10,"leadTimeBusinessDays":9,"sourcing":"USA","quoteDateIso":"2026-12-15","dueDate":"2027-01-11","process":"Sheet laser cutting","material":"6061-T6","finish":"As cut"}]'::jsonb) from intake_ids$$,'P0001','Only internal users can record manual vendor quotes.','buyer cannot act as estimator on own part');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($$select public.api_record_manual_vendor_quote(job_id,part_id,'rmfg',p_offers => '[{"offerId":"rmfg-A","supplier":"RMFG","quoteRef":"SYN-rmfg-A","requestedQuantity":1,"totalPriceUsd":10,"leadTimeBusinessDays":9,"sourcing":"USA","quoteDateIso":"2026-12-15","dueDate":"2027-01-11","process":"Sheet laser cutting","material":"6061-T6","finish":"As cut"}]'::jsonb) from intake_ids$$,'RMFG synthetic manual save succeeds');
reset role;
select ok(coalesce(((select count(*)=1 and bool_and(supplier='RMFG' and ref='SYN-rmfg-A' and price=10
 and days=9 and quoted=date '2026-12-15' and due_date='2027-01-11'
 and sourcing='USA' and qty=1 and state='official_quote_received' and origin='manual-quote-intake'
 and process='Sheet laser cutting' and finish='As cut' and material='6061-T6')
 from qa_rows where vendor='rmfg')),false),'RMFG keeps supplier, reference, dates, total, lead, process, finish and origin');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($$select public.api_record_manual_vendor_quote(job_id,part_id,'oshcut',p_offers => '[{"offerId":"oshcut-A","supplier":"OSH Cut","quoteRef":"SYN-oshcut-A","requestedQuantity":1,"totalPriceUsd":11,"leadTimeBusinessDays":8,"sourcing":"USA","quoteDateIso":"2026-12-15","dueDate":"2027-01-11","process":"Sheet laser cutting","material":"6061-T6","finish":"As cut"}]'::jsonb) from intake_ids$$,'OSH Cut synthetic manual save succeeds');
reset role;
select ok(coalesce(((select count(*)=1 and bool_and(supplier='OSH Cut' and ref='SYN-oshcut-A' and price=11
 and days=8 and quoted=date '2026-12-15' and due_date='2027-01-11'
 and sourcing='USA' and qty=1 and state='official_quote_received' and origin='manual-quote-intake'
 and process='Sheet laser cutting' and finish='As cut' and material='6061-T6')
 from qa_rows where vendor='oshcut')),false),'OSH Cut keeps supplier, reference, dates, total, lead, process, finish and origin');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($$select public.api_record_manual_vendor_quote(job_id,part_id,'sendcutsend',p_offers => '[{"offerId":"sendcutsend-A","supplier":"SendCutSend","quoteRef":"SYN-sendcutsend-A","requestedQuantity":1,"totalPriceUsd":12,"leadTimeBusinessDays":7,"sourcing":"USA","quoteDateIso":"2026-12-15","dueDate":"2027-01-11","process":"Sheet laser cutting","material":"6061-T6","finish":"As cut"}]'::jsonb) from intake_ids$$,'SendCutSend synthetic manual save succeeds');
reset role;
select ok(coalesce(((select count(*)=1 and bool_and(supplier='SendCutSend' and ref='SYN-sendcutsend-A' and price=12
 and days=7 and quoted=date '2026-12-15' and due_date='2027-01-11'
 and sourcing='USA' and qty=1 and state='official_quote_received' and origin='manual-quote-intake'
 and process='Sheet laser cutting' and finish='As cut' and material='6061-T6')
 from qa_rows where vendor='sendcutsend')),false),'SendCutSend keeps supplier, reference, dates, total, lead, process, finish and origin');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($$select public.api_record_manual_vendor_quote(job_id,part_id,'xometry',p_offers => '[{"offerId":"xometry-A","supplier":"Xometry","quoteRef":"SYN-xometry-A","requestedQuantity":1,"totalPriceUsd":13,"leadTimeBusinessDays":6,"sourcing":"USA","quoteDateIso":"2026-12-15","dueDate":"2027-01-11","process":"CNC milling","material":"6061-T6","finish":"As machined"}]'::jsonb) from intake_ids$$,'Xometry synthetic manual save succeeds');
reset role;
select ok(coalesce(((select count(*)=1 and bool_and(supplier='Xometry' and ref='SYN-xometry-A' and price=13
 and days=6 and quoted=date '2026-12-15' and due_date='2027-01-11'
 and sourcing='USA' and qty=1 and state='official_quote_received' and origin='manual-quote-intake'
 and process='CNC milling' and finish='As machined' and material='6061-T6')
 from qa_rows where vendor='xometry')),false),'Xometry keeps supplier, reference, dates, total, lead, process, finish and origin');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($$select public.api_record_manual_vendor_quote(job_id,part_id,'fictiv',p_offers => '[{"offerId":"fictiv-A","supplier":"Fictiv","quoteRef":"SYN-fictiv-A","requestedQuantity":1,"totalPriceUsd":14,"leadTimeBusinessDays":5,"sourcing":"USA","quoteDateIso":"2026-12-15","dueDate":"2027-01-11","process":"CNC milling","material":"6061-T6","finish":"As machined"}]'::jsonb) from intake_ids$$,'Fictiv synthetic manual save succeeds');
reset role;
select ok(coalesce(((select count(*)=1 and bool_and(supplier='Fictiv' and ref='SYN-fictiv-A' and price=14
 and days=5 and quoted=date '2026-12-15' and due_date='2027-01-11'
 and sourcing='USA' and qty=1 and state='official_quote_received' and origin='manual-quote-intake'
 and process='CNC milling' and finish='As machined' and material='6061-T6')
 from qa_rows where vendor='fictiv')),false),'Fictiv keeps supplier, reference, dates, total, lead, process, finish and origin');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($$select public.api_record_manual_vendor_quote(job_id,part_id,'quickparts',p_offers => '[{"offerId":"quickparts-A","supplier":"Quickparts","quoteRef":"SYN-quickparts-A","requestedQuantity":1,"totalPriceUsd":15,"leadTimeBusinessDays":4,"sourcing":"USA","quoteDateIso":"2026-12-15","dueDate":"2027-01-11","process":"CNC milling","material":"6061-T6","finish":"As machined"}]'::jsonb) from intake_ids$$,'Quickparts synthetic manual save succeeds');
reset role;
select ok(coalesce(((select count(*)=1 and bool_and(supplier='Quickparts' and ref='SYN-quickparts-A' and price=15
 and days=4 and quoted=date '2026-12-15' and due_date='2027-01-11'
 and sourcing='USA' and qty=1 and state='official_quote_received' and origin='manual-quote-intake'
 and process='CNC milling' and finish='As machined' and material='6061-T6')
 from qa_rows where vendor='quickparts')),false),'Quickparts keeps supplier, reference, dates, total, lead, process, finish and origin');
select ok(coalesce(((select count(*)=6 and count(distinct run_id)=1 and count(distinct rid)=6 and bool_and(run_state='completed' and auto_publish=false) from qa_rows)),false),'six synthetic saves share one completed run with no automatic publication');
create temp table qa_first as table qa_rows;
\ir fixtures/qa_manual_undo.inc
select ok(coalesce((not exists ((table qa_old except all table qa_manual_code) union all (table qa_manual_code except all table qa_old))),false),'reversal restores previous routine and permissions with safe path');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select throws_ok($$select public.api_record_manual_vendor_quote(job_id,part_id,'rmfg',p_offers => '[{"offerId":"rmfg-B","supplier":"RMFG","quoteRef":"SYN-rmfg-B","requestedQuantity":1,"totalPriceUsd":15,"leadTimeBusinessDays":5,"sourcing":"USA","quoteDateIso":"2026-12-15","dueDate":"2027-01-11","process":"Sheet laser cutting","material":"6061-T6","finish":"As cut"}]'::jsonb) from intake_ids$$,'42804','column "status" is of type public.quote_run_status but expression is of type text','reversal also reproduces the failed update');
reset role;
select ok(coalesce((not exists ((table qa_first except all table qa_rows) union all (table qa_rows except all table qa_first))),false),'failed replacement leaves all six original offers intact');
\ir fixtures/qa_manual_apply.inc
select ok(coalesce((not exists ((table qa_fixed except all table qa_manual_code) union all (table qa_manual_code except all table qa_fixed))),false),'second apply matches code, owner, settings and access');
select ok(coalesce((not exists ((table qa_first except all table qa_rows) union all (table qa_rows except all table qa_first))),false),'replay preserves original prices, lead times, references and row identifiers');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($$select public.api_record_manual_vendor_quote(job_id,part_id,'rmfg',p_offers => '[{"offerId":"rmfg-B","supplier":"RMFG","quoteRef":"SYN-rmfg-B","requestedQuantity":1,"totalPriceUsd":15,"leadTimeBusinessDays":5,"sourcing":"USA","quoteDateIso":"2026-12-15","dueDate":"2027-01-11","process":"Sheet laser cutting","material":"6061-T6","finish":"As cut"},{"offerId":"rmfg-A","supplier":"RMFG","quoteRef":"SYN-rmfg-A","requestedQuantity":1,"totalPriceUsd":10,"leadTimeBusinessDays":9,"sourcing":"USA","quoteDateIso":"2026-12-15","dueDate":"2027-01-11","process":"Sheet laser cutting","material":"6061-T6","finish":"As cut"}]'::jsonb) from intake_ids$$,'RMFG same-quantity replacement supports a faster and a cheaper offer');
reset role;
select ok(coalesce(((select count(*)=2 and count(distinct rid)=1 and count(distinct offer_key)=2 and min(price)=10 and max(price)=15
 and min(days)=5 and max(days)=9 and bool_and(summary=10 and earliest=9)
 from qa_rows where vendor='rmfg' and qty=1)),false),'summary price and lead come from the same cheaper offer');
set local role authenticated;
select set_config('request.jwt.claim.sub',estimator_id::text,true) from intake_ids;
select lives_ok($$select public.api_record_manual_vendor_quote(job_id,part_id,'rmfg',p_offers => '[{"offerId":"rmfg-C","supplier":"RMFG","quoteRef":"SYN-rmfg-C","requestedQuantity":3,"totalPriceUsd":30,"leadTimeBusinessDays":9,"sourcing":"USA","quoteDateIso":"2026-12-15","dueDate":"2027-01-11","process":"Sheet laser cutting","material":"6061-T6","finish":"As cut"}]'::jsonb) from intake_ids$$,'RMFG quantity three can coexist with quantity one');
reset role;
select ok(coalesce(((select count(*)=3 and count(distinct rid)=2 and count(*) filter(where qty=3 and price=30 and ref='SYN-rmfg-C')=1 from qa_rows where vendor='rmfg')),false),'quantity three has its own price and reference');
create temp view qa_other_first as select * from qa_first where vendor<>'rmfg';
create temp view qa_other_now as select * from qa_rows where vendor<>'rmfg';
select ok(coalesce((not exists ((table qa_other_first except all table qa_other_now) union all (table qa_other_now except all table qa_other_first))),false),'other suppliers remain unchanged');
select ok(coalesce(((select status='internal_review' from public.jobs j join intake_ids i on i.job_id=j.id)),false),'job remains under internal review');
select ok(coalesce((not exists(select 1 from public.published_quote_packages p join public.quote_runs q on q.id=p.quote_run_id join intake_ids i on i.job_id=q.job_id)),false),'no package published');
select * from finish();
rollback;
