-- Queue Workstation STEP conversion for native SolidWorks files taken out of a
-- package (Pack and Go zip or assembly STEP members), not only for files the
-- user uploaded on their own. The original enqueue trigger skipped any file
-- with derived_from_job_file_id set, so those members never got a preview.
--
-- Forward-only: do not edit 20261129210000_native_cad_conversions.sql.
-- This does not change job_part_file_set; members still do not become job parts.
-- Conversion output remains a .step and is still not enqueued.
--
-- Backfill uses queue_priority 1 so a historical backlog is claimed after any
-- live enqueue (priority 0, including a new upload). Do not apply this to
-- production without a verified backup and an explicit go.

alter table public.native_cad_conversions
  add column queue_priority integer not null default 0
  check (queue_priority >= 0);

comment on column public.native_cad_conversions.queue_priority is
  'Lower is claimed first. 0 is a live enqueue (new upload or new package member); 1 is a historical backfill so a large backlog cannot starve new work.';

drop index if exists public.native_cad_conversions_claim_idx;
create index native_cad_conversions_claim_idx
  on public.native_cad_conversions (queue_priority, created_at, id)
  where status in ('queued', 'claimed');

create or replace function public.native_conversion_enqueue() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.file_kind = 'cad' and lower(new.original_name) ~ '\.(sldprt|sldasm)$' then
    insert into public.native_cad_conversions (organization_id, job_id, source_job_file_id)
    values (new.organization_id, new.job_id, new.id) on conflict (source_job_file_id) do nothing;
  end if;
  return new;
end;
$$;

revoke all on function public.native_conversion_enqueue() from public, anon, authenticated;
grant execute on function public.native_conversion_enqueue() to service_role;

-- Prefer live work over a historical backfill. Same lease and retry rules as
-- 20261201174500_native_conversion_dropped_references.sql.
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
    order by q.queue_priority, q.created_at, q.id for update skip locked limit 1
  ) returning c.*;
end;
$$;

revoke all on function public.native_conversion_claim(text) from public, anon, authenticated;
grant execute on function public.native_conversion_claim(text) to service_role;

-- The test calls this same function so it exercises the migration's backfill,
-- not a copied INSERT.
create or replace function public.native_conversion_backfill_package_members() returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into public.native_cad_conversions (organization_id, job_id, source_job_file_id, queue_priority)
  select jf.organization_id, jf.job_id, jf.id, 1
  from public.job_files jf
  where jf.file_kind = 'cad'
    and lower(jf.original_name) ~ '\.(sldprt|sldasm)$'
    and jf.derived_from_job_file_id is not null
  on conflict (source_job_file_id) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.native_conversion_backfill_package_members() from public, anon, authenticated;
grant execute on function public.native_conversion_backfill_package_members() to service_role;

select public.native_conversion_backfill_package_members();
