-- OVD-1152 rollback: restore the OVD-1007 function and its original privileges.
create or replace function public.api_get_quantity_scope(p_job_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_job public.jobs%rowtype;
  v_grant text;
begin
  perform public.require_verified_auth();

  -- user_can_edit_job is false for an absent job, so an absent and a foreign
  -- id get the same answer before the job is read (the OVD-746 pattern).
  if not public.user_can_edit_job(p_job_id) then
    raise exception 'You do not have permission to request quotes for job %.', p_job_id;
  end if;

  select job_row.* into v_job
  from public.jobs job_row
  where job_row.id = p_job_id;

  if private.xometry_beta_quantity_grant_id(v_job.id, null, null, null) is not null then
    v_grant := 'request';
  elsif private.xometry_beta_user_quantity_enabled() then
    v_grant := 'participant';
  end if;

  return pg_catalog.jsonb_build_object(
    'schema', 'quantity-scope.v1',
    'jobId', v_job.id,
    'organizationId', v_job.organization_id,
    'actorUserId', auth.uid(),
    'state', case when v_grant is null then 'single_only' else 'multiple_allowed' end,
    'grant', v_grant
  );
end;
$$;

revoke all on function public.api_get_quantity_scope(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.api_get_quantity_scope(uuid) to authenticated;

