-- Workspace Trash row locks: a permanent delete cannot remove a job restored
-- concurrently, and concurrent trashing of the last two live projects that share a
-- job trashes it once with both causes. Independent dblink sessions; committed
-- fixtures are removed at the end.
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select plan(7);

create function pg_temp.lock_race_conninfo() returns text language sql as $$
  select coalesce(nullif(current_setting('ovd.test_conninfo', true), ''),
    'host=host.docker.internal port=54322 dbname=postgres user=postgres password=postgres') -- NOSONAR: disposable local Supabase fallback
    || ' application_name=trash-lock-race' $$;

create function pg_temp.lock_race_wait() returns boolean language plpgsql as $$
begin
  for attempt in 1..250 loop
    perform pg_catalog.pg_stat_clear_snapshot();
    if exists (select 1 from pg_catalog.pg_stat_activity
               where application_name = 'trash-lock-race' and wait_event_type = 'Lock') then
      return true;
    end if;
    perform pg_catalog.pg_sleep(0.02);
  end loop;
  return false;
end; $$;

select extensions.dblink_connect('lock-a', pg_temp.lock_race_conninfo());
select extensions.dblink_connect('lock-b', pg_temp.lock_race_conninfo());

select extensions.dblink_exec('lock-a', $sql$
  insert into auth.users (id, aud, role, email, email_confirmed_at) values
    ('d2000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'trash-lock@example.test', now());
  insert into public.organizations (id, name, slug) values ('d2000000-0000-4000-8000-000000000002', 'Trash lock', 'trash-lock');
  insert into public.organization_memberships (organization_id, user_id, role) values ('d2000000-0000-4000-8000-000000000002', 'd2000000-0000-4000-8000-000000000001', 'client');
  insert into public.projects (id, organization_id, owner_user_id, name) values
    ('d2000000-0000-4000-8000-000000000011', 'd2000000-0000-4000-8000-000000000002', 'd2000000-0000-4000-8000-000000000001', 'P1'),
    ('d2000000-0000-4000-8000-000000000012', 'd2000000-0000-4000-8000-000000000002', 'd2000000-0000-4000-8000-000000000001', 'P2');
  insert into public.project_memberships (project_id, user_id, role) values
    ('d2000000-0000-4000-8000-000000000011', 'd2000000-0000-4000-8000-000000000001', 'owner'),
    ('d2000000-0000-4000-8000-000000000012', 'd2000000-0000-4000-8000-000000000001', 'owner');
  insert into public.jobs (id, organization_id, created_by, title, archived_at, project_id) values
    ('d2000000-0000-4000-8000-000000000003', 'd2000000-0000-4000-8000-000000000002', 'd2000000-0000-4000-8000-000000000001', 'Restored', now() - interval '1 day', null),
    ('d2000000-0000-4000-8000-000000000004', 'd2000000-0000-4000-8000-000000000002', 'd2000000-0000-4000-8000-000000000001', 'Shared', null, 'd2000000-0000-4000-8000-000000000011');
  insert into public.project_jobs (project_id, job_id, created_by) values
    ('d2000000-0000-4000-8000-000000000011', 'd2000000-0000-4000-8000-000000000004', 'd2000000-0000-4000-8000-000000000001'),
    ('d2000000-0000-4000-8000-000000000012', 'd2000000-0000-4000-8000-000000000004', 'd2000000-0000-4000-8000-000000000001');
$sql$);
select extensions.dblink_exec(c, $sql$set request.jwt.claims = '{"sub":"d2000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal1"}'$sql$)
from unnest(array['lock-a', 'lock-b']) c;

-- 1. Restore in flight, then permanent delete: the delete waits and refuses.
select extensions.dblink_exec('lock-a', 'begin');
select extensions.dblink_exec('lock-a', $sql$do $d$ begin perform public.api_restore_items(array['d2000000-0000-4000-8000-000000000003'::uuid], array[]::uuid[]); end $d$$sql$);
select extensions.dblink_send_query('lock-b', $sql$select public.api_delete_trashed_jobs(array['d2000000-0000-4000-8000-000000000003'::uuid])::text$sql$);
select ok(pg_temp.lock_race_wait(), 'permanent delete waits on the in-flight restore');
select extensions.dblink_exec('lock-a', 'commit');
select is((select jsonb_array_length(r::jsonb -> 'deletedJobIds') from extensions.dblink_get_result('lock-b') as t(r text)), 0,
          'permanent delete removes nothing once the restore commits');
select extensions.dblink_get_result('lock-b');
select ok(exists (select 1 from public.jobs where id = 'd2000000-0000-4000-8000-000000000003' and archived_at is null),
          'the restored job survives as a live job');

-- 2. Trash the last two live projects that share a job concurrently.
select extensions.dblink_exec('lock-a', 'begin');
select extensions.dblink_exec('lock-a', $sql$do $d$ begin perform public.api_archive_project('d2000000-0000-4000-8000-000000000011'); end $d$$sql$);
select extensions.dblink_send_query('lock-b', $sql$select public.api_archive_project('d2000000-0000-4000-8000-000000000012')::text$sql$);
select ok(pg_temp.lock_race_wait(), 'the second project trash waits for the first');
select extensions.dblink_exec('lock-a', 'commit');
select * from extensions.dblink_get_result('lock-b') as t(r text);
select extensions.dblink_get_result('lock-b');
select ok((select archived_at is not null from public.jobs where id = 'd2000000-0000-4000-8000-000000000004'),
          'the shared job is trashed when both projects are');
select is((select count(*)::int from private.job_trash_causes where job_id = 'd2000000-0000-4000-8000-000000000004'), 2,
          'both projects are recorded as trash causes');
select extensions.dblink_exec('lock-a', $sql$do $d$ begin perform public.api_restore_items(array[]::uuid[], array['d2000000-0000-4000-8000-000000000011'::uuid]); end $d$$sql$);
select ok((select archived_at is null from public.jobs where id = 'd2000000-0000-4000-8000-000000000004'),
          'restoring either project restores the shared job');

select extensions.dblink_exec('lock-a', $sql$
  reset request.jwt.claims;
  delete from public.jobs where organization_id = 'd2000000-0000-4000-8000-000000000002';
  delete from public.projects where organization_id = 'd2000000-0000-4000-8000-000000000002';
  delete from public.organizations where id = 'd2000000-0000-4000-8000-000000000002';
  delete from auth.users where id = 'd2000000-0000-4000-8000-000000000001';
$sql$);
select extensions.dblink_disconnect('lock-a');
select extensions.dblink_disconnect('lock-b');
select * from finish();
