-- Converter export report: the configuration SOLIDWORKS exported, and the referenced files that were present in the
-- job folder but contributed no geometry to the STEP (suppressed, envelope, or not loaded), recorded as 'dropped'
-- entries in reference_resolutions. A new claim (including a retry) clears both.
-- Rollback: drop function public.native_conversion_record_export(uuid, text, text, jsonb), restore
-- public.native_conversion_claim(text) from 20261201050329_native_conversion_reference_resolutions.sql, then drop
-- column public.native_cad_conversions.exported_configuration.
alter table public.native_cad_conversions add column exported_configuration text
  constraint native_cad_conversions_exported_configuration_length check (char_length(exported_configuration) <= 255);

create or replace function public.native_conversion_claim(p_worker text) returns setof public.native_cad_conversions
language plpgsql security definer set search_path = '' as $$
begin
  if p_worker is null or btrim(p_worker) = '' then raise exception 'worker required'; end if;
  return query
  update public.native_cad_conversions c
  set status = 'claimed', claimed_by = p_worker, lease_expires_at = now() + interval '10 minutes',
    reference_resolutions = '[]'::jsonb, exported_configuration = null
  where c.id = (
    select q.id from public.native_cad_conversions q
    where (q.status = 'queued' or (q.status = 'claimed' and q.lease_expires_at < now())) and q.attempts < 3
    order by q.created_at, q.id for update skip locked limit 1
  ) returning c.*;
end;
$$;
revoke all on function public.native_conversion_claim(text) from public, anon, authenticated;
grant execute on function public.native_conversion_claim(text) to service_role;

-- Records the export report just before native_conversion_complete. Only the worker that holds the claim may record;
-- like complete (and unlike record_resolutions), an expired lease is accepted, because the STEP is already uploaded
-- and a slow SOLIDWORKS export must not turn into a conflict. p_configuration is null or 1-255 characters without
-- control characters. Each p_dropped entry {name, reason, instances} merges into reference_resolutions by name
-- (case-insensitive; the later entry wins): an existing entry keeps its other fields and becomes status 'dropped' with
-- reason and instances; an unknown name is appended with null tier and ids.
create function public.native_conversion_record_export(p_id uuid, p_worker text, p_configuration text, p_dropped jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_conversion public.native_cad_conversions%rowtype; v_merged jsonb;
begin
  select * into v_conversion from public.native_cad_conversions where id = p_id for update;
  if not found or p_worker is null or v_conversion.status <> 'claimed' or v_conversion.claimed_by is distinct from p_worker then
    raise exception 'conversion not claimed by worker';
  end if;
  if (p_configuration is not null and (char_length(p_configuration) not between 1 and 255 or p_configuration ~ '[[:cntrl:]]'))
    or p_dropped is null or jsonb_typeof(p_dropped) <> 'array' or jsonb_array_length(p_dropped) > 500
    or exists (
      select 1 from jsonb_array_elements(p_dropped) as entry(value)
      where case
        when jsonb_typeof(entry.value) <> 'object' then true
        when jsonb_typeof(entry.value -> 'name') is distinct from 'string' then true
        when char_length(entry.value ->> 'name') not between 1 and 255 or (entry.value ->> 'name') !~* '\.(sldprt|sldasm)$'
          or (entry.value ->> 'name') ~ '[/\\[:cntrl:]]' or strpos(entry.value ->> 'name', '..') > 0 then true
        when (entry.value ->> 'reason') is null or (entry.value ->> 'reason') not in ('suppressed', 'excluded', 'failed_load') then true
        when jsonb_typeof(entry.value -> 'instances') is distinct from 'number' then true
        else (entry.value ->> 'instances')::numeric not between 1 and 100000 or (entry.value ->> 'instances')::numeric % 1 <> 0
      end
    ) then
    raise exception 'invalid conversion export';
  end if;
  with incoming as (
    select distinct on (lower(entry.value ->> 'name')) entry.value, entry.ordinality
    from jsonb_array_elements(p_dropped) with ordinality as entry(value, ordinality)
    order by lower(entry.value ->> 'name'), entry.ordinality desc
  ), existing as (
    select entry.value, entry.ordinality
    from jsonb_array_elements(v_conversion.reference_resolutions) with ordinality as entry(value, ordinality)
  )
  select coalesce(jsonb_agg(merged.value order by merged.batch, merged.ordinality), '[]'::jsonb) into v_merged
  from (
    select case when incoming.value is null then existing.value
      else existing.value || jsonb_build_object('status', 'dropped', 'reason', incoming.value -> 'reason', 'instances', incoming.value -> 'instances')
      end as value, existing.ordinality, 0 as batch
    from existing left join incoming on lower(incoming.value ->> 'name') = lower(existing.value ->> 'name')
    union all
    select jsonb_build_object('name', incoming.value -> 'name', 'status', 'dropped', 'reason', incoming.value -> 'reason',
      'instances', incoming.value -> 'instances', 'tier', null, 'jobId', null, 'jobFileId', null), incoming.ordinality, 1
    from incoming
    where not exists (select 1 from existing where lower(existing.value ->> 'name') = lower(incoming.value ->> 'name'))
  ) merged;
  update public.native_cad_conversions
  set exported_configuration = p_configuration, reference_resolutions = v_merged
  where id = p_id;
  return jsonb_array_length(v_merged);
end;
$$;
revoke all on function public.native_conversion_record_export(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.native_conversion_record_export(uuid, text, text, jsonb) to service_role;
