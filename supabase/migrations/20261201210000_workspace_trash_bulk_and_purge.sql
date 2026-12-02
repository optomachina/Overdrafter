-- Workspace Trash: bulk delete/restore and the 30-day purge.
-- Cleanup claims fence new storage references until removal is completed; a per-path
-- advisory lock serializes reference writes with purge queueing and claims.
--
-- Product contract: the UI word "Delete" moves a project, assembly or part to
-- Trash. Trash reuses the existing archive model: archived_at on public.jobs and
-- public.projects is the trashed-at timestamp (archived == trashed). Nothing in
-- this migration changes that column; the existing project restore RPC is updated
-- to restore only jobs trashed together with that project.
--
-- Purge locks eligible rows and atomically queues unreferenced storage paths.
-- A service-role cron claims, rechecks and deletes those paths through Storage.
-- Rollback (forward-fix preferred): drop the cleanup and purge functions, the
-- queue, settings, failure records and the two Trash indexes; restore prior RPC
-- definitions as needed. Rollback stops retention enforcement and loses its cutover baseline.

create table private.trash_settings (
  singleton boolean primary key default true check (singleton),
  cutover_at timestamptz not null default now()
);
alter table private.trash_settings enable row level security;
revoke all on private.trash_settings from public, anon, authenticated;
insert into private.trash_settings default values;

create table private.trash_purge_failures (
  kind text not null, item_id uuid not null, last_failed_at timestamptz not null default now(),
  primary key (kind, item_id)
);
alter table private.trash_purge_failures enable row level security;
revoke all on private.trash_purge_failures from public, anon, authenticated;

create or replace function public.trash_cutover_at()
returns timestamptz language plpgsql security definer set search_path = ''
as $$
begin
  perform public.require_verified_auth();
  return (select cutover_at from private.trash_settings where singleton);
end;
$$;
revoke all on function public.trash_cutover_at() from public, anon;
grant execute on function public.trash_cutover_at() to authenticated, service_role;

create table private.storage_cleanup_queue (
  id bigserial primary key,
  storage_bucket text not null,
  storage_path text not null,
  source text not null,
  enqueued_at timestamptz not null default now(),
  attempts integer not null default 0,
  last_error text,
  claimed_at timestamptz,
  done_at timestamptz
);
alter table private.storage_cleanup_queue enable row level security;
revoke all on private.storage_cleanup_queue from public, anon, authenticated;
revoke all on sequence private.storage_cleanup_queue_id_seq from public, anon, authenticated;
create unique index storage_cleanup_queue_pending_path on private.storage_cleanup_queue (storage_bucket, storage_path) where done_at is null;
create index storage_cleanup_queue_path on private.storage_cleanup_queue (storage_bucket, storage_path);

create table private.job_trash_causes (
  job_id uuid not null references public.jobs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  created_at timestamptz default now(),
  primary key (job_id, project_id)
);
alter table private.job_trash_causes enable row level security;
revoke all on private.job_trash_causes from public, anon, authenticated;

-- One transaction-scoped advisory lock per storage path. Reference writers (fence
-- trigger), purge queueing and cleanup claims all take it, so a reference write that
-- is still uncommitted holds the path until it commits or rolls back.
create or replace function private.storage_path_lock_key(p_bucket text, p_path text)
returns bigint language sql immutable set search_path = ''
as $$ select pg_catalog.hashtextextended(p_bucket || '/' || p_path, 20261201) $$;
revoke all on function private.storage_path_lock_key(text, text) from public, anon, authenticated;

create or replace function private.fence_storage_reference()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_row private.storage_cleanup_queue%rowtype;
begin
  if new.storage_path is null then return new; end if;
  if tg_op = 'UPDATE' and new.storage_bucket is not distinct from old.storage_bucket
     and new.storage_path is not distinct from old.storage_path then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(private.storage_path_lock_key(new.storage_bucket, new.storage_path));
  select * into v_row from private.storage_cleanup_queue q
    where q.storage_bucket = new.storage_bucket and q.storage_path = new.storage_path
      and q.done_at is null for update;
  if found then
    if v_row.claimed_at is not null then
      raise exception using errcode = 'P0001', message = 'storage_cleanup_in_progress';
    end if;
    update private.storage_cleanup_queue set done_at = now(), last_error = 're-referenced' where id = v_row.id;
  elsif exists (select 1 from private.storage_cleanup_queue q where q.storage_bucket = new.storage_bucket
      and q.storage_path = new.storage_path and q.done_at is not null and q.last_error is null)
    and not exists (select 1 from storage.objects o where o.bucket_id = new.storage_bucket and o.name = new.storage_path) then
    raise exception using errcode = 'P0001', message = 'file_upload_object_missing';
  end if;
  return new;
end; $$;
revoke all on function private.fence_storage_reference() from public, anon, authenticated;
grant execute on function private.fence_storage_reference() to service_role;

drop trigger if exists fence_storage_reference on public.organization_file_blobs;
create trigger fence_storage_reference before insert or update of storage_bucket, storage_path on public.organization_file_blobs
  for each row execute function private.fence_storage_reference();
drop trigger if exists fence_storage_reference on public.job_files;
create trigger fence_storage_reference before insert or update of storage_bucket, storage_path on public.job_files
  for each row execute function private.fence_storage_reference();
drop trigger if exists fence_storage_reference on public.drawing_preview_assets;
create trigger fence_storage_reference before insert or update of storage_bucket, storage_path on public.drawing_preview_assets
  for each row execute function private.fence_storage_reference();
drop trigger if exists fence_storage_reference on public.vendor_quote_artifacts;
create trigger fence_storage_reference before insert or update of storage_bucket, storage_path on public.vendor_quote_artifacts
  for each row execute function private.fence_storage_reference();

create or replace function public.api_archive_project(
  p_project_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project public.projects%rowtype;
  v_timestamp timestamptz := timezone('utc', now());
begin
  perform public.require_verified_auth();

  select *
  into v_project
  from public.projects
  where id = p_project_id;

  if v_project.id is null then
    raise exception 'Project % not found.', p_project_id;
  end if;

  -- Authorize before the idempotent return so non-members cannot probe Trash state.
  if not public.user_can_edit_project(v_project.id) then
    raise exception 'You do not have permission to archive this project.';
  end if;

  if v_project.archived_at is not null then
    return v_project.id;
  end if;

  -- Serialize concurrent project trashing for shared jobs: lock member jobs in a
  -- stable order before reading which of their projects are still live.
  perform 1 from public.jobs j
  where j.id in (select pj.job_id from public.project_jobs pj where pj.project_id = v_project.id)
  order by j.id
  for update;

  update public.projects
  set
    archived_at = v_timestamp,
    updated_at = v_timestamp
  where id = v_project.id;

  -- Record all archived memberships when the last live project trashes a job.
  -- Jobs already independently trashed have no causes and remain independent.
  insert into private.job_trash_causes (job_id, project_id)
  select distinct j.id, membership.project_id
  from public.project_jobs current_membership
  join public.jobs j on j.id = current_membership.job_id
  join public.project_jobs membership on membership.job_id = j.id
  join public.projects project on project.id = membership.project_id and project.archived_at is not null
  where current_membership.project_id = v_project.id
    and ((j.archived_at is null and not exists (
      select 1 from public.project_jobs live_membership join public.projects live_project
        on live_project.id = live_membership.project_id
      where live_membership.job_id = j.id and live_project.archived_at is null
    )) or (j.archived_at is not null and exists (
      select 1 from private.job_trash_causes cause where cause.job_id = j.id
    )))
  on conflict do nothing;

  with affected_jobs as (
    select distinct project_job.job_id
    from public.project_jobs project_job
    where project_job.project_id = v_project.id
  ),
  remaining_projects as (
    select
      affected_jobs.job_id,
      (
        select other_project.id
        from public.project_jobs other_membership
        join public.projects other_project on other_project.id = other_membership.project_id
        where other_membership.job_id = affected_jobs.job_id
          and other_membership.project_id <> v_project.id
          and other_project.archived_at is null
        order by other_membership.created_at asc
        limit 1
      ) as next_project_id
    from affected_jobs
  )
  update public.jobs job_row
  set
    archived_at = case
      when remaining_projects.next_project_id is null then coalesce(job_row.archived_at, v_timestamp)
      else job_row.archived_at
    end,
    project_id = remaining_projects.next_project_id,
    updated_at = v_timestamp
  from remaining_projects
  where job_row.id = remaining_projects.job_id;

  perform public.log_audit_event(
    v_project.organization_id,
    'project.archived',
    jsonb_build_object('projectId', v_project.id, 'name', v_project.name),
    null,
    null
  );

  return v_project.id;
end;
$$;
revoke all on function public.api_archive_project(uuid) from public, anon;
grant execute on function public.api_archive_project(uuid) to authenticated, service_role;


create or replace function private.clear_job_trash_causes_on_restore()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.archived_at is not null and new.archived_at is null then
    delete from private.job_trash_causes where job_id = new.id;
  end if;
  return new;
end; $$;
revoke all on function private.clear_job_trash_causes_on_restore() from public, anon, authenticated;
grant execute on function private.clear_job_trash_causes_on_restore() to service_role;
drop trigger if exists clear_job_trash_causes_on_restore on public.jobs;
create trigger clear_job_trash_causes_on_restore after update of archived_at on public.jobs
  for each row execute function private.clear_job_trash_causes_on_restore();

create index if not exists idx_jobs_archived_at_trash
  on public.jobs (archived_at)
  where archived_at is not null;

create index if not exists idx_projects_archived_at_trash
  on public.projects (archived_at)
  where archived_at is not null;

create or replace function public.api_trash_items(
  p_job_ids uuid[] default array[]::uuid[],
  p_project_ids uuid[] default array[]::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_trashed_job_ids uuid[] := array[]::uuid[];
  v_trashed_project_ids uuid[] := array[]::uuid[];
  v_failures jsonb := '[]'::jsonb;
begin
  perform public.require_verified_auth();

  -- Projects first: archiving a project also trashes parts that are only in it.
  for v_id in
    select distinct requested.id
    from unnest(coalesce(p_project_ids, array[]::uuid[])) as requested(id)
    where requested.id is not null
  loop
    begin
      if not coalesce(public.user_can_edit_project(v_id), false) then
        raise exception 'Project not found or not permitted.';
      end if;
      perform public.api_archive_project(v_id);
      v_trashed_project_ids := v_trashed_project_ids || v_id;
    exception when others then
      v_failures := v_failures || jsonb_build_array(
        jsonb_build_object('kind', 'project', 'id', v_id, 'message', sqlerrm)
      );
    end;
  end loop;

  for v_id in
    select distinct requested.id
    from unnest(coalesce(p_job_ids, array[]::uuid[])) as requested(id)
    where requested.id is not null
  loop
    begin
      if not coalesce(public.user_can_destructively_edit_job(v_id), false) then
        raise exception 'Job not found or not permitted.';
      end if;
      perform public.api_archive_job(v_id);
      v_trashed_job_ids := v_trashed_job_ids || v_id;
    exception when others then
      v_failures := v_failures || jsonb_build_array(
        jsonb_build_object('kind', 'job', 'id', v_id, 'message', sqlerrm)
      );
    end;
  end loop;

  return jsonb_build_object(
    'jobIds', to_jsonb(v_trashed_job_ids),
    'projectIds', to_jsonb(v_trashed_project_ids),
    'failures', v_failures
  );
end;
$$;

revoke all on function public.api_trash_items(uuid[], uuid[]) from public, anon;
grant execute on function public.api_trash_items(uuid[], uuid[]) to authenticated, service_role;

-- Keep legacy single-project restores consistent with bulk restores.
create or replace function public.api_unarchive_project(p_project_id uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_project public.projects%rowtype;
begin
  perform public.require_verified_auth();
  select * into v_project from public.projects where id = p_project_id for update;
  if not found or not coalesce(public.user_can_edit_project(p_project_id), false) then
    raise exception 'Project not found or not permitted.';
  end if;
  if v_project.archived_at is not null then
    update public.projects set archived_at = null, updated_at = now() where id = p_project_id;
    update public.jobs job set archived_at = null, project_id = coalesce(job.project_id, p_project_id), updated_at = now()
    where job.archived_at is not null and (
      exists (select 1 from private.job_trash_causes c where c.project_id = p_project_id and c.job_id = job.id)
      or (job.archived_at = v_project.archived_at
        and not exists (select 1 from private.job_trash_causes c where c.job_id = job.id)
        and exists (select 1 from public.project_jobs pj where pj.project_id = p_project_id and pj.job_id = job.id))
    );
    delete from private.job_trash_causes where project_id = p_project_id;
    perform public.log_audit_event(v_project.organization_id, 'project.unarchived',
      jsonb_build_object('projectId', p_project_id, 'name', v_project.name), null, null);
  end if;
  return p_project_id;
end;
$$;
revoke all on function public.api_unarchive_project(uuid) from public, anon;
grant execute on function public.api_unarchive_project(uuid) to authenticated, service_role;

create or replace function public.api_restore_items(
  p_job_ids uuid[] default array[]::uuid[],
  p_project_ids uuid[] default array[]::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_restored_job_ids uuid[] := array[]::uuid[];
  v_restored_project_ids uuid[] := array[]::uuid[];
  v_failures jsonb := '[]'::jsonb;
begin
  perform public.require_verified_auth();

  -- Projects first: restoring a project also restores the parts trashed with it.
  for v_id in
    select distinct requested.id
    from unnest(coalesce(p_project_ids, array[]::uuid[])) as requested(id)
    where requested.id is not null
  loop
    begin
      perform public.api_unarchive_project(v_id);
      v_restored_project_ids := v_restored_project_ids || v_id;
    exception when others then
      v_failures := v_failures || jsonb_build_array(
        jsonb_build_object('kind', 'project', 'id', v_id, 'message', sqlerrm)
      );
    end;
  end loop;

  for v_id in
    select distinct requested.id
    from unnest(coalesce(p_job_ids, array[]::uuid[])) as requested(id)
    where requested.id is not null
  loop
    begin
      -- A project restore above may already have restored this part.
      if exists (
        select 1 from public.jobs job where job.id = v_id and job.archived_at is null
      ) and public.user_can_destructively_edit_job(v_id) then
        v_restored_job_ids := v_restored_job_ids || v_id;
      else
        perform public.api_unarchive_job(v_id);
        v_restored_job_ids := v_restored_job_ids || v_id;
      end if;
    exception when others then
      v_failures := v_failures || jsonb_build_array(
        jsonb_build_object('kind', 'job', 'id', v_id, 'message', sqlerrm)
      );
    end;
  end loop;

  return jsonb_build_object(
    'jobIds', to_jsonb(v_restored_job_ids),
    'projectIds', to_jsonb(v_restored_project_ids),
    'failures', v_failures
  );
end;
$$;

revoke all on function public.api_restore_items(uuid[], uuid[]) from public, anon;
grant execute on function public.api_restore_items(uuid[], uuid[]) to authenticated, service_role;

-- Lock and verify the project remains in Trash before invoking the existing owner-checked delete.
create or replace function public.api_delete_trashed_project(p_project_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_verified_auth();
  perform 1 from public.projects
  where id = p_project_id and archived_at is not null and public.user_can_edit_project(id)
  for update;
  if not found then
    raise exception 'Project not found in Trash.';
  end if;
  return public.api_delete_project(p_project_id);
end;
$$;
revoke all on function public.api_delete_trashed_project(uuid) from public, anon;
grant execute on function public.api_delete_trashed_project(uuid) to authenticated, service_role;

-- Permanent delete from Trash. Locks every requested job row (stable order) before the
-- existing owner-checked delete reads archived_at, so a concurrent restore either
-- commits first (the job is then no longer archived and is refused) or waits.
create or replace function public.api_delete_trashed_jobs(p_job_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_verified_auth();
  perform 1 from public.jobs j
  where j.id = any(coalesce(p_job_ids, array[]::uuid[]))
    and public.user_can_destructively_edit_job(j.id)
  order by j.id
  for update;
  return public.api_delete_archived_jobs(p_job_ids);
end;
$$;
revoke all on function public.api_delete_trashed_jobs(uuid[]) from public, anon;
grant execute on function public.api_delete_trashed_jobs(uuid[]) to authenticated, service_role;

-- Same delete plan as public.api_delete_archived_jobs (20261010100000, OVD-631),
-- minus the caller check and the storage.objects delete. Keep the two in step.
create or replace function private.trash_hard_delete_jobs(
  p_job_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job_ids uuid[];
  v_storage_candidates jsonb := '[]'::jsonb;
  v_orphan_blob_ids uuid[] := array[]::uuid[];
  v_job record;
begin
  select coalesce(array_agg(job.id order by job.id), array[]::uuid[])
  into v_job_ids
  from public.jobs job
  where job.id = any(coalesce(p_job_ids, array[]::uuid[]))
    and job.archived_at is not null
    and greatest(job.archived_at, (select cutover_at from private.trash_settings where singleton)) < now() - interval '30 days';

  if coalesce(array_length(v_job_ids, 1), 0) = 0 then
    return jsonb_build_object('deletedJobIds', '[]'::jsonb, 'storageObjects', '[]'::jsonb);
  end if;

  select
    coalesce(array_agg(candidate.id order by candidate.id), array[]::uuid[]),
    coalesce(
      jsonb_agg(jsonb_build_object('bucket', candidate.storage_bucket, 'path', candidate.storage_path)),
      '[]'::jsonb
    )
  into v_orphan_blob_ids, v_storage_candidates
  from (
    select distinct blob.id, blob.storage_bucket, blob.storage_path
    from public.organization_file_blobs blob
    join public.job_files file on file.blob_id = blob.id
    where file.job_id = any(v_job_ids)
      and not exists (
        select 1
        from public.job_files other
        where other.blob_id = blob.id
          and other.job_id <> all(v_job_ids)
      )
      and not exists (
        select 1
        from public.part_versions pv
        where pv.cad_blob_id = blob.id
          or pv.drawing_blob_id = blob.id
      )
  ) candidate;

  select v_storage_candidates
    || coalesce(
      (
        select jsonb_agg(jsonb_build_object('bucket', candidate.storage_bucket, 'path', candidate.storage_path))
        from (
          select distinct asset.storage_bucket, asset.storage_path
          from public.drawing_preview_assets asset
          join public.parts part on part.id = asset.part_id
          where part.job_id = any(v_job_ids)
            and not exists (
              select 1
              from public.drawing_preview_assets other_asset
              join public.parts other_part on other_part.id = other_asset.part_id
              where other_asset.storage_bucket = asset.storage_bucket
                and other_asset.storage_path = asset.storage_path
                and other_part.job_id <> all(v_job_ids)
            )
        ) candidate
      ),
      '[]'::jsonb
    )
    || coalesce(
      (
        select jsonb_agg(jsonb_build_object('bucket', candidate.storage_bucket, 'path', candidate.storage_path))
        from (
          select distinct artifact.storage_bucket, artifact.storage_path
          from public.vendor_quote_artifacts artifact
          join public.vendor_quote_results result on result.id = artifact.vendor_quote_result_id
          join public.parts part on part.id = result.part_id
          where part.job_id = any(v_job_ids)
        ) candidate
      ),
      '[]'::jsonb
    )
    || coalesce(
      (
        select jsonb_agg(jsonb_build_object('bucket', candidate.storage_bucket, 'path', candidate.storage_path))
        from (
          select distinct file.storage_bucket, file.storage_path
          from public.job_files file
          where file.job_id = any(v_job_ids)
            and file.blob_id is null
            and not exists (
              select 1
              from public.job_files other
              where other.storage_bucket = file.storage_bucket
                and other.storage_path = file.storage_path
                and other.job_id <> all(v_job_ids)
            )
            and not exists (
              select 1
              from public.organization_file_blobs blob
              where blob.storage_bucket = file.storage_bucket
                and blob.storage_path = file.storage_path
                and blob.id <> all(v_orphan_blob_ids)
            )
        ) candidate
      ),
      '[]'::jsonb
    )
  into v_storage_candidates;

  for v_job in
    select job.id, job.organization_id, job.archived_at
    from public.jobs job
    where job.id = any(v_job_ids)
  loop
    perform public.log_audit_event(
      v_job.organization_id,
      'job.deleted',
      jsonb_build_object(
        'jobId', v_job.id,
        'archivedAt', v_job.archived_at,
        'deleteScope', 'trash_purge'
      ),
      v_job.id,
      null
    );
  end loop;

  -- Published package options can still reference vendor_quote_results with
  -- ON DELETE RESTRICT, so clear them before the job/quote cascade runs.
  delete from public.published_quote_options option_row
  using public.published_quote_packages package_row
  where option_row.package_id = package_row.id
    and package_row.job_id = any(v_job_ids);

  delete from public.jobs
  where id = any(v_job_ids);

  if coalesce(array_length(v_orphan_blob_ids, 1), 0) > 0 then
    delete from public.organization_file_blobs
    where id = any(v_orphan_blob_ids);
  end if;

  return jsonb_build_object(
    'deletedJobIds', to_jsonb(v_job_ids),
    'storageObjects', v_storage_candidates
  );
end;
$$;

revoke all on function private.trash_hard_delete_jobs(uuid[]) from public, anon, authenticated;
grant execute on function private.trash_hard_delete_jobs(uuid[]) to postgres;

create or replace function public.purge_expired_trash(
  p_older_than interval default interval '30 days',
  p_limit integer default 50
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cutoff timestamptz;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 1000);
  v_project record;
  v_job_id uuid;
  v_path record;
  v_result jsonb;
  v_deleted_project_ids uuid[] := array[]::uuid[];
  v_deleted_job_ids uuid[] := array[]::uuid[];
  v_storage_objects jsonb := '[]'::jsonb;
  v_failures jsonb := '[]'::jsonb;
begin
  v_cutoff := now() - greatest(coalesce(p_older_than, interval '30 days'), interval '30 days');

  -- Projects: deleting the row cascades memberships, invites and pins. Parts
  -- trashed with the project carry the same archived_at and purge below.
  for v_project in
    select project.id, project.organization_id, project.name, project.archived_at
    from public.projects project
    where project.archived_at is not null
      and greatest(project.archived_at, (select cutover_at from private.trash_settings where singleton)) < v_cutoff
      and not exists (select 1 from private.trash_purge_failures f where f.kind = 'project' and f.item_id = project.id and f.last_failed_at > now() - interval '1 hour')
    order by project.archived_at
    limit v_limit
    for update skip locked
  loop
    begin
      delete from public.projects where id = v_project.id;
      perform public.log_audit_event(
        v_project.organization_id,
        'project.deleted',
        jsonb_build_object(
          'projectId', v_project.id,
          'name', v_project.name,
          'archivedAt', v_project.archived_at,
          'deleteScope', 'trash_purge'
        ),
        null,
        null
      );
      v_deleted_project_ids := v_deleted_project_ids || v_project.id;
    exception when others then
      insert into private.trash_purge_failures values ('project', v_project.id, now()) on conflict (kind, item_id) do update set last_failed_at = excluded.last_failed_at;
      v_failures := v_failures || jsonb_build_array(
        jsonb_build_object('kind', 'project', 'id', v_project.id, 'message', sqlerrm)
      );
    end;
  end loop;

  -- One job per call so one blocked delete never rolls back the others.
  for v_job_id in
    select job.id
    from public.jobs job
    where job.archived_at is not null
      and greatest(job.archived_at, (select cutover_at from private.trash_settings where singleton)) < v_cutoff
      and not exists (select 1 from private.trash_purge_failures f where f.kind = 'job' and f.item_id = job.id and f.last_failed_at > now() - interval '1 hour')
    order by job.archived_at
    limit v_limit
    for update skip locked
  loop
    begin
      v_result := private.trash_hard_delete_jobs(array[v_job_id]);
      -- Wait out any uncommitted reference write to each path (sorted to keep lock
      -- order stable), then re-check references in a fresh statement snapshot.
      for v_path in
        select distinct item ->> 'bucket' as bucket, item ->> 'path' as path
        from jsonb_array_elements(coalesce(v_result -> 'storageObjects', '[]'::jsonb)) item
        where item ->> 'bucket' is not null and item ->> 'path' is not null
        order by 1, 2
      loop
        perform pg_catalog.pg_advisory_xact_lock(private.storage_path_lock_key(v_path.bucket, v_path.path));
        if not public.storage_path_is_referenced(v_path.bucket, v_path.path) then
          insert into private.storage_cleanup_queue (storage_bucket, storage_path, source)
          values (v_path.bucket, v_path.path, 'trash_purge')
          on conflict (storage_bucket, storage_path) where done_at is null do nothing;
        end if;
      end loop;
      v_deleted_job_ids := v_deleted_job_ids || array(
        select value::uuid from jsonb_array_elements_text(v_result -> 'deletedJobIds') as deleted(value)
      );
      v_storage_objects := v_storage_objects || coalesce(v_result -> 'storageObjects', '[]'::jsonb);
    exception when others then
      insert into private.trash_purge_failures values ('job', v_job_id, now()) on conflict (kind, item_id) do update set last_failed_at = excluded.last_failed_at;
      v_failures := v_failures || jsonb_build_array(
        jsonb_build_object('kind', 'job', 'id', v_job_id, 'message', sqlerrm)
      );
    end;
  end loop;

  return jsonb_build_object(
    'cutoff', v_cutoff,
    'deletedProjects', cardinality(v_deleted_project_ids),
    'deletedJobs', cardinality(v_deleted_job_ids),
    'deletedProjectIds', to_jsonb(v_deleted_project_ids),
    'deletedJobIds', to_jsonb(v_deleted_job_ids),
    'storageCandidates', jsonb_array_length(v_storage_objects),
    'failures', v_failures
  );
end;
$$;

revoke all on function public.purge_expired_trash(interval, integer) from public, anon, authenticated;
grant execute on function public.purge_expired_trash(interval, integer) to service_role;


create or replace function public.storage_path_is_referenced(p_bucket text, p_path text)
returns boolean language sql security definer set search_path = ''
as $$
  select exists (select 1 from public.organization_file_blobs b where b.storage_bucket = p_bucket and b.storage_path = p_path)
    or exists (select 1 from public.drawing_preview_assets a where a.storage_bucket = p_bucket and a.storage_path = p_path)
    or exists (select 1 from public.vendor_quote_artifacts a where a.storage_bucket = p_bucket and a.storage_path = p_path)
    or exists (select 1 from public.job_files f where f.storage_bucket = p_bucket and f.storage_path = p_path)
$$;
revoke all on function public.storage_path_is_referenced(text, text) from public, anon, authenticated;
grant execute on function public.storage_path_is_referenced(text, text) to service_role;

create or replace function public.claim_storage_cleanup(p_limit integer default 100)
returns table(id bigint, bucket text, path text)
language plpgsql security definer set search_path = ''
as $$
declare
  v_row private.storage_cleanup_queue%rowtype;
begin
  for v_row in
    select q.* from private.storage_cleanup_queue q
    where q.done_at is null and (q.claimed_at is null or q.claimed_at < now() - interval '15 minutes')
      and q.attempts < 10
    order by q.id limit least(greatest(coalesce(p_limit, 100), 1), 1000)
    for update skip locked
  loop
    -- A reference write to this path is in flight; leave it for the next run.
    if not pg_catalog.pg_try_advisory_xact_lock(private.storage_path_lock_key(v_row.storage_bucket, v_row.storage_path)) then
      continue;
    end if;
    if exists (select 1 from public.organization_file_blobs b where b.storage_bucket = v_row.storage_bucket and b.storage_path = v_row.storage_path)
      or exists (select 1 from public.drawing_preview_assets a where a.storage_bucket = v_row.storage_bucket and a.storage_path = v_row.storage_path)
      or exists (select 1 from public.vendor_quote_artifacts a where a.storage_bucket = v_row.storage_bucket and a.storage_path = v_row.storage_path)
      or exists (select 1 from public.job_files f where f.storage_bucket = v_row.storage_bucket and f.storage_path = v_row.storage_path)
    then
      update private.storage_cleanup_queue q set done_at = now(), last_error = 're-referenced', claimed_at = null where q.id = v_row.id;
    else
      update private.storage_cleanup_queue q set attempts = q.attempts + 1, claimed_at = now() where q.id = v_row.id;
      id := v_row.id; bucket := v_row.storage_bucket; path := v_row.storage_path;
      return next;
    end if;
  end loop;
end;
$$;
revoke all on function public.claim_storage_cleanup(integer) from public, anon, authenticated;
grant execute on function public.claim_storage_cleanup(integer) to service_role;

create or replace function public.complete_storage_cleanup(p_done bigint[], p_failed jsonb, p_referenced bigint[] default array[]::bigint[])
returns void language plpgsql security definer set search_path = ''
as $$
begin
  update private.storage_cleanup_queue q set done_at = now(), claimed_at = null, last_error = null
  where q.id = any(coalesce(p_done, array[]::bigint[])) and q.done_at is null and q.claimed_at is not null;
  update private.storage_cleanup_queue q set done_at = now(), claimed_at = null, last_error = 're-referenced'
  where q.id = any(coalesce(p_referenced, array[]::bigint[])) and q.done_at is null and q.claimed_at is not null;
  update private.storage_cleanup_queue q set last_error = left(f.value ->> 'error', 1000), claimed_at = null
  from jsonb_array_elements(coalesce(p_failed, '[]'::jsonb)) f(value)
  where q.id = (f.value ->> 'id')::bigint and q.done_at is null and q.claimed_at is not null;
end;
$$;
revoke all on function public.complete_storage_cleanup(bigint[], jsonb, bigint[]) from public, anon, authenticated;
grant execute on function public.complete_storage_cleanup(bigint[], jsonb, bigint[]) to service_role;
