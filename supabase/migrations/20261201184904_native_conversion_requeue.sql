-- Lets a verified user who can edit the source file's job convert a finished native CAD file again, for example after
-- uploading the files an assembly references. Only a 'succeeded' or 'failed' conversion is requeued; any other
-- status is returned unchanged, as is a conversion whose row changed in the last 2 minutes (updated_at, kept by
-- touch_native_cad_conversions_updated_at), so repeated clicks cannot keep the converter busy. output_job_file_id, output_step_path and missing_references are kept, so the
-- part page keeps showing the last result until the new run completes (native_conversion_complete then inserts
-- a new derived job_files row at its own per-claim path and repoints the conversion; job_files has no unique
-- index on storage_path, so a second completion cannot collide). The claim resets reference_resolutions.
-- Rollback: drop function public.native_conversion_requeue(uuid).
create function public.native_conversion_requeue(p_source_job_file_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_conversion public.native_cad_conversions%rowtype;
begin
  perform public.require_verified_auth();
  select * into v_conversion from public.native_cad_conversions
  where source_job_file_id = p_source_job_file_id for update;
  if not found or not public.user_can_edit_job(v_conversion.job_id) then
    raise exception 'conversion not found' using errcode = '42501';
  end if;
  if v_conversion.status not in ('succeeded', 'failed')
    or v_conversion.updated_at > now() - interval '2 minutes' then
    return v_conversion.status;
  end if;
  update public.native_cad_conversions
  set status = 'queued', attempts = 0, error = null, claimed_by = null, lease_expires_at = null
  where id = v_conversion.id;
  return 'queued';
end;
$$;
revoke all on function public.native_conversion_requeue(uuid) from public, anon, authenticated;
grant execute on function public.native_conversion_requeue(uuid) to authenticated, service_role;
