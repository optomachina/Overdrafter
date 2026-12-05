-- Workspace Trash authorization: non-members cannot probe Trash state through
-- api_archive_project, or delete another user's trashed job.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

insert into auth.users (id, aud, role, email, email_confirmed_at) values
  ('d4000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'trash-authz-owner@example.test', now()),
  ('d4000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'trash-authz-other@example.test', now());
insert into public.organizations (id, name, slug) values ('d4000000-0000-4000-8000-000000000003', 'Trash authz', 'trash-authz');
insert into public.organization_memberships (organization_id, user_id, role) values ('d4000000-0000-4000-8000-000000000003', 'd4000000-0000-4000-8000-000000000001', 'client');
insert into public.projects (id, organization_id, owner_user_id, name, archived_at) values
  ('d4000000-0000-4000-8000-000000000010', 'd4000000-0000-4000-8000-000000000003', 'd4000000-0000-4000-8000-000000000001', 'Archived', now()),
  ('d4000000-0000-4000-8000-000000000011', 'd4000000-0000-4000-8000-000000000003', 'd4000000-0000-4000-8000-000000000001', 'Live', null);
insert into public.project_memberships (project_id, user_id, role) values
  ('d4000000-0000-4000-8000-000000000010', 'd4000000-0000-4000-8000-000000000001', 'owner'),
  ('d4000000-0000-4000-8000-000000000011', 'd4000000-0000-4000-8000-000000000001', 'owner');
insert into public.jobs (id, organization_id, created_by, title, archived_at) values
  ('d4000000-0000-4000-8000-000000000020', 'd4000000-0000-4000-8000-000000000003', 'd4000000-0000-4000-8000-000000000001', 'Trashed', now());

select set_config('request.jwt.claims', '{"sub":"d4000000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$ select public.api_archive_project('d4000000-0000-4000-8000-000000000010') $$, 'You do not have permission to archive this project.',
  'a non-member cannot probe an archived project');
select throws_ok($$ select public.api_archive_project('d4000000-0000-4000-8000-000000000011') $$, 'You do not have permission to archive this project.',
  'a non-member gets the same error for a live project');
select is(jsonb_array_length(public.api_delete_trashed_jobs(array['d4000000-0000-4000-8000-000000000020'::uuid]) -> 'deletedJobIds'), 0,
  'a non-member cannot permanently delete another user''s trashed job');
select ok(exists (select 1 from public.jobs where id = 'd4000000-0000-4000-8000-000000000020'), 'the trashed job remains');

select set_config('request.jwt.claims', '{"sub":"d4000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal1"}', true);
select is(public.api_archive_project('d4000000-0000-4000-8000-000000000010'), 'd4000000-0000-4000-8000-000000000010'::uuid,
  'the owner still gets the idempotent return for an archived project');

select * from finish();
rollback;
