-- Workspace Trash: an uncommitted reference write to a storage path must hold the
-- path against purge queueing and cleanup claims (per-path advisory lock).
-- Uses independent dblink sessions; fixtures are committed and removed at the end.
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select plan(8);

create function pg_temp.trash_race_conninfo() returns text language sql as $$
  select coalesce(nullif(current_setting('ovd.test_conninfo', true), ''),
    'host=host.docker.internal port=54322 dbname=postgres user=postgres password=postgres') -- NOSONAR: disposable local Supabase fallback
    || ' application_name=trash-race' $$;

create function pg_temp.trash_race_wait_for_lock() returns boolean language plpgsql as $$
begin
  for attempt in 1..250 loop
    perform pg_catalog.pg_stat_clear_snapshot();
    if exists (select 1 from pg_catalog.pg_stat_activity
               where application_name = 'trash-race' and wait_event_type = 'Lock') then
      return true;
    end if;
    perform pg_catalog.pg_sleep(0.02);
  end loop;
  return false;
end; $$;

select extensions.dblink_connect('trash-writer', pg_temp.trash_race_conninfo());
select extensions.dblink_connect('trash-purger', pg_temp.trash_race_conninfo());

-- Committed fixtures (autocommit): one org, one user, an expired trashed job that
-- solely references path A, and a live job.
select extensions.dblink_exec('trash-purger', $sql$
  update private.trash_settings set cutover_at = now() - interval '90 days' where singleton;
  insert into auth.users (id, aud, role, email, email_confirmed_at) values
    ('d1000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'trash-race@example.test', now());
  insert into public.organizations (id, name, slug) values ('d1000000-0000-4000-8000-000000000002', 'Trash race', 'trash-race');
  insert into public.jobs (id, organization_id, created_by, title, archived_at) values
    ('d1000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001', 'Expired', now() - interval '60 days'),
    ('d1000000-0000-4000-8000-000000000004', 'd1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001', 'Live', null);
  insert into public.job_files (job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind) values
    ('d1000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001', 'job-files', 'trash-race/a.step', 'a.step', 'a.step', 'cad');
$sql$);

-- 1. Reference written before purge queues the path. The writer holds the path
-- lock uncommitted; purge must wait, then see the reference and not queue it.
select extensions.dblink_exec('trash-writer', 'begin');
select extensions.dblink_exec('trash-writer', $sql$
  insert into public.job_files (job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind) values
    ('d1000000-0000-4000-8000-000000000004', 'd1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001', 'job-files', 'trash-race/a.step', 'a.step', 'a.step', 'cad')
$sql$);
select extensions.dblink_send_query('trash-purger', 'select public.purge_expired_trash()::text');
select ok(pg_temp.trash_race_wait_for_lock(), 'purge waits on the in-flight reference write to the same path');
select extensions.dblink_exec('trash-writer', 'commit');
select ok((select r::jsonb -> 'deletedJobIds' ? 'd1000000-0000-4000-8000-000000000003'
           from extensions.dblink_get_result('trash-purger') as t(r text)), 'purge still hard-deletes the expired job');
select extensions.dblink_get_result('trash-purger');
select is((select count(*)::int from private.storage_cleanup_queue
           where storage_path = 'trash-race/a.step' and done_at is null), 0,
          'the re-referenced path is not queued for removal');
select is((select count(*)::int from public.claim_storage_cleanup(1000) c where c.path = 'trash-race/a.step'), 0,
          'cleanup never claims the live path');

-- 2. Pending queue row + in-flight reference write: the claim skips the locked
-- path, and the committed reference spares the row.
select extensions.dblink_exec('trash-purger', $sql$
  insert into private.storage_cleanup_queue (storage_bucket, storage_path, source) values ('job-files', 'trash-race/b.step', 'trash_purge')
$sql$);
select extensions.dblink_exec('trash-writer', 'begin');
select extensions.dblink_exec('trash-writer', $sql$
  insert into public.job_files (job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind) values
    ('d1000000-0000-4000-8000-000000000004', 'd1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001', 'job-files', 'trash-race/b.step', 'b.step', 'b.step', 'cad')
$sql$);
select is((select count(*)::int from extensions.dblink('trash-purger',
           $q$select path from public.claim_storage_cleanup(1000) where path = 'trash-race/b.step'$q$) as t(path text)), 0,
          'claim skips a path whose reference write is in flight');
select extensions.dblink_exec('trash-writer', 'commit');
select is((select last_error from private.storage_cleanup_queue where storage_path = 'trash-race/b.step'), 're-referenced',
          'the committed reference spares the queued path');

-- 3. A claimed path rejects new references until cleanup completes.
select extensions.dblink_exec('trash-purger', $sql$
  insert into private.storage_cleanup_queue (storage_bucket, storage_path, source) values ('job-files', 'trash-race/c.step', 'trash_purge')
$sql$);
select is((select count(*)::int from extensions.dblink('trash-purger',
           $q$select path from public.claim_storage_cleanup(1000) where path = 'trash-race/c.step'$q$) as t(path text)), 1,
          'an unreferenced queued path is claimed');
select throws_ok($sql$
  insert into public.job_files (job_id, organization_id, uploaded_by, storage_bucket, storage_path, original_name, normalized_name, file_kind) values
    ('d1000000-0000-4000-8000-000000000004', 'd1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001', 'job-files', 'trash-race/c.step', 'c.step', 'c.step', 'cad')
$sql$, 'P0001', 'storage_cleanup_in_progress', 'a claimed path rejects a new reference');

-- Cleanup committed fixtures.
select extensions.dblink_exec('trash-purger', $sql$
  delete from private.storage_cleanup_queue where storage_path like 'trash-race/%';
  delete from public.jobs where organization_id = 'd1000000-0000-4000-8000-000000000002';
  delete from public.organizations where id = 'd1000000-0000-4000-8000-000000000002';
  delete from auth.users where id = 'd1000000-0000-4000-8000-000000000001';
  update private.trash_settings set cutover_at = now() where singleton;
$sql$);
select extensions.dblink_disconnect('trash-writer');
select extensions.dblink_disconnect('trash-purger');
select * from finish();
