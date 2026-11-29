-- job_part_file_set prefers .step/.stp over native CAD per stem, then newest.
-- Transactional synthetic fixtures; rolls back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(5);

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data)
values ('00000000-0000-4000-8000-0000005e0011', 'authenticated', 'authenticated',
        'step-pref@example.test', now(), '{"provider":"email"}'::jsonb);
insert into public.organizations (id, name, slug)
values ('00000000-0000-4000-8000-0000005e0001', 'STEP preference test', 'step-pref-test');
insert into public.organization_memberships (organization_id, user_id, role)
values ('00000000-0000-4000-8000-0000005e0001', '00000000-0000-4000-8000-0000005e0011', 'client');
insert into public.jobs (id, organization_id, created_by, title, status)
values ('00000000-0000-4000-8000-0000005e0101', '00000000-0000-4000-8000-0000005e0001',
        '00000000-0000-4000-8000-0000005e0011', 'STEP preference', 'extracting');

-- bracket: STEP first, then a newer SLDPRT -> STEP wins.
-- plate:   two STEP revisions plus a newer SLDPRT -> newest STEP wins.
-- frame:   SLDPRT only -> SLDPRT (unchanged behavior).
-- cover:   .STP upper-case extension -> wins over a newer native.
insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_bucket,
                             storage_path, original_name, normalized_name, file_kind, created_at)
values
  ('00000000-0000-4000-8000-0000005e1001', '00000000-0000-4000-8000-0000005e0101', '00000000-0000-4000-8000-0000005e0001',
   '00000000-0000-4000-8000-0000005e0011', 'job-files', 'step-pref/1', 'bracket.step', 'bracket', 'cad', '2026-11-01T00:00:00Z'),
  ('00000000-0000-4000-8000-0000005e1002', '00000000-0000-4000-8000-0000005e0101', '00000000-0000-4000-8000-0000005e0001',
   '00000000-0000-4000-8000-0000005e0011', 'job-files', 'step-pref/2', 'bracket.SLDPRT', 'bracket', 'cad', '2026-11-02T00:00:00Z'),
  ('00000000-0000-4000-8000-0000005e1003', '00000000-0000-4000-8000-0000005e0101', '00000000-0000-4000-8000-0000005e0001',
   '00000000-0000-4000-8000-0000005e0011', 'job-files', 'step-pref/3', 'plate.step', 'plate', 'cad', '2026-11-01T00:00:00Z'),
  ('00000000-0000-4000-8000-0000005e1004', '00000000-0000-4000-8000-0000005e0101', '00000000-0000-4000-8000-0000005e0001',
   '00000000-0000-4000-8000-0000005e0011', 'job-files', 'step-pref/4', 'plate.stp', 'plate', 'cad', '2026-11-03T00:00:00Z'),
  ('00000000-0000-4000-8000-0000005e1005', '00000000-0000-4000-8000-0000005e0101', '00000000-0000-4000-8000-0000005e0001',
   '00000000-0000-4000-8000-0000005e0011', 'job-files', 'step-pref/5', 'plate.SLDPRT', 'plate', 'cad', '2026-11-04T00:00:00Z'),
  ('00000000-0000-4000-8000-0000005e1006', '00000000-0000-4000-8000-0000005e0101', '00000000-0000-4000-8000-0000005e0001',
   '00000000-0000-4000-8000-0000005e0011', 'job-files', 'step-pref/6', 'frame.SLDPRT', 'frame', 'cad', '2026-11-01T00:00:00Z'),
  ('00000000-0000-4000-8000-0000005e1007', '00000000-0000-4000-8000-0000005e0101', '00000000-0000-4000-8000-0000005e0001',
   '00000000-0000-4000-8000-0000005e0011', 'job-files', 'step-pref/7', 'cover.STP', 'cover', 'cad', '2026-11-01T00:00:00Z'),
  ('00000000-0000-4000-8000-0000005e1008', '00000000-0000-4000-8000-0000005e0101', '00000000-0000-4000-8000-0000005e0001',
   '00000000-0000-4000-8000-0000005e0011', 'job-files', 'step-pref/8', 'cover.sldprt', 'cover', 'cad', '2026-11-05T00:00:00Z');

select is(
  (select cad_file_id from public.job_part_file_set('00000000-0000-4000-8000-0000005e0101') where normalized_name = 'bracket'),
  '00000000-0000-4000-8000-0000005e1001'::uuid,
  'an older STEP beats a newer SLDPRT');
select is(
  (select cad_file_id from public.job_part_file_set('00000000-0000-4000-8000-0000005e0101') where normalized_name = 'plate'),
  '00000000-0000-4000-8000-0000005e1004'::uuid,
  'the newest STEP/STP wins among several');
select is(
  (select cad_file_id from public.job_part_file_set('00000000-0000-4000-8000-0000005e0101') where normalized_name = 'frame'),
  '00000000-0000-4000-8000-0000005e1006'::uuid,
  'native-only stems keep the newest native file');
select is(
  (select cad_file_id from public.job_part_file_set('00000000-0000-4000-8000-0000005e0101') where normalized_name = 'cover'),
  '00000000-0000-4000-8000-0000005e1007'::uuid,
  'upper-case .STP is matched case-insensitively');
select is(
  (select count(*)::int from public.job_part_file_set('00000000-0000-4000-8000-0000005e0101')),
  4,
  'one row per stem');

select * from finish();
rollback;
