-- OVD-1179: synthetic controlled-beta vendor sets, permit bindings and rollback.
-- No vendor/network operations; scenario mutations are rolled back before return.
begin;
select no_plan();
\set meter_fixture_limit 20
\ir fixtures/free_quote_meter_setup.inc
select free_meter_fixture.set_identity((select user_id from free_meter_fixture.context));
create schema ovd1179_fixture;

create function ovd1179_fixture.scenario(
  p_vendors public.vendor_name[],
  p_admitted public.vendor_name[] default array[]::public.vendor_name[],
  p_killed public.vendor_name[] default array[]::public.vendor_name[],
  p_applicable public.vendor_name[] default array['xometry','sendcutsend','oshcut','rmfg']::public.vendor_name[],
  p_quantity integer default 1,
  p_legacy boolean default false,
  p_change_set boolean default false,
  p_settlement text default null
) returns jsonb language plpgsql as $$
declare
  v_job uuid := (select job_id from free_meter_fixture.context);
  v_org uuid := (select organization_id from free_meter_fixture.context);
  v_user uuid := (select user_id from free_meter_fixture.context);
  v_approval uuid := gen_random_uuid();
  v_scope jsonb;
  v_response jsonb;
  v_replay jsonb;
  v_observed jsonb;
  v_detail text;
  v_permit private.xometry_beta_dispatch_permits%rowtype;
  v_decisions jsonb := '{}'::jsonb;
  v_decision jsonb;
  v_lane public.quote_request_lanes%rowtype;
  v_claimed timestamptz := clock_timestamp();
  v_grant uuid;
  v_denial text;
  v_waiting jsonb;
  v_settlement jsonb;
  v_repeat_settlement jsonb;
  v_offers jsonb;
  v_reconciliation jsonb;
begin
  begin
    update public.org_vendor_configs set enabled_for_client_quote_requests = false where organization_id = v_org;
    insert into public.org_vendor_configs(organization_id, vendor, enabled_for_client_quote_requests)
    select v_org, vendor, true from unnest(p_vendors) vendor
    on conflict (organization_id,vendor) do update set enabled_for_client_quote_requests = true;
    update public.approved_part_requirements set applicable_vendors = p_applicable,
      quantity = p_quantity, quote_quantities = array[p_quantity]
    where part_id = (select part_id from free_meter_fixture.context);
    -- Review and admission are fixture-only changes rolled back below.
    update private.quote_provider_admission_policies set
      admission_state = 'approved', generic_dispatch_enabled = true,
      policy_revision = 'ovd1179-fixture.v1', evidence_reference = 'OVD-1179',
      permission_basis = 'written_provider_authorization',
      supported_processes = array['laser_cutting']::public.process_types[],
      accepted_file_extensions = array['step','stp','pdf'], session_owner = 'overdrafter_managed',
      reviewed_by = v_user, reviewed_at = now(), expires_at = null, change_reason = 'approval_recorded'
    where provider = any(p_admitted);
    insert into private.provider_dispatch_envelope_reviews(provider,envelope_id,envelope_version,evidence_reference,permit_ttl_seconds)
    select vendor, vendor::text || '-quote-envelope', 1, 'OVD-1179', 300 from unnest(p_admitted) vendor;
    update private.provider_kill_switches set engaged = true where provider = any(p_killed);
    if p_quantity <> 1 then
      -- Use a real per-request grant rather than the global quantity switch.
      select candidate.scope_fingerprint into v_detail
      from private.quote_lane_candidates(v_job, array['xometry']::public.vendor_name[]) candidate;
      insert into private.xometry_beta_quantity_grants(job_id,organization_id,requested_quantity,scope_fingerprint,
        scope_version,grant_reason,granted_by_actor,granted_by_role)
      values(v_job,v_org,p_quantity,v_detail,1,'Synthetic quantity grant fixture','ovd1179 synthetic operator','postgres')
      returning id into v_grant;
    end if;
    begin
      v_scope := public.api_get_xometry_beta_dispatch_scope(v_job,'inch');
    exception when others then
      v_denial := sqlerrm;
    end;
    if p_change_set then
      update public.org_vendor_configs set enabled_for_client_quote_requests=false
      where organization_id=v_org and vendor='rmfg';
    end if;
    if v_denial is null then
      begin
        if p_legacy then
          v_response := public.api_request_xometry_beta_dispatch(v_job,'inch',v_scope->>'scopeFingerprint',
            v_scope->>'policyRevision',v_approval,true,true,true);
        else
          v_response := public.api_request_xometry_beta_dispatch(v_job,'inch',v_scope->>'scopeFingerprint',
            v_scope->>'policyRevision',v_approval,true,true,true,p_vendors);
        end if;
      exception when others then v_denial := sqlerrm;
      end;
    end if;
    if v_response ->> 'accepted' = 'true' then
      v_replay := public.api_request_xometry_beta_dispatch(v_job,'inch',v_scope->>'scopeFingerprint',
        v_scope->>'policyRevision',v_approval,true,true,true,p_vendors);
      update public.work_queue set status = 'running',locked_by='ovd1179-fixture',locked_at=v_claimed
      where quote_run_id=(v_response->>'quoteRunId')::uuid;
      update public.vendor_quote_results set status = 'running' where quote_run_id=(v_response->>'quoteRunId')::uuid;
      for v_permit in select * from private.xometry_beta_dispatch_permits where quote_request_id=(v_response->>'quoteRequestId')::uuid
      loop
        select * into strict v_lane from public.quote_request_lanes where id=v_permit.quote_request_lane_id;
        v_decision := public.api_authorize_xometry_beta_worker_dispatch(v_permit.work_queue_task_id,
          v_permit.vendor_quote_result_id,v_lane.scope_snapshot,'ovd1179-fixture',v_claimed);
        v_decisions := v_decisions || jsonb_build_object(v_permit.provider::text,v_decision);
        if v_permit.provider <> 'xometry' then
          update private.provider_kill_switches set engaged=true where provider=v_permit.provider;
          v_decisions := v_decisions || jsonb_build_object(v_permit.provider::text || '_killed',
            public.api_authorize_xometry_beta_worker_dispatch(v_permit.work_queue_task_id,
              v_permit.vendor_quote_result_id,v_lane.scope_snapshot,'ovd1179-fixture',v_claimed));
          update private.provider_kill_switches set engaged=false where provider=v_permit.provider;
          v_decisions := v_decisions || jsonb_build_object(v_permit.provider::text || '_wrong_claim',
            public.api_authorize_xometry_beta_worker_dispatch(v_permit.work_queue_task_id,
              v_permit.vendor_quote_result_id,v_lane.scope_snapshot,'another-worker',v_claimed));
          update private.quote_provider_admission_policies set admission_state='disabled',generic_dispatch_enabled=false,
            policy_revision='ovd1179-fixture-disabled.v1', change_reason='policy_disabled' where provider=v_permit.provider;
          v_decisions := v_decisions || jsonb_build_object(v_permit.provider::text || '_disabled',
            public.api_authorize_xometry_beta_worker_dispatch(v_permit.work_queue_task_id,
              v_permit.vendor_quote_result_id,v_lane.scope_snapshot,'ovd1179-fixture',v_claimed));
        end if;
      end loop;
    end if;
    if v_grant is not null and v_response ->> 'accepted' = 'true' then
      update private.xometry_beta_quantity_grants set revoked=true,revoked_at=now(),
        revoke_reason='Synthetic revoke after consume',revoked_by_actor='ovd1179 fixture',revision=revision+1
      where id=v_grant;
      for v_permit in select * from private.xometry_beta_dispatch_permits
        where quote_request_id=(v_response->>'quoteRequestId')::uuid
      loop
        select * into strict v_lane from public.quote_request_lanes where id=v_permit.quote_request_lane_id;
        -- Restore admission solely for the independent grant-revocation observation.
        if v_permit.provider<>'xometry' then
          update private.quote_provider_admission_policies set admission_state='approved',generic_dispatch_enabled=true,
            policy_revision='ovd1179-fixture-reenabled.v1',change_reason='policy_reinstated' where provider=v_permit.provider;
        end if;
        v_decisions := v_decisions || jsonb_build_object(v_permit.provider::text || '_revoked_quantity',
          public.api_authorize_xometry_beta_worker_dispatch(v_permit.work_queue_task_id,
            v_permit.vendor_quote_result_id,v_lane.scope_snapshot,'ovd1179-fixture',v_claimed));
      end loop;
    end if;
    if p_settlement is not null and v_response ->> 'accepted' = 'true' then
      update public.vendor_quote_results set status='failed' where id=(select vendor_quote_result_id
        from private.xometry_beta_dispatch_permits where quote_request_id=(v_response->>'quoteRequestId')::uuid and provider='xometry');
      v_waiting := private.finalize_free_quote_job((v_response->>'quoteRequestId')::uuid);
      if p_settlement='extra_offer' then
        select * into strict v_permit from private.xometry_beta_dispatch_permits
        where quote_request_id=(v_response->>'quoteRequestId')::uuid and provider='rmfg';
        v_offers := jsonb_set(jsonb_set(free_meter_fixture.offers(v_permit.quote_request_id),
          '{0,vendor_quote_result_id}',to_jsonb(v_permit.vendor_quote_result_id)), '{0,supplier}', '"RMFG"'::jsonb);
        perform public.reconcile_vendor_quote_offers(v_permit.vendor_quote_result_id,
          free_meter_fixture.result_payload(),v_offers);
      elsif p_settlement='orphan' then
        update public.work_queue set status=case when payload->>'vendor'='rmfg' then 'failed'::public.queue_task_status else 'completed'::public.queue_task_status end,
          locked_at=null,locked_by=null where quote_run_id=(v_response->>'quoteRunId')::uuid;
        v_reconciliation := public.api_reconcile_terminal_free_quote_tasks(null,1);
      else
        update public.vendor_quote_results set status='failed' where quote_run_id=(v_response->>'quoteRunId')::uuid and vendor='rmfg';
      end if;
      v_settlement := private.finalize_free_quote_job((v_response->>'quoteRequestId')::uuid);
      v_repeat_settlement := private.finalize_free_quote_job((v_response->>'quoteRequestId')::uuid);
    end if;
    v_observed := jsonb_build_object('reconciliation',v_reconciliation,'waiting',v_waiting,'settlement',v_settlement,'repeatSettlement',v_repeat_settlement,
      'receiptState',(select state from private.quote_access_admissions where quote_request_id=(v_response->>'quoteRequestId')::uuid),
      'qualifyingResult',(select result.vendor from private.quote_access_admissions admission
        join public.vendor_quote_offers offer on offer.id=admission.qualifying_offer_id
        join public.vendor_quote_results result on result.id=offer.vendor_quote_result_id
        where admission.quote_request_id=(v_response->>'quoteRequestId')::uuid),'scope',v_scope,'response',v_response,'denial',v_denial,'decisions',v_decisions,
      'replay',v_replay, 'permitCount',(select count(*) from private.xometry_beta_dispatch_permits),
      'taskCount',(select count(*) from public.work_queue where task_type='run_vendor_quote' and job_id=v_job),
      'providers',(select jsonb_agg(provider order by provider) from private.xometry_beta_dispatch_permits),
      'parentBindings',(select bool_and(parent.id is not null and parent.provider='xometry'
        and parent.quote_request_id=child.quote_request_id and parent.approval_reference=child.approval_reference
        and parent.confirmed_vendors=child.confirmed_vendors)
        from private.xometry_beta_dispatch_permits child left join private.xometry_beta_dispatch_permits parent
        on parent.id=child.parent_permit_id where child.provider<>'xometry'),
      'accessReservations',(select count(*) from private.quote_access_admissions where quote_request_id=(v_response->>'quoteRequestId')::uuid),
      'quantityGrantConsumed',(select consumed_permit_id is not null from private.xometry_beta_quantity_grants where id=v_grant));
    raise exception using errcode='P1179',message='rollback fixture scenario',detail=v_observed::text;
  exception when sqlstate 'P1179' then
    get stacked diagnostics v_detail = pg_exception_detail;
  end;
  return v_detail::jsonb;
end;
$$;

create table ovd1179_fixture.observations(name text primary key, observed jsonb);
insert into ovd1179_fixture.observations values
 ('xometry',ovd1179_fixture.scenario(array['xometry']::public.vendor_name[],p_legacy=>true)),
 ('all_disabled',ovd1179_fixture.scenario(array['xometry','sendcutsend','oshcut','rmfg']::public.vendor_name[])),
 ('all_admitted',ovd1179_fixture.scenario(array['xometry','sendcutsend','oshcut','rmfg']::public.vendor_name[],array['sendcutsend','oshcut','rmfg']::public.vendor_name[])),
 ('fictiv',ovd1179_fixture.scenario(array['xometry','fictiv']::public.vendor_name[])),
 ('no_xometry',ovd1179_fixture.scenario(array['sendcutsend']::public.vendor_name[])),
 ('killed',ovd1179_fixture.scenario(array['xometry','sendcutsend','oshcut','rmfg']::public.vendor_name[],array['sendcutsend','oshcut','rmfg']::public.vendor_name[],array['oshcut']::public.vendor_name[])),
 ('inapplicable',ovd1179_fixture.scenario(array['xometry','sendcutsend']::public.vendor_name[],array['sendcutsend']::public.vendor_name[],p_applicable=>array['xometry']::public.vendor_name[])),
 ('settle_failed',ovd1179_fixture.scenario(array['xometry','rmfg']::public.vendor_name[],array['rmfg']::public.vendor_name[],p_settlement=>'failed')),
 ('settle_offer',ovd1179_fixture.scenario(array['xometry','rmfg']::public.vendor_name[],array['rmfg']::public.vendor_name[],p_settlement=>'extra_offer')),
 ('settle_orphan',ovd1179_fixture.scenario(array['xometry','rmfg']::public.vendor_name[],array['rmfg']::public.vendor_name[],p_settlement=>'orphan')),
 ('stale_set',ovd1179_fixture.scenario(array['xometry','rmfg']::public.vendor_name[],p_change_set=>true)),
 ('quantity',ovd1179_fixture.scenario(array['xometry','rmfg']::public.vendor_name[],array['rmfg']::public.vendor_name[],p_quantity=>3)),
 ('legacy_multi',ovd1179_fixture.scenario(array['xometry','sendcutsend']::public.vendor_name[],p_legacy=>true));

select is(observed #>> '{response,accepted}','true','Xometry-only legacy request is accepted') from ovd1179_fixture.observations where name='xometry';
select is(observed #>> '{decisions,xometry,authorized}','true','Xometry-only worker decision stays authorized') from ovd1179_fixture.observations where name='xometry';
select is(observed #>> '{permitCount}','1','Xometry-only mints one permit') from ovd1179_fixture.observations where name='xometry';
select is(observed #>> '{scope,effectiveVendors}','["xometry", "sendcutsend", "oshcut", "rmfg"]','scope reports the effective beta set') from ovd1179_fixture.observations where name='all_admitted';
select is(observed #>> '{response,accepted}','true','disabled extra admissions do not deny Xometry') from ovd1179_fixture.observations where name='all_disabled';
select is(observed ->> 'permitCount','1','disabled extra vendors get no permits or tasks') from ovd1179_fixture.observations where name='all_disabled';
select is(observed #>> '{response,skippedVendors,0,reasonCode}','dispatch_provider_admission_disabled','disabled extra has a finite reason') from ovd1179_fixture.observations where name='all_disabled';
select is(observed->>'denial','xometry_beta_exact_provider_set_required','Xometry + Fictiv is refused') from ovd1179_fixture.observations where name='fictiv';
select is(observed->>'denial','xometry_beta_exact_provider_set_required','SendCutSend without Xometry is refused') from ovd1179_fixture.observations where name='no_xometry';
select is(observed->>'permitCount','4','four admitted applicable vendors mint four beta permits') from ovd1179_fixture.observations where name='all_admitted';
select is(observed->>'parentBindings','true','extra permits share the root consent and request') from ovd1179_fixture.observations where name='all_admitted';
select is(observed #>> '{replay,created}','false','confirmation replay never mints another permit') from ovd1179_fixture.observations where name='all_admitted';
select is(observed->>'accessReservations','1','all lanes share one beta access reservation') from ovd1179_fixture.observations where name='all_admitted';
select is(observed #>> array['decisions',vendor,'authorized'],'true',vendor || ' gets an authorized beta decision')
from ovd1179_fixture.observations cross join unnest(array['xometry','sendcutsend','oshcut','rmfg']) vendor where name='all_admitted';
select is(observed #>> array['decisions',vendor || '_killed','reasonCode'],'provider_kill_switch_engaged',vendor || ' stale permit stops on kill switch')
from ovd1179_fixture.observations cross join unnest(array['sendcutsend','oshcut','rmfg']) vendor where name='all_admitted';
select is(observed #>> array['decisions',vendor || '_disabled','reasonCode'],'dispatch_provider_admission_disabled',vendor || ' stale permit stops after admission disabled')
from ovd1179_fixture.observations cross join unnest(array['sendcutsend','oshcut','rmfg']) vendor where name='all_admitted';
select is(observed #>> array['decisions',vendor || '_wrong_claim','reasonCode'],'dispatch_task_not_running',vendor || ' wrong worker cannot claim permit')
from ovd1179_fixture.observations cross join unnest(array['sendcutsend','oshcut','rmfg']) vendor where name='all_admitted';
select is(observed->>'permitCount','3','killed OSH Cut alone is excluded at mint') from ovd1179_fixture.observations where name='killed';
select is(observed #>> '{decisions,xometry,authorized}','true','OSH Cut kill switch leaves Xometry enabled') from ovd1179_fixture.observations where name='killed';
select is(observed #>> '{response,skippedVendors,0,reasonCode}','provider_kill_switch_engaged','killed vendor reports finite skip reason') from ovd1179_fixture.observations where name='killed';
select is(observed->>'permitCount','1','inapplicable sheet vendor gets no permit') from ovd1179_fixture.observations where name='inapplicable';
select is(observed #>> '{response,skippedVendors,0,reasonCode}','dispatch_provider_not_applicable','inapplicable vendor reports finite skip reason') from ovd1179_fixture.observations where name='inapplicable';
select is(observed #>> '{decisions,rmfg,authorized}','true','extra quantity permit uses the root quantity grant') from ovd1179_fixture.observations where name='quantity';
select is(observed #>> '{decisions,rmfg_revoked_quantity,reasonCode}','dispatch_quantity_not_admitted','extra permit loses the revoked parent quantity grant') from ovd1179_fixture.observations where name='quantity';
select is(observed #>> '{decisions,xometry_revoked_quantity,reasonCode}','dispatch_quantity_not_admitted','root permit loses the same revoked grant') from ovd1179_fixture.observations where name='quantity';
select is(observed->>'denial','xometry_beta_scope_changed','vendor set changed after preview cannot enqueue') from ovd1179_fixture.observations where name='stale_set';
select is(observed->>'taskCount','0','stale vendor-set denial creates no tasks') from ovd1179_fixture.observations where name='stale_set';
select is(observed->>'taskCount','1','disabled extras create no tasks') from ovd1179_fixture.observations where name='all_disabled';
select is(observed->>'taskCount','4','one task is bound to each admitted beta permit') from ovd1179_fixture.observations where name='all_admitted';
select is(observed->>'quantityGrantConsumed','true','one root permit consumes the quantity grant') from ovd1179_fixture.observations where name='quantity';
select is(observed->>'denial','xometry_beta_scope_changed','old client cannot consent silently to a wider vendor set') from ovd1179_fixture.observations where name='legacy_multi';
select is(observed #>> '{waiting,state}','reserved','root failure waits for the remaining extra lane: ' || name) from ovd1179_fixture.observations where name like 'settle_%';
select is(observed->>'receiptState','released','all failed lanes release the one reservation') from ovd1179_fixture.observations where name='settle_failed';
select is(observed->>'receiptState','consumed','usable extra quote consumes the one reservation') from ovd1179_fixture.observations where name='settle_offer';
select is(observed->>'qualifyingResult','rmfg','the extra lane supplies the qualifying offer') from ovd1179_fixture.observations where name='settle_offer';
select is(observed->>'receiptState','released','reconciliation closes an orphaned child task and releases capacity') from ovd1179_fixture.observations where name='settle_orphan';
select is(observed #>> '{reconciliation,scanned}','1','reconciliation limit counts the receipt, including its whole bundle') from ovd1179_fixture.observations where name='settle_orphan';
select is(observed #>> '{reconciliation,reconciled}','1','a one-receipt page reconciles the child without losing it at the cursor') from ovd1179_fixture.observations where name='settle_orphan';
select is(observed #>> '{repeatSettlement,changed}','false','bundle settlement is idempotent: ' || name) from ovd1179_fixture.observations where name like 'settle_%';
select ok(not has_function_privilege('authenticated','private.request_beta_vendor_dispatch(uuid,text,text,text,uuid,boolean,boolean,boolean,public.vendor_name[])','execute'),'common core stays owner-only');
select ok(not has_function_privilege('authenticated','public.api_authorize_xometry_beta_worker_dispatch(uuid,uuid,jsonb,text,timestamptz)','execute'),'worker preflight stays service-only');
select ok(not has_table_privilege('service_role','private.xometry_beta_dispatch_permits','insert'),'service role cannot mint permits directly');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid='private.xometry_beta_dispatch_permits'::regclass),'permit evidence retains forced RLS');

-- Unknown body: rollback guard refuses before restoring any function.
savepoint ovd1179_unknown_body;
create or replace function private.resolve_xometry_beta_dispatch_scope_with_access(
  p_job_id uuid,p_declared_model_units text,p_existing_permit_id uuid
) returns jsonb language plpgsql security definer set search_path=pg_catalog
as $$ begin return '{}'::jsonb; end; $$;
\set LAST_ERROR_SQLSTATE none
\set ON_ERROR_ROLLBACK off
\set VERBOSITY terse
\set ON_ERROR_STOP off
\ir fixtures/ovd1179_rollback.inc
\set ON_ERROR_STOP on
rollback to savepoint ovd1179_unknown_body;
release savepoint ovd1179_unknown_body;
select is(:'LAST_ERROR_SQLSTATE','25P02','reverse guard aborts the whole rollback on an unexpected body');

-- Guarded rollback restores the reviewed OVD-1163 resolver byte for byte.
savepoint ovd1179_rollback;
\ir fixtures/ovd1179_rollback.inc
select md5(prosrc) as restored_md5 from pg_proc where oid='private.resolve_xometry_beta_dispatch_scope_with_access(uuid,text,uuid)'::regprocedure \gset
rollback to savepoint ovd1179_rollback;
release savepoint ovd1179_rollback;
select is(:'restored_md5','4fd2484f5bfe9b524f5916b7e99ec88e','rollback restores the OVD-1163 resolver exactly');
select * from finish();
rollback;
