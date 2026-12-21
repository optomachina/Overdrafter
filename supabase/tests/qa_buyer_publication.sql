-- Disposable smoke only. No provider or worker. Match e2e/intake.spec.ts on the same job.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(26);

select gen_random_uuid() as org, gen_random_uuid() as buyer, gen_random_uuid() as estimator,
       gen_random_uuid() as outsider, gen_random_uuid() as policy, gen_random_uuid() as job,
       gen_random_uuid() as part \gset
insert into auth.users (id, aud, role, email, email_confirmed_at) values
  (:'buyer', 'authenticated', 'authenticated', 'buyer-publication@example.test', now()),
  (:'estimator', 'authenticated', 'authenticated', 'estimate-publication@example.test', now()),
  (:'outsider', 'authenticated', 'authenticated', 'unrelated-publication@example.test', now());
insert into public.organizations (id, name, slug) values (:'org', 'Synthetic publication', 'synthetic-publication');
insert into public.organization_memberships (organization_id, user_id, role) values
  (:'org', :'buyer', 'client'), (:'org', :'estimator', 'internal_estimator');
insert into public.pricing_policies (id, organization_id, version, markup_percent, currency_minor_unit)
values (:'policy', :'org', 'fixture-2026-03-10', 12, 0.01);
-- currency_minor_unit is expressed in dollars. The old fixture made both offers $100.
select is(public.apply_markup(15, 12, 100), 100::numeric, 'old increment obscures the lower price');
select is(public.apply_markup(31.25, 12, 100), 100::numeric, 'old increment creates an artificial tie');
select is(public.apply_markup(31.26, 12, 0.01), 35.02::numeric, 'a fractional cent rounds up');
select is(public.get_active_pricing_policy_id(:'org'), :'policy'::uuid, 'organization policy takes precedence');
insert into public.jobs (id, organization_id, created_by, title, status, active_pricing_policy_id)
values (:'job', :'org', :'buyer', 'Synthetic bracket', 'uploaded', public.get_active_pricing_policy_id(:'org'));
insert into public.parts (id, job_id, organization_id, name, normalized_key, quantity)
values (:'part', :'job', :'org', 'Bracket', 'bracket', 1);

create function pg_temp.act_as(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', actor::text, true),
         set_config('request.jwt.claims', json_build_object('sub', actor, 'role', 'authenticated')::text, true);
$$;
create temporary table lanes (
  seq int primary key, vendor public.vendor_name unique, supplier text, price numeric, days int, result jsonb
) on commit drop;
insert into lanes (seq, vendor, supplier, price, days) values
  (1, 'xometry', 'Xometry', 19.50, 8), (2, 'fictiv', 'Fictiv', 31.25, 4),
  (3, 'rmfg', 'RMFG', 15, 5), (4, 'quickparts', 'Quickparts', 48.75, 11),
  (5, 'sendcutsend', 'SendCutSend', 22.25, 6), (6, 'oshcut', 'OSH Cut', 21.25, 7);
grant select, update (result) on lanes to authenticated;

-- Use a loop for six sequential estimator calls. Never reexecute a write for a readback.
create function pg_temp.record_lanes(job_id uuid, part_id uuid) returns void language plpgsql as $$
declare lane record;
begin
  for lane in select * from lanes order by seq loop
    update lanes set result = public.api_record_manual_vendor_quote(
      job_id, part_id, lane.vendor, p_offers => jsonb_build_array(jsonb_build_object(
        'supplier', lane.supplier, 'totalPriceUsd', lane.price, 'unitPriceUsd', null,
        'leadTimeBusinessDays', lane.days, 'laneLabel', 'Primary offer',
        'sourcing', case when lane.vendor = 'rmfg' then 'Domestic' end,
        'quoteRef', 'DEMO-' || lane.vendor::text || '-' || left(job_id::text, 8)
      ))) where seq = lane.seq;
  end loop;
end;
$$;
set local role authenticated;
select pg_temp.act_as(:'estimator');
select pg_temp.record_lanes(:'job', :'part');
select is((select count(distinct result->>'quoteRunId') from lanes), 1::bigint, 'one quote run');
select is((select count(distinct result->>'vendorQuoteResultId') from lanes), 6::bigint, 'six result IDs');
select is((select array_agg(seq) from lanes where (result->>'createdNewQuoteRun')::boolean),
          array[1], 'only the first save creates a run');
select result->>'quoteRunId' as run from lanes where seq = 1 \gset
select ok(public.api_get_quote_run_readiness(:'run') @>
  '{"ready":false,"successfulVendorQuotes":6,"priorRequirementsMatch":false,
    "reasons":["Auto-publication requires a prior published package with unchanged approved requirements."]}'::jsonb,
  'the first publication needs estimator approval');
reset role;
select is((select count(*) from public.published_quote_packages where job_id = :'job'), 0::bigint,
          'no automatic publication');
select is((select count(*) from lanes l
  join public.vendor_quote_results r on r.id = (l.result->>'vendorQuoteResultId')::uuid
  join public.vendor_quote_offers o on o.vendor_quote_result_id = r.id
  where r.quote_run_id = :'run' and r.part_id = :'part' and r.vendor = l.vendor and r.quote_url is null
    and r.unit_price_usd is null and o.unit_price_usd is null and o.supplier = l.supplier
    and o.total_price_usd = l.price and o.lead_time_business_days = l.days
    and o.geographic_origin = 'unknown'), 6::bigint, 'six exact total-only sources with unverified origin');

set local role authenticated;
select pg_temp.act_as(:'buyer');
select throws_ok(format('select public.api_publish_quote_package(%L,%L,null,true)', :'job', :'run'),
  'P0001', 'Only internal users can publish quote packages.', 'buyer cannot force publication');
select pg_temp.act_as(:'estimator');
select public.api_publish_quote_package(:'job', :'run', null, true) as package \gset
select pg_temp.act_as(:'buyer');
select is((select count(*) from public.published_quote_packages where id = :'package'
  and job_id = :'job' and quote_run_id = :'run' and not auto_published and published_by = :'estimator'),
  1::bigint, 'buyer reads the estimator-approved package');
select is((select count(*) from public.published_quote_options where package_id = :'package'), 2::bigint,
          'balanced repeats the cheapest option and adds no duplicate');

-- Read through the buyer RPC, not the estimator tables. Match exact result and offer IDs.
with snapshot as (
  select public.api_list_client_quote_workspace(array[:'job'::uuid])->0 as item
), sources as (
  select q, o from snapshot cross join lateral jsonb_array_elements(item->'vendorQuotes') q
    cross join lateral jsonb_array_elements(q->'offers') o
  where item->>'jobId' = :'job' and item#>>'{latestQuoteRun,id}' = :'run'
)
select is((select count(*) from sources s
  join lanes l on l.result->>'vendorQuoteResultId' = s.q->>'id'
  join public.published_quote_options p on p.source_vendor_quote_id::text = s.q->>'id'
    and p.source_vendor_quote_offer_id::text = s.o->>'id'
  where p.package_id = :'package' and s.q#>>'{raw_payload,source}' = 'manual-quote-intake'
    and s.o->>'vendor_quote_result_id' = s.q->>'id' and s.o->'unit_price_usd' = 'null'::jsonb
    and s.o->>'geographic_origin' = 'unknown' and (s.o->>'total_price_usd')::numeric = l.price
    and (s.q->>'requested_quantity')::integer = p.requested_quantity and p.requested_quantity = 1
    and p.lead_time_business_days = l.days
    and ((l.vendor = 'rmfg' and s.o->>'sourcing' = 'Domestic' and p.option_kind = 'lowest_cost'
          and p.label = 'Lowest Cost' and p.published_price_usd = 16.80)
      or (l.vendor = 'fictiv' and p.option_kind = 'fastest_delivery'
          and p.label = 'Fastest Delivery' and p.published_price_usd = 35.00))),
  2::bigint, 'both marked-up choices match their exact source in the buyer workspace');
select id as cheapest from public.published_quote_options
where package_id = :'package' and option_kind = 'lowest_cost' \gset
select is((select count(*) from public.client_selections where package_id = :'package'), 0::bigint,
          'no selection is made on behalf of the buyer');
select public.api_select_quote_option(:'package', :'cheapest', null) as receipt \gset

select pg_temp.act_as(:'outsider');
select is(public.api_list_client_quote_workspace(array[:'job'::uuid]), '[]'::jsonb, 'unrelated user sees no job');
select is((select count(*) from public.published_quote_packages where id = :'package'), 0::bigint,
          'unrelated user sees no package');
select is((select count(*) from public.published_quote_options where package_id = :'package'), 0::bigint,
          'unrelated user sees no published options');
select is((select count(*) from public.client_selections where package_id = :'package'), 0::bigint,
          'unrelated user sees no receipt');
select throws_ok(format('select public.api_select_quote_option(%L,%L,null)', :'package', :'cheapest'),
  'P0001', format('You do not have access to package %s', :'package'), 'unrelated user cannot select');

select pg_temp.act_as(:'buyer');
select is((select array_agg(id) from public.client_selections where package_id = :'package'),
          array[:'receipt'::uuid], 'exactly one saved buyer receipt');
select ok(exists(select from public.client_selections where id = :'receipt' and selected_by = :'buyer'
  and package_id = :'package' and option_id = :'cheapest'), 'receipt matches published option and buyer');
select ok(exists(select from public.jobs where id = :'job' and status = 'client_selected'
  and selected_vendor_quote_offer_id is null), 'selection does not use a legacy offer pointer');
reset role;
select is((select count(*) from public.audit_events where job_id = :'job'
  and event_type = 'job.manual_vendor_quote_recorded'), 6::bigint, 'six saves audited');
select is((select count(*) from public.audit_events where job_id = :'job'
  and event_type = 'job.quote_package_published'), 1::bigint, 'one publication audited');
select is((select count(*) from public.audit_events where job_id = :'job'
  and event_type = 'client.quote_option_selected'), 1::bigint, 'one selection audited');
select * from finish();
rollback;
