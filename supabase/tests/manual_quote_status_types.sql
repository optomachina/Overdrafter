-- OVD-1309. Exercise the estimator form RPC, separate from inbox completion.
begin;
select plan(9);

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

select ok(not has_function_privilege(
  'anon',
  'public.api_record_manual_vendor_quote(uuid,uuid,public.vendor_name,public.vendor_status,text,text,text,jsonb,jsonb)',
  'execute'
), 'anonymous users cannot record an offer');

set local role authenticated;
select set_config('request.jwt.claim.sub', buyer_id::text, true) from intake_ids;
select throws_ok(
  $$select public.api_record_manual_vendor_quote(job_id, part_id, 'xometry',
    p_offers => '[{"totalPriceUsd":19.50}]') from intake_ids$$,
  'P0001', 'Only internal users can record manual vendor quotes.',
  'the buyer cannot record an internal quote for their own job'
);
reset role;
select is((select count(*) from public.quote_runs r join intake_ids i on i.job_id = r.job_id),
          0::bigint, 'denial leaves no quote run');

set local role authenticated;
select set_config('request.jwt.claim.sub', estimator_id::text, true) from intake_ids;
select lives_ok(
  $$select public.api_record_manual_vendor_quote(job_id, part_id, 'xometry',
    p_offers => '[{"totalPriceUsd":19.50,"leadTimeBusinessDays":8,"quoteRef":"FIRST"}]') from intake_ids$$,
  'an estimator can save the first offer'
);
select lives_ok(
  $$select public.api_record_manual_vendor_quote(job_id, part_id, 'fictiv',
    p_offers => '[{"totalPriceUsd":31.25,"leadTimeBusinessDays":4,"quoteRef":"SECOND"}]') from intake_ids$$,
  'the second supplier can be added to the same job'
);
reset role;

select is((select array_agg(r.status::text) from public.quote_runs r join intake_ids i on i.job_id = r.job_id),
          array['completed'], 'both saves share one completed run');
select is((select j.status::text from public.jobs j join intake_ids i on i.job_id = j.id),
          'internal_review', 'the job reaches internal review');
select results_eq(
  $$select r.vendor::text, o.total_price_usd::numeric, o.lead_time_business_days::integer, o.quote_ref::text
    from public.vendor_quote_results r
    join intake_ids i on i.part_id = r.part_id
    join public.vendor_quote_offers o on o.vendor_quote_result_id = r.id
    order by o.quote_ref$$,
  $$values ('xometry', 19.50, 8, 'FIRST'), ('fictiv', 31.25, 4, 'SECOND')$$,
  'price, lead time and reference stay with the supplier'
);
select is((select count(*) from public.published_quote_packages p
           join public.quote_runs r on p.quote_run_id = r.id
           join intake_ids i on i.job_id = r.job_id),
          0::bigint, 'manual intake does not publish offers');

select * from finish();
rollback;
