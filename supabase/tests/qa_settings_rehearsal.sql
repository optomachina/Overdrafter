-- Test-only comparison. One disposable transaction, no provider traffic or worker.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(39);
create temp view qa_829_functions as
 select p.oid::regprocedure::text as signature, pg_get_functiondef(p.oid) as ddl, p.proowner,
 array(select acl::text from unnest(p.proacl) acl order by acl::text) as roles
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where (n.nspname='public' and p.proname in
 ('api_admin_list_provider_kill_switches','api_admin_set_provider_kill_switch','api_worker_reserve_provider_dispatch',
 'api_worker_provider_settings_state','api_admin_set_provider_settings','api_service_set_provider_daily_quote_cap'))
 or (n.nspname='private' and p.proname='write_provider_settings');
create temp table qa_829_current as table qa_829_functions;
create function pg_temp.qa_829_digest() returns text language sql stable set search_path=pg_catalog as $$
 select encode(sha256(convert_to(prosrc,'UTF8')),'hex') from pg_proc
 where oid=to_regprocedure('public.api_admin_list_provider_kill_switches()')
$$;
select ok(coalesce(((select count(*)=7 from qa_829_current)),false),'control has seven current functions');
select ok(coalesce(((select count(*)=6 from private.provider_kill_switches where provider in ('rmfg','oshcut','sendcutsend','xometry','quickparts','fictiv'))),false),'all six supplier rows exist');
select ok(coalesce((not exists(select 1 from private.provider_kill_switches where daily_quote_cap is not null) and not exists(select 1 from private.provider_daily_quote_usage) and not exists(select 1 from private.provider_kill_switch_audit where previous_daily_quote_cap is not null or daily_quote_cap is not null)),false),'Fresh control has no cap, usage or cap audit values');
\ir fixtures/ovd829_rollback.inc
select ok(coalesce((pg_temp.qa_829_digest()='7d47562c683b3c167617c18b448148217d64a3b056657dce671f760dd898d5ef'),false),'canonical reversal matches the checked-in prior definition');
do $exact$ begin if pg_temp.qa_829_digest() is distinct from '7d47562c683b3c167617c18b448148217d64a3b056657dce671f760dd898d5ef' then raise exception 'unexpected fixture state' using errcode='55000'; end if; end $exact$;
create or replace function public.api_admin_list_provider_kill_switches()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not coalesce(public.is_platform_admin(), false) then
    raise exception 'platform_admin_required' using errcode = '42501';
  end if;
  return pg_catalog.jsonb_build_object(
    'schema', 'provider-kill-switch-admin.v1',
    'global', (
      select pg_catalog.jsonb_build_object(
        'engaged', g.engaged, 'reason', g.reason,
        'changedBy', g.engaged_by, 'changedAt', g.engaged_at, 'version', g.version)
      from private.provider_global_kill_switch g where g.singleton
    ),
    'providers', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'provider', s.provider, 'engaged', s.engaged, 'reason', s.reason,
        'changedBy', s.engaged_by, 'changedAt', s.engaged_at, 'version', s.version) order by s.provider::text)
      from private.provider_kill_switches s
    ), '[]'::jsonb)
  );
end;
$$;
select ok(coalesce((pg_temp.qa_829_digest()='b64046dd36bc19a324da6909310730d5f5ef2a3c05ba871b293915e9e3e29b0a'),false),'the single blank line recreates the observed definition');
create temp table qa_829_prior as table qa_829_functions;
select ok(coalesce(((select count(*)=2 from qa_829_prior)),false),'two predecessor routines remain');
insert into private.provider_kill_switch_audit(actor,provider,engaged,reason,operator)
select 'cli:service_role',provider,engaged,'Synthetic pre-upgrade record','fixture' from private.provider_kill_switches where provider='rmfg';
create temp table qa_829_switches as select to_jsonb(k)-'daily_quote_cap' from private.provider_kill_switches k;
create temp table qa_829_global as select to_jsonb(g) from private.provider_global_kill_switch g;
create temp table qa_829_audit as select to_jsonb(a)-'daily_quote_cap'-'previous_daily_quote_cap' from private.provider_kill_switch_audit a;
select throws_ok($test$do $ovd829_guard$
declare
  v_md5 text;
  v_type text;
  v_check record;
begin
  if pg_catalog.to_regclass('private.provider_kill_switches') is null
    or pg_catalog.to_regclass('private.provider_kill_switch_audit') is null
    or pg_catalog.to_regclass('private.provider_global_kill_switch') is null then
    raise exception 'OVD-829 refused: the OVD-722 kill switch tables are missing'
      using errcode = '55000';
  end if;

  select pg_catalog.format_type(a.atttypid, a.atttypmod) into v_type
  from pg_catalog.pg_attribute a
  where a.attrelid = 'private.provider_kill_switch_audit'::regclass
    and a.attname = 'actor' and not a.attisdropped;
  if v_type is distinct from 'text' then
    raise exception 'OVD-829 refused: provider_kill_switch_audit.actor is %, expected text (OVD-771)', v_type
      using errcode = '55000';
  end if;

  select pg_catalog.format_type(a.atttypid, a.atttypmod) into v_type
  from pg_catalog.pg_attribute a
  where a.attrelid = 'private.provider_kill_switches'::regclass
    and a.attname = 'daily_quote_cap' and not a.attisdropped;
  if v_type is not null and v_type <> 'integer' then
    raise exception 'OVD-829 refused: provider_kill_switches.daily_quote_cap already exists as %', v_type
      using errcode = '55000';
  end if;

  for v_check in
    select * from (values
      ('public.api_admin_set_provider_kill_switch(public.vendor_name, boolean, text, bigint)',
        array['09f76c673f7e13f2e49fe6faed0c44d3', '3fb90f240be8141453f95d74abe7e6ed'], false),
      ('public.api_admin_list_provider_kill_switches()',
        array['568ff534f3ad60f4d4754b6e7f754a74', '47235811f7e1e294aa04724cfe572694'], false),
      ('public.api_worker_reserve_provider_dispatch(public.vendor_name)',
        array['9b0dc98bbe7d3cc3e1efd0a820c3f42f'], true),
      ('public.api_worker_provider_settings_state(public.vendor_name)',
        array['60f3757a9865774c036c3fb145ad5559'], true),
      ('private.write_provider_settings(uuid, public.vendor_name, boolean, boolean, integer, text, bigint)',
        array['82f4deaf313bd7210db541b1f945cf99'], true),
      ('public.api_admin_set_provider_settings(public.vendor_name, boolean, integer, text, bigint)',
        array['39cd3b51531de910bb488b2ca75c1859'], true),
      ('public.api_service_set_provider_daily_quote_cap(public.vendor_name, integer, text, text, bigint)',
        array['5ca9b2fd26b389c1c09afffc4901239d'], true)
    ) as t(signature, accepted, may_be_absent)
  loop
    v_md5 := null;
    select pg_catalog.md5(p.prosrc) into v_md5
    from pg_catalog.pg_proc p
    where p.oid = pg_catalog.to_regprocedure(v_check.signature);
    if v_md5 is null and v_check.may_be_absent then
      continue;
    end if;
    if v_md5 is null or not (v_md5 = any (v_check.accepted)) then
      raise exception 'OVD-829 refused: % has an unexpected body', v_check.signature
        using errcode = '55000';
    end if;
  end loop;
end;
$ovd829_guard$;$test$, '55000', 'OVD-829 refused: public.api_admin_list_provider_kill_switches() has an unexpected body','unaligned fixture refused by ovd829_guard');
select throws_ok($test$do $ovd829_rollback_guard$
declare
  v_md5 text;
  v_check record;
begin
  for v_check in
    select * from (values
      ('public.api_admin_set_provider_kill_switch(public.vendor_name, boolean, text, bigint)',
        array['3fb90f240be8141453f95d74abe7e6ed', '09f76c673f7e13f2e49fe6faed0c44d3']),
      ('public.api_admin_list_provider_kill_switches()',
        array['47235811f7e1e294aa04724cfe572694', '568ff534f3ad60f4d4754b6e7f754a74'])
    ) as t(signature, accepted)
  loop
    v_md5 := null;
    select pg_catalog.md5(p.prosrc) into v_md5
    from pg_catalog.pg_proc p
    where p.oid = pg_catalog.to_regprocedure(v_check.signature);
    if v_md5 is null or not (v_md5 = any (v_check.accepted)) then
      raise exception 'OVD-829 rollback refused: % has an unexpected body', v_check.signature
        using errcode = '55000';
    end if;
  end loop;
end;
$ovd829_rollback_guard$;$test$, '55000', 'OVD-829 rollback refused: public.api_admin_list_provider_kill_switches() has an unexpected body','unaligned fixture refused by ovd829_rollback_guard');
select ok(coalesce((pg_temp.qa_829_digest()='b64046dd36bc19a324da6909310730d5f5ef2a3c05ba871b293915e9e3e29b0a'),false),'both refusals preserve the original definition');
do $exact$ begin if pg_temp.qa_829_digest() is distinct from 'b64046dd36bc19a324da6909310730d5f5ef2a3c05ba871b293915e9e3e29b0a' then raise exception 'unexpected fixture state' using errcode='55000'; end if; end $exact$;
create or replace function public.api_admin_list_provider_kill_switches()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not coalesce(public.is_platform_admin(), false) then
    raise exception 'platform_admin_required' using errcode = '42501';
  end if;

  return pg_catalog.jsonb_build_object(
    'schema', 'provider-kill-switch-admin.v1',
    'global', (
      select pg_catalog.jsonb_build_object(
        'engaged', g.engaged, 'reason', g.reason,
        'changedBy', g.engaged_by, 'changedAt', g.engaged_at, 'version', g.version)
      from private.provider_global_kill_switch g where g.singleton
    ),
    'providers', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'provider', s.provider, 'engaged', s.engaged, 'reason', s.reason,
        'changedBy', s.engaged_by, 'changedAt', s.engaged_at, 'version', s.version) order by s.provider::text)
      from private.provider_kill_switches s
    ), '[]'::jsonb)
  );
end;
$$;
select ok(coalesce((pg_temp.qa_829_digest()='7d47562c683b3c167617c18b448148217d64a3b056657dce671f760dd898d5ef'),false),'First application changes only the verified blank line before apply');
\ir fixtures/ovd829_provider_daily_quote_cap.inc
select ok(coalesce((pg_temp.qa_829_digest()='3efdd47f83d4aaa1197f435551333d677b8b59ce71549f0ee624a018fb649afa'),false),'First application has the expected admin definition');
select ok(coalesce((not exists ((table qa_829_current except all table qa_829_functions) union all (table qa_829_functions except all table qa_829_current))),false),'First application has all seven definitions, owners and grants');
select ok(coalesce(((select relrowsecurity and relforcerowsecurity and
 not has_table_privilege('authenticated',oid,'SELECT') and not has_table_privilege('anon',oid,'SELECT')
 from pg_class where oid=to_regclass('private.provider_daily_quote_usage'))),false),'First application protects the usage table');
select ok(coalesce((not exists ((table qa_829_switches except all select to_jsonb(k)-'daily_quote_cap' from private.provider_kill_switches k) union all (select to_jsonb(k)-'daily_quote_cap' from private.provider_kill_switches k except all table qa_829_switches))),false),'First application retains switches rows');
select ok(coalesce((not exists ((table qa_829_global except all select to_jsonb(g) from private.provider_global_kill_switch g) union all (select to_jsonb(g) from private.provider_global_kill_switch g except all table qa_829_global))),false),'First application retains global rows');
select ok(coalesce((not exists ((table qa_829_audit except all select to_jsonb(a)-'daily_quote_cap'-'previous_daily_quote_cap' from private.provider_kill_switch_audit a) union all (select to_jsonb(a)-'daily_quote_cap'-'previous_daily_quote_cap' from private.provider_kill_switch_audit a except all table qa_829_audit))),false),'First application retains audit rows');
select ok(coalesce((not exists(select 1 from private.provider_kill_switches where daily_quote_cap is not null) and not exists(select 1 from private.provider_daily_quote_usage) and not exists(select 1 from private.provider_kill_switch_audit where previous_daily_quote_cap is not null or daily_quote_cap is not null)),false),'First application has no cap, usage or cap audit values');
\ir fixtures/ovd829_rollback.inc
do $exact$ begin if pg_temp.qa_829_digest() is distinct from '7d47562c683b3c167617c18b448148217d64a3b056657dce671f760dd898d5ef' then raise exception 'unexpected fixture state' using errcode='55000'; end if; end $exact$;
create or replace function public.api_admin_list_provider_kill_switches()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not coalesce(public.is_platform_admin(), false) then
    raise exception 'platform_admin_required' using errcode = '42501';
  end if;
  return pg_catalog.jsonb_build_object(
    'schema', 'provider-kill-switch-admin.v1',
    'global', (
      select pg_catalog.jsonb_build_object(
        'engaged', g.engaged, 'reason', g.reason,
        'changedBy', g.engaged_by, 'changedAt', g.engaged_at, 'version', g.version)
      from private.provider_global_kill_switch g where g.singleton
    ),
    'providers', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'provider', s.provider, 'engaged', s.engaged, 'reason', s.reason,
        'changedBy', s.engaged_by, 'changedAt', s.engaged_at, 'version', s.version) order by s.provider::text)
      from private.provider_kill_switches s
    ), '[]'::jsonb)
  );
end;
$$;
select ok(coalesce((pg_temp.qa_829_digest()='b64046dd36bc19a324da6909310730d5f5ef2a3c05ba871b293915e9e3e29b0a'),false),'reversal restores the exact prior definition');
select ok(coalesce((not exists ((table qa_829_prior except all table qa_829_functions) union all (table qa_829_functions except all table qa_829_prior))),false),'reversal restores both predecessor routines and grants');
select ok(coalesce((not exists ((table qa_829_switches except all select to_jsonb(k)-'daily_quote_cap' from private.provider_kill_switches k) union all (select to_jsonb(k)-'daily_quote_cap' from private.provider_kill_switches k except all table qa_829_switches))),false),'Reversal retains switches rows');
select ok(coalesce((not exists ((table qa_829_global except all select to_jsonb(g) from private.provider_global_kill_switch g) union all (select to_jsonb(g) from private.provider_global_kill_switch g except all table qa_829_global))),false),'Reversal retains global rows');
select ok(coalesce((not exists ((table qa_829_audit except all select to_jsonb(a)-'daily_quote_cap'-'previous_daily_quote_cap' from private.provider_kill_switch_audit a) union all (select to_jsonb(a)-'daily_quote_cap'-'previous_daily_quote_cap' from private.provider_kill_switch_audit a except all table qa_829_audit))),false),'Reversal retains audit rows');
do $exact$ begin if pg_temp.qa_829_digest() is distinct from 'b64046dd36bc19a324da6909310730d5f5ef2a3c05ba871b293915e9e3e29b0a' then raise exception 'unexpected fixture state' using errcode='55000'; end if; end $exact$;
create or replace function public.api_admin_list_provider_kill_switches()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not coalesce(public.is_platform_admin(), false) then
    raise exception 'platform_admin_required' using errcode = '42501';
  end if;

  return pg_catalog.jsonb_build_object(
    'schema', 'provider-kill-switch-admin.v1',
    'global', (
      select pg_catalog.jsonb_build_object(
        'engaged', g.engaged, 'reason', g.reason,
        'changedBy', g.engaged_by, 'changedAt', g.engaged_at, 'version', g.version)
      from private.provider_global_kill_switch g where g.singleton
    ),
    'providers', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'provider', s.provider, 'engaged', s.engaged, 'reason', s.reason,
        'changedBy', s.engaged_by, 'changedAt', s.engaged_at, 'version', s.version) order by s.provider::text)
      from private.provider_kill_switches s
    ), '[]'::jsonb)
  );
end;
$$;
select ok(coalesce((pg_temp.qa_829_digest()='7d47562c683b3c167617c18b448148217d64a3b056657dce671f760dd898d5ef'),false),'Replay changes only the verified blank line before apply');
\ir fixtures/ovd829_provider_daily_quote_cap.inc
select ok(coalesce((pg_temp.qa_829_digest()='3efdd47f83d4aaa1197f435551333d677b8b59ce71549f0ee624a018fb649afa'),false),'Replay has the expected admin definition');
select ok(coalesce((not exists ((table qa_829_current except all table qa_829_functions) union all (table qa_829_functions except all table qa_829_current))),false),'Replay has all seven definitions, owners and grants');
select ok(coalesce(((select relrowsecurity and relforcerowsecurity and
 not has_table_privilege('authenticated',oid,'SELECT') and not has_table_privilege('anon',oid,'SELECT')
 from pg_class where oid=to_regclass('private.provider_daily_quote_usage'))),false),'Replay protects the usage table');
select ok(coalesce((not exists ((table qa_829_switches except all select to_jsonb(k)-'daily_quote_cap' from private.provider_kill_switches k) union all (select to_jsonb(k)-'daily_quote_cap' from private.provider_kill_switches k except all table qa_829_switches))),false),'Replay retains switches rows');
select ok(coalesce((not exists ((table qa_829_global except all select to_jsonb(g) from private.provider_global_kill_switch g) union all (select to_jsonb(g) from private.provider_global_kill_switch g except all table qa_829_global))),false),'Replay retains global rows');
select ok(coalesce((not exists ((table qa_829_audit except all select to_jsonb(a)-'daily_quote_cap'-'previous_daily_quote_cap' from private.provider_kill_switch_audit a) union all (select to_jsonb(a)-'daily_quote_cap'-'previous_daily_quote_cap' from private.provider_kill_switch_audit a except all table qa_829_audit))),false),'Replay retains audit rows');
select ok(coalesce((not exists(select 1 from private.provider_kill_switches where daily_quote_cap is not null) and not exists(select 1 from private.provider_daily_quote_usage) and not exists(select 1 from private.provider_kill_switch_audit where previous_daily_quote_cap is not null or daily_quote_cap is not null)),false),'Replay has no cap, usage or cap audit values');
-- Separate adverse case in the disposable database. No switch is changed.
update private.provider_kill_switches set daily_quote_cap=7 where provider='rmfg';
insert into private.provider_daily_quote_usage(provider,usage_date,count) values ('rmfg',current_date,3);
insert into private.provider_kill_switch_audit(actor,provider,engaged,reason,operator,daily_quote_cap,previous_daily_quote_cap)
 select 'cli:service_role',provider,engaged,'Synthetic populated cap','fixture',7,5
 from private.provider_kill_switches where provider='rmfg';
select ok(coalesce(((select daily_quote_cap=7 from private.provider_kill_switches where provider='rmfg')
 and (select count=3 from private.provider_daily_quote_usage where provider='rmfg' and usage_date=current_date)
 and (select daily_quote_cap=7 and previous_daily_quote_cap=5 from private.provider_kill_switch_audit where reason='Synthetic populated cap')),false),'synthetic cap usage and audit fields are populated');
\ir fixtures/ovd829_provider_daily_quote_cap.inc
select ok(coalesce(((select daily_quote_cap=7 from private.provider_kill_switches where provider='rmfg')
 and (select count=3 from private.provider_daily_quote_usage where provider='rmfg' and usage_date=current_date)
 and (select daily_quote_cap=7 and previous_daily_quote_cap=5 from private.provider_kill_switch_audit where reason='Synthetic populated cap')),false),'same-version reapplication retains all populated fields');
savepoint before_loss;
\ir fixtures/ovd829_rollback.inc
\ir fixtures/ovd829_provider_daily_quote_cap.inc
select ok(coalesce((not exists(select 1 from private.provider_kill_switches where daily_quote_cap is not null) and not exists(select 1 from private.provider_daily_quote_usage) and not exists(select 1 from private.provider_kill_switch_audit where previous_daily_quote_cap is not null or daily_quote_cap is not null)),false),'Stock rollback followed by reapplication has no cap, usage or cap audit values');
select ok(coalesce(((select count(*)=1 from private.provider_kill_switch_audit where reason='Synthetic populated cap' and daily_quote_cap is null and previous_daily_quote_cap is null)),false),'audit event survives but cap evidence is lost');
select ok(coalesce((not exists ((table qa_829_switches except all select to_jsonb(k)-'daily_quote_cap' from private.provider_kill_switches k) union all (select to_jsonb(k)-'daily_quote_cap' from private.provider_kill_switches k except all table qa_829_switches))),false),'legacy supplier settings survive the lossy reversal');
rollback to savepoint before_loss;
select ok(coalesce(((select daily_quote_cap=7 from private.provider_kill_switches where provider='rmfg')
 and (select count=3 from private.provider_daily_quote_usage where provider='rmfg' and usage_date=current_date)
 and (select daily_quote_cap=7 and previous_daily_quote_cap=5 from private.provider_kill_switch_audit where reason='Synthetic populated cap')),false),'aborting before commit restores the populated cap, usage and audit fields');
select ok(coalesce((pg_temp.qa_829_digest()='3efdd47f83d4aaa1197f435551333d677b8b59ce71549f0ee624a018fb649afa'),false),'After savepoint restoration has the expected admin definition');
select ok(coalesce((not exists ((table qa_829_current except all table qa_829_functions) union all (table qa_829_functions except all table qa_829_current))),false),'After savepoint restoration has all seven definitions, owners and grants');
select ok(coalesce(((select relrowsecurity and relforcerowsecurity and
 not has_table_privilege('authenticated',oid,'SELECT') and not has_table_privilege('anon',oid,'SELECT')
 from pg_class where oid=to_regclass('private.provider_daily_quote_usage'))),false),'After savepoint restoration protects the usage table');
select * from finish();
rollback;
