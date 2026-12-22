-- Disposable Supabase test only. Worker and supplier access stay off.
-- The two commits exercise the empty control only. All synthetic values roll back.
-- Restore the observed old list function, then align only its verified newline
-- before replaying the stock migration. This experiment never enables dispatch.
\set ON_ERROR_STOP on
begin;
set local lock_timeout='5s';
set local search_path=public,extensions;
do $empty$ begin
 if (select count(*) from private.provider_kill_switches where provider in ('rmfg','oshcut','sendcutsend','xometry','quickparts','fictiv')) <> 6
 or exists(select 1 from private.provider_kill_switches where daily_quote_cap is not null)
 or exists(select 1 from private.provider_daily_quote_usage)
 or exists(select 1 from private.provider_kill_switch_audit where daily_quote_cap is not null or previous_daily_quote_cap is not null)
 then raise exception 'requires a fresh disposable control without cap history'; end if;
end $empty$;
create function pg_temp.cap_digest() returns text language sql stable set search_path=pg_catalog as $$
 select encode(sha256(convert_to(prosrc,'UTF8')),'hex') from pg_proc
 where oid=to_regprocedure('public.api_admin_list_provider_kill_switches()')
$$;
create temp view cap_functions as
 select p.oid::regprocedure::text as signature,pg_get_functiondef(p.oid) as ddl,p.proowner,
 array(select acl::text from unnest(p.proacl) acl order by acl::text) as grants
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where (n.nspname='public' and p.proname in
 ('api_admin_list_provider_kill_switches','api_admin_set_provider_kill_switch','api_worker_reserve_provider_dispatch',
 'api_worker_provider_settings_state','api_admin_set_provider_settings','api_service_set_provider_daily_quote_cap'))
 or (n.nspname='private' and p.proname='write_provider_settings');
create temp view cap_rows as
 select 'switch' as kind,to_jsonb(s) as data from private.provider_kill_switches s
 union all select 'global',to_jsonb(g) from private.provider_global_kill_switch g
 union all select 'usage',to_jsonb(u) from private.provider_daily_quote_usage u
 union all select 'audit',to_jsonb(a) from private.provider_kill_switch_audit a;
create temp view cap_access as
 select c.oid,c.relname,c.relowner,c.relrowsecurity,c.relforcerowsecurity,
 array(select acl::text from unnest(c.relacl) acl order by acl::text) as roles,
 array(select pg_get_triggerdef(t.oid) || ':' || t.tgenabled::text from pg_trigger t
       where t.tgrelid=c.oid and not t.tgisinternal order by t.tgname) as triggers,
 array(select pg_get_constraintdef(k.oid) from pg_constraint k where k.conrelid=c.oid order by k.conname) as constraints
 from pg_class c where c.relnamespace='private'::regnamespace and c.relname in
 ('provider_daily_quote_usage','provider_kill_switches','provider_global_kill_switch','provider_kill_switch_audit');
create temp table cap_control as table cap_functions;
create temp table cap_original as table cap_rows;
create temp table cap_grants as table cap_access;
create temp table cap_ids as select txid_current() as xid;
\ir fixtures/qa_cap_undo.inc
commit;

begin;
set local lock_timeout='5s';
set local search_path=public,extensions;
insert into cap_ids values(txid_current());
create temp table cap_older as table cap_functions;
create temp table cap_retained as table cap_rows;
create temp table cap_access_after as table cap_access;
create temp table cap_list as select pg_temp.cap_digest() as digest;
\ir fixtures/qa_cap_redo.inc
commit;

begin;
set local lock_timeout='5s';
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(30);
select ok(coalesce(((select count(distinct xid)=3 from (select xid from cap_ids union all select txid_current()) t)),false),'empty reversal, replay and observation are separate transactions');
select ok(coalesce(((select count(*)=7 from cap_control)),false),'seven current routines in control');
select ok(coalesce(((select count(*)=2 from cap_older)),false),'only two legacy routines remain after committed reversal');
select ok(coalesce(((select digest='b64046dd36bc19a324da6909310730d5f5ef2a3c05ba871b293915e9e3e29b0a' from cap_list)),false),'committed inverse reproduces the observed list definition');
select ok(coalesce((not exists ((table cap_original except all table cap_retained) union all (table cap_retained except all table cap_original))),false),'all existing rows survive the committed inverse');
select ok(coalesce((not exists ((table cap_grants except all table cap_access_after) union all (table cap_access_after except all table cap_grants))),false),'all table controls survive the committed inverse');
select ok(coalesce((not exists ((table cap_control except all table cap_functions) union all (table cap_functions except all table cap_control))),false),'committed replay restores seven functions, owners and grants');
select ok(coalesce((not exists ((table cap_original except all table cap_rows) union all (table cap_rows except all table cap_original))),false),'all original rows survive the committed replay');
select ok(coalesce((not exists ((table cap_grants except all table cap_access) union all (table cap_access except all table cap_grants))),false),'Committed replay keeps relation identity, ownership, grants, RLS, triggers and constraints');
select ok(coalesce(((select count(*)=4 and bool_and(relrowsecurity and relforcerowsecurity) from cap_access)
 and not exists(select 1 from cap_access c cross join (values ('anon'),('authenticated'),('service_role')) r(role_name)
 where has_table_privilege(r.role_name,c.oid,'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))),false),'Committed replay keeps all application roles out of the four private tables');
select ok(coalesce(((select count(*)=2 and bool_and(tgenabled='O') from pg_trigger where tgrelid='private.provider_kill_switch_audit'::regclass
 and tgname in ('provider_kill_switch_audit_no_update_delete','provider_kill_switch_audit_no_truncate'))),false),'Committed replay retains both immutable audit triggers');
-- Keep the append-only test event and all populated changes inside this transaction.
update private.provider_kill_switches set daily_quote_cap=7 where provider='rmfg';
update private.provider_kill_switches set daily_quote_cap=2 where provider='oshcut';
insert into private.provider_daily_quote_usage(provider,usage_date,count,updated_at) values
 ('rmfg',date '2026-01-01',3,'2026-01-01 22:00:00+00'),('rmfg',date '2026-01-02',7,'2026-01-02 22:00:00+00'),
 ('oshcut',date '2026-01-02',1,'2026-01-02 19:00:00+00');
insert into private.provider_kill_switch_audit(id,actor,provider,engaged,reason,operator,daily_quote_cap,previous_daily_quote_cap)
 overriding system value select -8294001,'cli:service_role',provider,engaged,'QA synthetic cap event','fixture',7,5
 from private.provider_kill_switches where provider='rmfg';
create temp table cap_populated as table cap_rows;
select ok(coalesce(((select daily_quote_cap=7 from private.provider_kill_switches where provider='rmfg')
 and (select daily_quote_cap=2 from private.provider_kill_switches where provider='oshcut')
 and (select count(*)=4 from private.provider_kill_switches where provider in ('rmfg','oshcut','sendcutsend','xometry','quickparts','fictiv') and daily_quote_cap is null)
 and not exists(select 1 from private.provider_kill_switches where provider not in ('rmfg','oshcut') and daily_quote_cap is not null)),false),'Synthetic control preserves two configured caps and all other defaults');
select ok(coalesce(((select count(*)=3 and sum(count)=11 from private.provider_daily_quote_usage)
 and (select count=7 from private.provider_daily_quote_usage where provider='rmfg' and usage_date=date '2026-01-02')),false),'Synthetic control preserves usage across two suppliers and two UTC dates');
select ok(coalesce(((select daily_quote_cap=7 and previous_daily_quote_cap=5 from private.provider_kill_switch_audit
 where id=-8294001 and provider='rmfg' and reason='QA synthetic cap event')),false),'Synthetic control preserves the original immutable audit values');
\ir fixtures/qa_cap_undo.inc
select ok(coalesce((not exists ((table cap_populated except all table cap_rows) union all (table cap_rows except all table cap_populated))),false),'loaded inverse keeps all rows including IDs, times and versions');
select ok(coalesce((not exists ((table cap_older except all table cap_functions) union all (table cap_functions except all table cap_older))),false),'loaded inverse matches both earlier committed routines and privileges');
select ok(coalesce((not exists ((table cap_grants except all table cap_access) union all (table cap_access except all table cap_grants))),false),'Loaded reversal keeps relation identity, ownership, grants, RLS, triggers and constraints');
select ok(coalesce(((select count(*)=4 and bool_and(relrowsecurity and relforcerowsecurity) from cap_access)
 and not exists(select 1 from cap_access c cross join (values ('anon'),('authenticated'),('service_role')) r(role_name)
 where has_table_privilege(r.role_name,c.oid,'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))),false),'Loaded reversal keeps all application roles out of the four private tables');
select ok(coalesce(((select count(*)=2 and bool_and(tgenabled='O') from pg_trigger where tgrelid='private.provider_kill_switch_audit'::regclass
 and tgname in ('provider_kill_switch_audit_no_update_delete','provider_kill_switch_audit_no_truncate'))),false),'Loaded reversal retains both immutable audit triggers');
select ok(coalesce(((select daily_quote_cap=7 from private.provider_kill_switches where provider='rmfg')
 and (select daily_quote_cap=2 from private.provider_kill_switches where provider='oshcut')
 and (select count(*)=4 from private.provider_kill_switches where provider in ('rmfg','oshcut','sendcutsend','xometry','quickparts','fictiv') and daily_quote_cap is null)
 and not exists(select 1 from private.provider_kill_switches where provider not in ('rmfg','oshcut') and daily_quote_cap is not null)),false),'Loaded reversal preserves two configured caps and all other defaults');
select ok(coalesce(((select count(*)=3 and sum(count)=11 from private.provider_daily_quote_usage)
 and (select count=7 from private.provider_daily_quote_usage where provider='rmfg' and usage_date=date '2026-01-02')),false),'Loaded reversal preserves usage across two suppliers and two UTC dates');
select ok(coalesce(((select daily_quote_cap=7 and previous_daily_quote_cap=5 from private.provider_kill_switch_audit
 where id=-8294001 and provider='rmfg' and reason='QA synthetic cap event')),false),'Loaded reversal preserves the original immutable audit values');
\ir fixtures/qa_cap_redo.inc
select ok(coalesce((not exists ((table cap_populated except all table cap_rows) union all (table cap_rows except all table cap_populated))),false),'loaded replay keeps all rows including IDs, times and versions');
select ok(coalesce((not exists ((table cap_control except all table cap_functions) union all (table cap_functions except all table cap_control))),false),'loaded replay restores seven definitions and privileges');
select ok(coalesce((not exists ((table cap_grants except all table cap_access) union all (table cap_access except all table cap_grants))),false),'Loaded replay keeps relation identity, ownership, grants, RLS, triggers and constraints');
select ok(coalesce(((select count(*)=4 and bool_and(relrowsecurity and relforcerowsecurity) from cap_access)
 and not exists(select 1 from cap_access c cross join (values ('anon'),('authenticated'),('service_role')) r(role_name)
 where has_table_privilege(r.role_name,c.oid,'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))),false),'Loaded replay keeps all application roles out of the four private tables');
select ok(coalesce(((select count(*)=2 and bool_and(tgenabled='O') from pg_trigger where tgrelid='private.provider_kill_switch_audit'::regclass
 and tgname in ('provider_kill_switch_audit_no_update_delete','provider_kill_switch_audit_no_truncate'))),false),'Loaded replay retains both immutable audit triggers');
select ok(coalesce(((select daily_quote_cap=7 from private.provider_kill_switches where provider='rmfg')
 and (select daily_quote_cap=2 from private.provider_kill_switches where provider='oshcut')
 and (select count(*)=4 from private.provider_kill_switches where provider in ('rmfg','oshcut','sendcutsend','xometry','quickparts','fictiv') and daily_quote_cap is null)
 and not exists(select 1 from private.provider_kill_switches where provider not in ('rmfg','oshcut') and daily_quote_cap is not null)),false),'Loaded replay preserves two configured caps and all other defaults');
select ok(coalesce(((select count(*)=3 and sum(count)=11 from private.provider_daily_quote_usage)
 and (select count=7 from private.provider_daily_quote_usage where provider='rmfg' and usage_date=date '2026-01-02')),false),'Loaded replay preserves usage across two suppliers and two UTC dates');
select ok(coalesce(((select daily_quote_cap=7 and previous_daily_quote_cap=5 from private.provider_kill_switch_audit
 where id=-8294001 and provider='rmfg' and reason='QA synthetic cap event')),false),'Loaded replay preserves the original immutable audit values');
select * from finish();
rollback;
