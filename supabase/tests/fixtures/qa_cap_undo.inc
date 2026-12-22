-- Disposable QA only. Original rollback guard and routines, with storage intact.
do $match$ begin if pg_temp.cap_digest() is distinct from '3efdd47f83d4aaa1197f435551333d677b8b59ce71549f0ee624a018fb649afa' then raise exception 'unexpected test definition' using errcode='55000'; end if; end $match$;
set local lock_timeout = '5s';

do $ovd829_rollback_guard$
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
$ovd829_rollback_guard$;

-- Settings writers, the service cap setter and the worker RPCs added by OVD-829.
drop function if exists public.api_service_set_provider_daily_quote_cap(public.vendor_name, integer, text, text, bigint);
drop function if exists public.api_admin_set_provider_settings(public.vendor_name, boolean, integer, text, bigint);
drop function if exists public.api_worker_reserve_provider_dispatch(public.vendor_name);
drop function if exists public.api_worker_provider_settings_state(public.vendor_name);

-- OVD-767 definition (20261016000156_ovd767_admin_write_aal2_guards.sql), restored exactly.
create or replace function public.api_admin_set_provider_kill_switch(
  p_provider public.vendor_name,
  p_engaged boolean,
  p_reason text,
  p_expected_version bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid;
  v_reason text;
  v_at timestamptz;
  v_current_version bigint;
  v_version bigint;
begin
  perform public.require_verified_auth();

  if not coalesce(public.is_platform_admin(), false) then
    raise exception 'platform_admin_required' using errcode = '42501';
  end if;

  if not public.current_user_has_aal2() then
    raise exception 'Multi-factor authentication is required for provider kill switch administration.';
  end if;

  v_actor := auth.uid();
  v_reason := pg_catalog.btrim(p_reason);
  if v_actor is null then
    raise exception 'platform_admin_required' using errcode = '42501';
  end if;
  if p_provider is null then
    raise exception 'provider_required' using errcode = '22023';
  end if;
  if p_engaged is null then
    raise exception 'engaged_required' using errcode = '22023';
  end if;
  if v_reason is null or pg_catalog.char_length(v_reason) < 10 then
    raise exception 'reason_required_min_10_chars' using errcode = '22023';
  end if;

  -- A missing row reads as engaged (fail closed). Materialize it that way so
  -- there is always a row to lock; a concurrent flip cannot slip in unlocked.
  insert into private.provider_kill_switches (provider, engaged)
  values (p_provider, true)
  on conflict (provider) do nothing;

  -- Take the row lock first; the version check and timestamp are read after it.
  select s.version into strict v_current_version
  from private.provider_kill_switches s
  where s.provider = p_provider
  for update;

  if not p_engaged
    and (p_expected_version is null or p_expected_version <> v_current_version) then
    raise exception 'kill_switch_version_conflict'
      using errcode = 'P0001',
            detail = pg_catalog.format('expected version %s, current version %s',
              coalesce(p_expected_version::text, 'none'), v_current_version);
  end if;

  -- Captured after the lock wait so the recorded time orders with the commit.
  v_at := pg_catalog.clock_timestamp();

  update private.provider_kill_switches s
  set engaged = p_engaged,
      reason = v_reason,
      engaged_by = v_actor,
      engaged_at = v_at,
      version = s.version + 1
  where s.provider = p_provider
  returning s.version into strict v_version;

  insert into private.provider_kill_switch_audit (at, actor, provider, engaged, reason)
  values (v_at, v_actor, p_provider, p_engaged, v_reason);

  return pg_catalog.jsonb_build_object(
    'provider', p_provider,
    'engaged', p_engaged,
    'reason', v_reason,
    'changedBy', v_actor,
    'changedAt', v_at,
    'version', v_version
  );
end;
$$;

revoke all on function public.api_admin_set_provider_kill_switch(public.vendor_name, boolean, text, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.api_admin_set_provider_kill_switch(public.vendor_name, boolean, text, bigint)
  to authenticated;

-- The shared writer is unused once the kill-switch RPC no longer calls it.
drop function if exists private.write_provider_settings(uuid, public.vendor_name, boolean, boolean, integer, text, bigint);

-- Prior definition (20261013043100_ovd722_provider_kill_switch.sql), restored exactly.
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

revoke all on function public.api_admin_list_provider_kill_switches()
  from public, anon, authenticated, service_role;
grant execute on function public.api_admin_list_provider_kill_switches()
  to authenticated;

do $match$ begin if pg_temp.cap_digest() is distinct from '7d47562c683b3c167617c18b448148217d64a3b056657dce671f760dd898d5ef' then raise exception 'unexpected test definition' using errcode='55000'; end if; end $match$;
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
do $match$ begin if pg_temp.cap_digest() is distinct from 'b64046dd36bc19a324da6909310730d5f5ef2a3c05ba871b293915e9e3e29b0a' then raise exception 'unexpected test definition' using errcode='55000'; end if; end $match$;
