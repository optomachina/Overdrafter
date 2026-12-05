-- Project rename for editors. Sorts after 20261201184904.
-- Replaces the 20260308110000 body of public.api_update_project(uuid,text,text):
--   * authorizes with public.user_can_edit_project (owner, editor or internal) instead of the
--     owner-only check, matching the rename the client UI already offers editors;
--   * a null p_description keeps the stored description; an empty string still clears it.
-- search_path is pinned to pg_catalog (OVD-846) and every object is schema-qualified. The grants
-- below restate the 20261016013742 (OVD-736) ACL unchanged.
-- Rollback: docs/migration-drafts/project-rename-editors.rollback.sql restores the owner-only body.
set local lock_timeout = '5s';

create or replace function public.api_update_project(
  p_project_id uuid,
  p_name text,
  p_description text default null
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog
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

  if not public.user_can_edit_project(v_project.id) then
    raise exception 'You do not have permission to update this project.';
  end if;

  if v_name = '' then
    raise exception 'Project name is required.';
  end if;

  update public.projects
  set
    name = v_name,
    description = case
      when p_description is null then description
      else nullif(trim(p_description), '')
    end,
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

revoke all on function public.api_update_project(uuid,text,text) from public, anon;
grant execute on function public.api_update_project(uuid,text,text) to authenticated, service_role;
