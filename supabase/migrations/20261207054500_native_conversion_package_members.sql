-- Queue Workstation STEP conversion for native SolidWorks files taken out of a
-- package (Pack and Go zip or assembly STEP members), not only for files the
-- user uploaded on their own. The original enqueue trigger skipped any file
-- with derived_from_job_file_id set, so those members never got a preview.
--
-- Forward-only: do not edit 20261129210000_native_cad_conversions.sql.
-- This does not change job_part_file_set; members still do not become job parts.
-- Conversion output remains a .step and is still not enqueued.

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

-- Existing package members that were inserted under the old trigger.
insert into public.native_cad_conversions (organization_id, job_id, source_job_file_id)
select organization_id, job_id, id from public.job_files
where file_kind = 'cad'
  and lower(original_name) ~ '\.(sldprt|sldasm)$'
  and derived_from_job_file_id is not null
on conflict (source_job_file_id) do nothing;
