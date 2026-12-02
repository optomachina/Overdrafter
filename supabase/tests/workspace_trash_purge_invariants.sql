-- Workspace Trash purge invariants: only rows trashed more than 30 days ago (and
-- more than 30 days after the cutover) are removed; live rows and a too-short
-- p_older_than are never honoured.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, aud, role, email, email_confirmed_at) values
  ('d3000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'trash-purge@example.test', now());
insert into public.organizations (id, name, slug) values ('d3000000-0000-4000-8000-000000000002', 'Trash purge', 'trash-purge');
insert into public.projects (id, organization_id, owner_user_id, name, archived_at) values
  ('d3000000-0000-4000-8000-000000000010', 'd3000000-0000-4000-8000-000000000002', 'd3000000-0000-4000-8000-000000000001', 'Expired project', now() - interval '31 days'),
  ('d3000000-0000-4000-8000-000000000011', 'd3000000-0000-4000-8000-000000000002', 'd3000000-0000-4000-8000-000000000001', 'Live project', null);
insert into public.jobs (id, organization_id, created_by, title, archived_at) values
  ('d3000000-0000-4000-8000-000000000031', 'd3000000-0000-4000-8000-000000000002', 'd3000000-0000-4000-8000-000000000001', 'Trashed 31 days', now() - interval '31 days'),
  ('d3000000-0000-4000-8000-000000000029', 'd3000000-0000-4000-8000-000000000002', 'd3000000-0000-4000-8000-000000000001', 'Trashed 29 days', now() - interval '29 days'),
  ('d3000000-0000-4000-8000-000000000040', 'd3000000-0000-4000-8000-000000000002', 'd3000000-0000-4000-8000-000000000001', 'Live', null),
  ('d3000000-0000-4000-8000-000000000041', 'd3000000-0000-4000-8000-000000000002', 'd3000000-0000-4000-8000-000000000001', 'Live in expired project', null);
insert into public.project_jobs (project_id, job_id, created_by) values
  ('d3000000-0000-4000-8000-000000000010', 'd3000000-0000-4000-8000-000000000041', 'd3000000-0000-4000-8000-000000000001'),
  ('d3000000-0000-4000-8000-000000000011', 'd3000000-0000-4000-8000-000000000041', 'd3000000-0000-4000-8000-000000000001');

-- Cutover only 10 days ago: nothing is old enough yet, whatever archived_at says.
update private.trash_settings set cutover_at = now() - interval '10 days' where singleton;
select is((public.purge_expired_trash(interval '1 day', 1000) ->> 'deletedJobs')::int, 0, 'nothing purges within 30 days of the cutover');
select ok(exists (select 1 from public.jobs where id = 'd3000000-0000-4000-8000-000000000031'), 'a 31-day job trashed before the cutover is kept');

update private.trash_settings set cutover_at = now() - interval '90 days' where singleton;
select lives_ok($$ select public.purge_expired_trash(interval '1 day', 1000) $$, 'purge runs with a too-short p_older_than');
select ok(not exists (select 1 from public.jobs where id = 'd3000000-0000-4000-8000-000000000031'), 'a job trashed 31 days ago is purged');
select ok(exists (select 1 from public.jobs where id = 'd3000000-0000-4000-8000-000000000029'), 'a job trashed 29 days ago is kept (p_older_than floors at 30 days)');
select ok(exists (select 1 from public.jobs where id = 'd3000000-0000-4000-8000-000000000040'), 'a live job is never purged');
select ok(not exists (select 1 from public.projects where id = 'd3000000-0000-4000-8000-000000000010'), 'a project trashed 31 days ago is purged');
select ok(exists (select 1 from public.jobs where id = 'd3000000-0000-4000-8000-000000000041' and archived_at is null), 'a live job in a purged project survives');
select ok(exists (select 1 from public.projects where id = 'd3000000-0000-4000-8000-000000000011'), 'a live project is never purged');

select * from finish();
rollback;
