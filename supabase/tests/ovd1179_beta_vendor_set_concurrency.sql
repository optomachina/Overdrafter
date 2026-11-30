-- Local synthetic fixtures only. Commit setup for independent dblink sessions;
-- requests run under savepoints and are rolled back. Never run against hosted DBs.
create extension if not exists dblink with schema extensions;
select no_plan();
do $$ begin
  if exists (select 1 from public.organizations where id='00000000-0000-4000-8000-000000008812')
    or exists (select 1 from auth.users where id='00000000-0000-4000-8000-000000008811')
    or exists (select 1 from private.free_quote_policies where revision='synthetic-meter-only') then
    raise exception 'OVD-1179 concurrency fixture ownership collision';
  end if;
end; $$;
create temporary table ovd1179_control_before as select * from private.commercial_rollout_controls;
begin;
\set meter_fixture_limit 20
\ir fixtures/free_quote_meter_setup.inc
select free_meter_fixture.set_identity((select user_id from free_meter_fixture.context));
insert into public.projects(id,organization_id,owner_user_id,name)
select '00000000-0000-4000-8000-000000011799',organization_id,user_id,'OVD-1179 concurrency' from free_meter_fixture.context;
insert into public.project_memberships(project_id,user_id,role)
select '00000000-0000-4000-8000-000000011799',user_id,'owner' from free_meter_fixture.context;
update public.jobs set project_id='00000000-0000-4000-8000-000000011799'
where id=(select job_id from free_meter_fixture.context);
insert into public.org_vendor_configs(organization_id,vendor,enabled_for_client_quote_requests)
select organization_id,'rmfg',true from free_meter_fixture.context;
update public.approved_part_requirements set applicable_vendors=array['xometry','rmfg']::public.vendor_name[]
where part_id=(select part_id from free_meter_fixture.context);
create table free_meter_fixture.ovd1179_preview as
select public.api_get_xometry_beta_dispatch_scope(job_id,'inch') as scope from free_meter_fixture.context;
commit;

select extensions.dblink_connect('ovd1179_writer',coalesce(nullif(current_setting('ovd.test_conninfo',true),''),
  'host=host.docker.internal port=54322 dbname=postgres user=postgres password=postgres')); -- ephemeral local fallback
select extensions.dblink_exec('ovd1179_writer', $$set statement_timeout='15s'$$);
create temporary table ovd1179_remote(pid integer);
insert into ovd1179_remote select pid from extensions.dblink('ovd1179_writer','select pg_backend_pid()') as r(pid integer);

create function pg_temp.ovd1179_attempt(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'succeeded';
exception when lock_not_available then return sqlstate;
  when others then return sqlerrm;
end; $$;
create function pg_temp.ovd1179_confirm() returns jsonb language plpgsql as $$
declare v_scope jsonb := (select scope from free_meter_fixture.ovd1179_preview);
begin
  return public.api_request_xometry_beta_dispatch(
    (select job_id from free_meter_fixture.context),'inch',v_scope->>'scopeFingerprint',
    v_scope->>'policyRevision',gen_random_uuid(),true,true,true,array['xometry','rmfg']::public.vendor_name[]);
end; $$;
create function pg_temp.ovd1179_waiting() returns boolean language plpgsql as $$
begin
  for attempt in 1..250 loop
    perform pg_stat_clear_snapshot();
    if exists(select 1 from pg_locks waiting
      where waiting.pid=(select pid from ovd1179_remote)
        and waiting.locktype='advisory' and not waiting.granted
        and pg_backend_pid()=any(pg_blocking_pids(waiting.pid))) then return true; end if;
    perform pg_sleep(0.02);
  end loop;
  return false;
end; $$;

-- Writer-first: each real mutation holds the common lock. Confirmation must wait
-- and then re-resolve the set after the disabling transaction commits. Project
-- and job rows are initially absent; their INSERTs must be covered too.
begin;
select free_meter_fixture.set_identity((select user_id from free_meter_fixture.context));
set local lock_timeout='100ms';
create function pg_temp.ovd1179_writer_first() returns setof text language plpgsql as $$
declare v_sql text; v_reset text; v_kind text;
begin
  for v_kind,v_sql,v_reset in select * from (values
    ('org',
      $q$update public.org_vendor_configs set enabled_for_client_quote_requests=false
        where organization_id='00000000-0000-4000-8000-000000008812' and vendor='rmfg'$q$,
      $q$update public.org_vendor_configs set enabled_for_client_quote_requests=true
        where organization_id='00000000-0000-4000-8000-000000008812' and vendor='rmfg'$q$),
    ('project',
      $q$select public.api_set_project_vendor_preferences('00000000-0000-4000-8000-000000011799','{}',array['rmfg']::public.vendor_name[])$q$,
      $q$select public.api_set_project_vendor_preferences('00000000-0000-4000-8000-000000011799','{}','{}')$q$),
    ('job',
      $q$select public.api_set_job_vendor_preferences('00000000-0000-4000-8000-000000008813','{}',array['rmfg']::public.vendor_name[])$q$,
      $q$select public.api_set_job_vendor_preferences('00000000-0000-4000-8000-000000008813','{}','{}')$q$)
  ) t(kind,mutation,reset) loop
    perform extensions.dblink_exec('ovd1179_writer','begin');
    perform extensions.dblink_exec('ovd1179_writer',$q$do $remote$ begin
      perform free_meter_fixture.set_identity('00000000-0000-4000-8000-000000008811'); end; $remote$$q$);
    -- dblink_exec requires a non-row-returning statement, including for RPCs.
    perform extensions.dblink_exec('ovd1179_writer',format('do $remote$ begin execute %L; end; $remote$',v_sql));
    return next is(pg_temp.ovd1179_attempt('select pg_temp.ovd1179_confirm()'),'55P03',v_kind||' disabling writer blocks confirmation');
    perform extensions.dblink_exec('ovd1179_writer','commit');
    return next is(pg_temp.ovd1179_attempt('select pg_temp.ovd1179_confirm()'),'xometry_beta_scope_changed',v_kind||' committed disablement rejects stale consent');
    return next is((select count(*)::integer from private.xometry_beta_dispatch_permits
      where organization_id='00000000-0000-4000-8000-000000008812'),0,v_kind||' race mints no permits');
    perform extensions.dblink_exec('ovd1179_writer',format('do $remote$ begin
      perform free_meter_fixture.set_identity(''00000000-0000-4000-8000-000000008811''); execute %L; end; $remote$',v_reset));
  end loop;
end; $$;
select * from pg_temp.ovd1179_writer_first();
rollback;

-- No-op clears of absent preference rows still take the lock (row locks and
-- row triggers alone cannot protect this case).
select extensions.dblink_exec('ovd1179_writer',$q$begin; do $remote$ begin
  perform pg_advisory_xact_lock(hashtextextended('quote-vendor-preferences:00000000-0000-4000-8000-000000008812',0));
end; $remote$$q$);
begin;
select free_meter_fixture.set_identity((select user_id from free_meter_fixture.context));
set local lock_timeout='100ms';
select is((select count(*) from public.project_vendor_preferences where project_id='00000000-0000-4000-8000-000000011799'),0::bigint,'project preference starts absent');
select is((select count(*) from public.job_vendor_preferences where job_id='00000000-0000-4000-8000-000000008813'),0::bigint,'job preference starts absent');
select is(pg_temp.ovd1179_attempt($q$select public.api_set_project_vendor_preferences('00000000-0000-4000-8000-000000011799','{}','{}')$q$),'55P03','absent project clear serializes');
select is(pg_temp.ovd1179_attempt($q$select public.api_set_job_vendor_preferences('00000000-0000-4000-8000-000000008813','{}','{}')$q$),'55P03','absent job clear serializes');
rollback;
select extensions.dblink_exec('ovd1179_writer','rollback');

-- Confirmation-first: a successful uncommitted request holds both locks. An
-- actual preference RPC waits on its org lock until that request rolls back.
begin;
select free_meter_fixture.set_identity((select user_id from free_meter_fixture.context));
savepoint pending_confirmation;
select is(pg_temp.ovd1179_confirm()->>'accepted','true','valid set confirms while extras remain default-off');
select extensions.dblink_send_query('ovd1179_writer',$q$with identity as materialized (
  select free_meter_fixture.set_identity('00000000-0000-4000-8000-000000008811'))
select public.api_set_job_vendor_preferences(
  '00000000-0000-4000-8000-000000008813','{}',array['rmfg']::public.vendor_name[])
  from identity$q$);
select ok(pg_temp.ovd1179_waiting(),'preference RPC waits for the uncommitted confirmation');
rollback to savepoint pending_confirmation;
select * from extensions.dblink_get_result('ovd1179_writer') as r(result jsonb);
select * from extensions.dblink_get_result('ovd1179_writer') as r(result jsonb);
rollback;
select extensions.dblink_exec('ovd1179_writer',$q$do $remote$ begin
  perform free_meter_fixture.set_identity('00000000-0000-4000-8000-000000008811');
  perform public.api_set_job_vendor_preferences('00000000-0000-4000-8000-000000008813','{}','{}'); end; $remote$$q$);

-- Enable RMFG only inside this rolled-back local fixture, so the request below
-- really has a child permit and a reservation invisible to the rollback session.
begin;
select free_meter_fixture.set_identity((select user_id from free_meter_fixture.context));
savepoint uncommitted_bundle;
update private.quote_provider_admission_policies set admission_state='approved',generic_dispatch_enabled=true,
  policy_revision='ovd1179-fixture.v1',evidence_reference='OVD-1179',permission_basis='written_provider_authorization',
  supported_processes=array['laser_cutting']::public.process_types[],accepted_file_extensions=array['step','stp','pdf'],
  session_owner='overdrafter_managed',reviewed_by=(select user_id from free_meter_fixture.context),reviewed_at=now(),
  expires_at=null,change_reason='approval_recorded' where provider='rmfg';
insert into private.provider_dispatch_envelope_reviews(provider,envelope_id,envelope_version,evidence_reference,permit_ttl_seconds)
values('rmfg','rmfg-quote-envelope',1,'OVD-1179',300);
select is(pg_temp.ovd1179_confirm()->>'accepted','true','bundle request succeeds before commit');
select is((select count(*) from private.xometry_beta_dispatch_permits where parent_permit_id is not null
  and organization_id='00000000-0000-4000-8000-000000008812'),1::bigint,'uncommitted bundle has a child permit');
select is((select count(*) from private.quote_access_admissions where state='reserved'
  and organization_id='00000000-0000-4000-8000-000000008812'),1::bigint,'uncommitted bundle has a reservation');
select extensions.dblink_send_query('ovd1179_writer',$q$select pg_advisory_xact_lock(
  hashtextextended('beta-vendor-dispatch-lifecycle',0))$q$);
select ok(pg_temp.ovd1179_waiting(),'rollback exclusive lock cannot pass the invisible reservation');
rollback to savepoint uncommitted_bundle;
select * from extensions.dblink_get_result('ovd1179_writer') as r(result text);
select * from extensions.dblink_get_result('ovd1179_writer') as r(result text);
rollback;

-- Exercise the actual rollback artifact with a concurrent shared lock. A lock
-- timeout must occur before the quiescence query and any body restoration.
select extensions.dblink_exec('ovd1179_writer',$q$begin; do $remote$ begin
  perform pg_advisory_xact_lock_shared(hashtextextended('beta-vendor-dispatch-lifecycle',0)); end; $remote$$q$);
begin;
savepoint rollback_wait;
-- Artifact sets 5s lock_timeout; the independent holder stays live throughout.
\set LAST_ERROR_SQLSTATE none
\set ON_ERROR_ROLLBACK off
\set VERBOSITY terse
\set ON_ERROR_STOP off
\ir fixtures/ovd1179_rollback.inc
\set ON_ERROR_STOP on
rollback to savepoint rollback_wait;
release savepoint rollback_wait;
select is(:'LAST_ERROR_SQLSTATE','25P02','rollback artifact aborts instead of restoring through an in-flight request');
rollback;
select extensions.dblink_exec('ovd1179_writer','rollback');
select extensions.dblink_disconnect('ovd1179_writer');

-- Only committed setup rows remain. All request/permit/admission writes above
-- were rolled back; restore the precise rollout snapshot and owned fixture rows.
begin;
alter table private.founding_beta_enrollment_events disable trigger founding_beta_enrollment_events_append_only;
delete from private.founding_beta_enrollment_events where organization_id='00000000-0000-4000-8000-000000008812';
alter table private.founding_beta_enrollment_events enable trigger founding_beta_enrollment_events_append_only;
alter table private.founding_beta_notice_acceptances disable trigger founding_beta_notice_acceptances_append_only;
delete from private.founding_beta_notice_acceptances where organization_id='00000000-0000-4000-8000-000000008812';
alter table private.founding_beta_notice_acceptances enable trigger founding_beta_notice_acceptances_append_only;
delete from public.organizations where id='00000000-0000-4000-8000-000000008812';
delete from auth.users where id='00000000-0000-4000-8000-000000008811';
alter table private.free_quote_policies disable trigger free_quote_policy_immutable;
delete from private.free_quote_policies where revision='synthetic-meter-only';
alter table private.free_quote_policies enable trigger free_quote_policy_immutable;
alter table private.commercial_rollout_controls disable trigger user;
update private.commercial_rollout_controls c set
  (enabled,revision,change_reason,updated_by_user_id,updated_by_actor,updated_at)=
  (b.enabled,b.revision,b.change_reason,b.updated_by_user_id,b.updated_by_actor,b.updated_at)
from ovd1179_control_before b where c.capability=b.capability;
alter table private.commercial_rollout_controls enable trigger user;
drop schema free_meter_fixture cascade;
commit;
select ok(not exists(select 1 from public.organizations where id='00000000-0000-4000-8000-000000008812'),'owned fixture removed');
select ok(not exists(select 1 from private.commercial_rollout_controls c join ovd1179_control_before b using(capability)
  where to_jsonb(c) is distinct from to_jsonb(b)),'exact rollout snapshot restored');
select * from finish();
