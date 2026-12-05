-- Converter reference resolution across the owner's projects in the same organization.
-- The server resolves assembly reference names for the Workstation runner (action=resolve) and records its own
-- result here; a new claim (including a retry) starts from an empty list.
-- Rollback: drop function public.native_conversion_record_resolutions(uuid, text, jsonb), restore
-- public.native_conversion_claim(text) from 20261129210000_native_cad_conversions.sql, then drop column
-- public.native_cad_conversions.reference_resolutions.
alter table public.native_cad_conversions add column reference_resolutions jsonb not null default '[]'::jsonb
  constraint native_cad_conversions_reference_resolutions_array check (jsonb_typeof(reference_resolutions) = 'array');

create or replace function public.native_conversion_claim(p_worker text) returns setof public.native_cad_conversions
language plpgsql security definer set search_path = '' as $$
begin
  if p_worker is null or btrim(p_worker) = '' then raise exception 'worker required'; end if;
  return query
  update public.native_cad_conversions c
  set status = 'claimed', claimed_by = p_worker, lease_expires_at = now() + interval '10 minutes',
    reference_resolutions = '[]'::jsonb
  where c.id = (
    select q.id from public.native_cad_conversions q
    where (q.status = 'queued' or (q.status = 'claimed' and q.lease_expires_at < now())) and q.attempts < 3
    order by q.created_at, q.id for update skip locked limit 1
  ) returning c.*;
end;
$$;
revoke all on function public.native_conversion_claim(text) from public, anon, authenticated;
grant execute on function public.native_conversion_claim(text) to service_role;

-- Merges one resolve call's results by file name (case-insensitive; the later entry wins). Only the worker that
-- holds an unexpired lease may record, and recording extends the lease to at least 10 minutes from now. An entry's
-- optional referencedBy lists (at most 20) the bare names of the job-folder files that reference it.
create function public.native_conversion_record_resolutions(p_id uuid, p_worker text, p_resolutions jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_conversion public.native_cad_conversions%rowtype; v_merged jsonb;
begin
  select * into v_conversion from public.native_cad_conversions where id = p_id for update;
  if not found or p_worker is null or v_conversion.status <> 'claimed' or v_conversion.claimed_by is distinct from p_worker
    or v_conversion.lease_expires_at is null or v_conversion.lease_expires_at <= now() then
    raise exception 'conversion not claimed by worker';
  end if;
  if p_resolutions is null or jsonb_typeof(p_resolutions) <> 'array' or jsonb_array_length(p_resolutions) > 500
    or octet_length(p_resolutions::text) > 1000000
    or exists (
      select 1 from jsonb_array_elements(p_resolutions) as entry(value)
      where jsonb_typeof(entry.value) <> 'object'
        or jsonb_typeof(entry.value -> 'name') is distinct from 'string'
        or char_length(entry.value ->> 'name') not between 1 and 255
        or (entry.value ->> 'status') is null or (entry.value ->> 'status') not in ('resolved', 'missing', 'ambiguous')
        or case
          when (entry.value -> 'referencedBy') is null then false
          when jsonb_typeof(entry.value -> 'referencedBy') <> 'array' then true
          else jsonb_array_length(entry.value -> 'referencedBy') > 20
            or exists (select 1 from jsonb_array_elements(entry.value -> 'referencedBy') as referencer(value) where jsonb_typeof(referencer.value) <> 'string')
        end
    ) then
    raise exception 'invalid reference resolutions';
  end if;
  with incoming as (
    select distinct on (lower(entry.value ->> 'name')) entry.value, entry.ordinality
    from jsonb_array_elements(p_resolutions) with ordinality as entry(value, ordinality)
    order by lower(entry.value ->> 'name'), entry.ordinality desc
  ), kept as (
    select entry.value, entry.ordinality
    from jsonb_array_elements(v_conversion.reference_resolutions) with ordinality as entry(value, ordinality)
    where not exists (select 1 from incoming where lower(incoming.value ->> 'name') = lower(entry.value ->> 'name'))
  )
  select coalesce(jsonb_agg(merged.value order by merged.batch, merged.ordinality), '[]'::jsonb) into v_merged
  from (select value, ordinality, 0 as batch from kept union all select value, ordinality, 1 as batch from incoming) merged;
  if jsonb_array_length(v_merged) > 4000 then raise exception 'invalid reference resolutions'; end if;
  update public.native_cad_conversions
  set reference_resolutions = v_merged, lease_expires_at = greatest(lease_expires_at, now() + interval '10 minutes')
  where id = p_id;
  return jsonb_array_length(v_merged);
end;
$$;
revoke all on function public.native_conversion_record_resolutions(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.native_conversion_record_resolutions(uuid, text, jsonb) to service_role;
