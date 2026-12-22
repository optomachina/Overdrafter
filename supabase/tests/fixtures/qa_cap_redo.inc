-- Restore the exact baseline only for this verified one-character change.
do $match$ begin if pg_temp.cap_digest() is distinct from 'b64046dd36bc19a324da6909310730d5f5ef2a3c05ba871b293915e9e3e29b0a' then raise exception 'unexpected test definition' using errcode='55000'; end if; end $match$;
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
do $match$ begin if pg_temp.cap_digest() is distinct from '7d47562c683b3c167617c18b448148217d64a3b056657dce671f760dd898d5ef' then raise exception 'unexpected test definition' using errcode='55000'; end if; end $match$;
\ir ovd829_provider_daily_quote_cap.inc
