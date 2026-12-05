-- Rollback draft for 20261201200000_project_rename_editors.sql: restore the owner-only
-- public.api_update_project body from 20260308110000 byte for byte. No data is rewritten.
-- After rollback an editor's rename is rejected again and a null p_description clears it again.
set local lock_timeout = '5s';

create or replace function public.api_update_project(
  p_project_id uuid,
  p_name text,
  p_description text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_project public.projects%rowtype;
  v_name text := trim(coalesce(p_name, ''));
begin
  perform public.require_verified_auth();

  select *
  into v_project
  from public.projects
  where id = p_project_id;

  if v_project.id is null or v_project.archived_at is not null then
    raise exception 'Project % not found', p_project_id;
  end if;

  if not public.user_is_project_owner(v_project.id) then
    raise exception 'You do not have permission to update this project.';
  end if;

  if v_name = '' then
    raise exception 'Project name is required.';
  end if;

  update public.projects
  set
    name = v_name,
    description = nullif(trim(coalesce(p_description, '')), ''),
    updated_at = timezone('utc', now())
  where id = p_project_id;

  perform public.log_audit_event(
    v_project.organization_id,
    'project.updated',
    jsonb_build_object('projectId', v_project.id, 'name', v_name),
    null,
    null
  );

  return v_project.id;
end;
$$;

revoke execute on function public.api_update_project(uuid,text,text) from public, anon;
grant execute on function public.api_update_project(uuid,text,text) to authenticated, service_role;
