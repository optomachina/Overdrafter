-- CAD package imports (OVD-1205 S3): request, worker item resolution with the
-- approved duplicate rules, BOM lines, finish, grants and RLS. Rolls back.
begin;
set local search_path = public, extensions;

create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data)
values
  ('c1d00000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'cad-import-editor@example.test', timezone('utc', now()), '{"provider":"email"}'::jsonb),
  ('c1d00000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'cad-import-other@example.test', timezone('utc', now()), '{"provider":"email"}'::jsonb);

insert into public.organizations (id, name, slug)
values
  ('c1d00000-0000-4000-8000-000000000010', 'Import org', 'cad-import-org'),
  ('c1d00000-0000-4000-8000-000000000011', 'Import other org', 'cad-import-other-org');

insert into public.organization_memberships (organization_id, user_id, role)
values
  ('c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'client'),
  ('c1d00000-0000-4000-8000-000000000011', 'c1d00000-0000-4000-8000-000000000002', 'client');

insert into public.projects (id, organization_id, owner_user_id, name)
values
  ('c1d00000-0000-4000-8000-000000000030', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'Dolly'),
  ('c1d00000-0000-4000-8000-000000000031', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'Cart');

insert into public.project_memberships (project_id, user_id, role)
values
  ('c1d00000-0000-4000-8000-000000000030', 'c1d00000-0000-4000-8000-000000000001', 'owner'),
  ('c1d00000-0000-4000-8000-000000000031', 'c1d00000-0000-4000-8000-000000000001', 'owner');

insert into public.jobs (id, organization_id, created_by, title, project_id)
values
  ('c1d00000-0000-4000-8000-000000000020', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'Dolly upload', 'c1d00000-0000-4000-8000-000000000030'),
  ('c1d00000-0000-4000-8000-000000000021', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'Cart upload', 'c1d00000-0000-4000-8000-000000000031');

insert into public.project_jobs (project_id, job_id, created_by)
values
  ('c1d00000-0000-4000-8000-000000000030', 'c1d00000-0000-4000-8000-000000000020', 'c1d00000-0000-4000-8000-000000000001'),
  ('c1d00000-0000-4000-8000-000000000031', 'c1d00000-0000-4000-8000-000000000021', 'c1d00000-0000-4000-8000-000000000001');

insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_path, original_name, normalized_name, file_kind)
values
  ('c1d00000-0000-4000-8000-000000000040', 'c1d00000-0000-4000-8000-000000000020', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'imp/dolly.zip', 'Dolly.zip', 'dolly.zip', 'cad'),
  ('c1d00000-0000-4000-8000-000000000041', 'c1d00000-0000-4000-8000-000000000020', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'imp/caster.sldprt', 'caster.SLDPRT', 'caster', 'cad'),
  ('c1d00000-0000-4000-8000-000000000042', 'c1d00000-0000-4000-8000-000000000020', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'imp/caster-2.sldprt', 'caster.SLDPRT', 'caster', 'cad'),
  ('c1d00000-0000-4000-8000-000000000043', 'c1d00000-0000-4000-8000-000000000020', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'imp/dolly.sldasm', 'Dolly.SLDASM', 'dolly', 'cad'),
  ('c1d00000-0000-4000-8000-000000000044', 'c1d00000-0000-4000-8000-000000000020', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'imp/tray.sldprt', 'tray.SLDPRT', 'tray', 'cad'),
  ('c1d00000-0000-4000-8000-000000000045', 'c1d00000-0000-4000-8000-000000000020', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'imp/tray-2.sldprt', 'Tray.SLDPRT', 'tray', 'cad'),
  ('c1d00000-0000-4000-8000-000000000046', 'c1d00000-0000-4000-8000-000000000020', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'imp/x100.sldprt', 'x100.SLDPRT', 'x100', 'cad'),
  ('c1d00000-0000-4000-8000-000000000047', 'c1d00000-0000-4000-8000-000000000020', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'imp/x100-b.sldprt', 'x100.SLDPRT', 'x100', 'cad'),
  ('c1d00000-0000-4000-8000-000000000048', 'c1d00000-0000-4000-8000-000000000021', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'imp/cart-x100.sldprt', 'x100.SLDPRT', 'x100', 'cad'),
  ('c1d00000-0000-4000-8000-000000000049', 'c1d00000-0000-4000-8000-000000000021', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'imp/cart.step', 'Cart.step', 'cart.step', 'cad'),
  ('c1d00000-0000-4000-8000-000000000050', 'c1d00000-0000-4000-8000-000000000020', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000001', 'imp/other.sldprt', 'other.SLDPRT', 'other', 'cad');

-- An item that already exists in the other project with part number X-100.
insert into public.items (id, organization_id, project_id, kind, part_number, filename, display_name)
values ('c1d00000-0000-4000-8000-000000000060', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000031', 'part', 'X-100', 'x100.SLDPRT', 'X-100');
insert into public.item_versions (item_id, organization_id, job_file_id, content_sha256)
values ('c1d00000-0000-4000-8000-000000000060', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000048', repeat('c', 64));

create temporary table t (key text primary key, id uuid) on commit drop;
grant all on t to public;

-- Request -------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c1d00000-0000-4000-8000-000000000001","role":"authenticated"}', true);
insert into t values ('import', public.cad_import_request('c1d00000-0000-4000-8000-000000000040', 'packgo_zip'));
select is(public.cad_import_request('c1d00000-0000-4000-8000-000000000040', 'packgo_zip'), (select id from t where key = 'import'), 'a second request for the same file returns the same import');
select throws_ok($$select public.cad_import_request('c1d00000-0000-4000-8000-000000000040', 'step_assembly')$$, 'P0001', 'cad_import_file_kind', 'a zip cannot be imported as a STEP');
select throws_ok($$select public.cad_import_request('c1d00000-0000-4000-8000-000000000041', 'packgo_zip')$$, 'P0001', 'cad_import_file_kind', 'a part file cannot be imported as a zip');
select throws_ok($$select public.cad_import_request('c1d00000-0000-4000-8000-000000000040', 'other')$$, 'P0001', 'cad_import_source_kind', 'unknown source kinds are refused');
select is((select status from public.cad_imports where id = (select id from t where key = 'import')), 'queued', 'the editor sees the queued import');
select throws_ok($$select public.cad_import_progress((select id from t where key = 'import'), 1, 1, 0)$$, '42501', null, 'editors cannot drive the worker functions');
reset role;
select ok(not has_function_privilege(role, fn, 'execute'), role || ' has no EXECUTE on ' || fn)
from unnest(array['authenticated', 'anon']) as role,
  unnest(array[
    'public.cad_import_progress(uuid, integer, integer, integer)',
    'public.cad_import_resolve_item(uuid, integer, text, text, text, text, uuid, text, boolean, text, text, jsonb, text)',
    'public.cad_import_write_bom(uuid, integer, uuid, jsonb)',
    'public.cad_import_bom_signature(uuid)',
    'public.cad_import_finish(uuid, integer, text, uuid, text, jsonb, text)'
  ]) as fn;
select ok(has_function_privilege('service_role', 'public.cad_import_write_bom(uuid, integer, uuid, jsonb)', 'execute')
  and has_function_privilege('service_role', 'public.cad_import_finish(uuid, integer, text, uuid, text, jsonb, text)', 'execute'),
  'the service role runs the worker functions');

select is((select count(*)::int from public.work_queue where task_type::text = 'cad_package_import' and payload ->> 'cad_import_id' = (select id::text from t where key = 'import')), 1, 'exactly one queue task for the import');
select is((select project_id from public.cad_imports where id = (select id from t where key = 'import')), 'c1d00000-0000-4000-8000-000000000030'::uuid, 'the import takes the job project');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c1d00000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok($$select public.cad_import_request('c1d00000-0000-4000-8000-000000000040', 'packgo_zip')$$, 'P0001', 'cad_import_write_denied', 'a user outside the organization cannot request an import');
select throws_ok($$select public.cad_import_request('c1d00000-0000-4000-8000-0000000000ff', 'packgo_zip')$$, 'P0001', 'cad_import_write_denied', 'a missing file answers like a file the user cannot edit');
reset role;

-- Worker --------------------------------------------------------------------
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select throws_ok($$select * from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', '2426T65', 'caster.SLDPRT', 'Caster', 'c1d00000-0000-4000-8000-000000000041', repeat('a', 64), true, 'catalog_part_number', null, null, null)$$,
  'P0001', 'cad_import_not_open', 'items cannot be resolved before the import is running');
select lives_ok($$select public.cad_import_progress((select id from t where key = 'import'), 1, 6, 0)$$, 'the worker marks the import running');
select is((select status from public.cad_imports where id = (select id from t where key = 'import')), 'running', 'status is running');

insert into t select 'caster', item_version_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', '2426T65', 'caster.SLDPRT', 'Caster', 'c1d00000-0000-4000-8000-000000000041', repeat('a', 64), true, 'catalog_part_number', null, null, repeat('1', 64));
select is((select item.is_purchased from public.items item join public.item_versions v on v.item_id = item.id where v.id = (select id from t where key = 'caster')), true, 'hardware is created as a purchased part');
select is((select item.purchase_source from public.items item join public.item_versions v on v.item_id = item.id where v.id = (select id from t where key = 'caster')), 'catalog_part_number', 'the purchase source is kept');
select is((select geometry_signature from public.item_versions where id = (select id from t where key = 'caster')), repeat('1', 64), 'the geometry signature is stored on the version');

select results_eq($$select item_version_id, outcome from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', '2426t65 ', 'other-name.SLDPRT', 'Caster', 'c1d00000-0000-4000-8000-000000000041', repeat('a', 64), false, null, null, null, null)$$,
  $$select (select id from t where key = 'caster'), 'reused'::text$$, 'the same part number and bytes reuse the latest version');
select results_eq($$select outcome from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', '2426T65', 'caster.SLDPRT', 'Caster', 'c1d00000-0000-4000-8000-000000000042', repeat('b', 64), false, null, null, null, null)$$,
  $$values ('new_version'::text)$$, 'changed bytes add a new version');
select is((select max(v.version_number) from public.item_versions v where v.item_id = (select item_id from public.item_versions where id = (select id from t where key = 'caster'))), 2, 'the item now has two versions');
select is((select count(*)::int from public.items where organization_id = 'c1d00000-0000-4000-8000-000000000010' and part_number = '2426T65'), 1, 'still one caster item');
select throws_ok($$select * from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'assembly', '2426T65', 'caster.SLDASM', 'Caster', 'c1d00000-0000-4000-8000-000000000043', repeat('9', 64), false, null, null, null, null)$$,
  'P0001', 'cad_import_kind_conflict', 'a part number cannot change from part to assembly');

-- Filename identity inside the project.
insert into t select 'tray', item_version_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', null, 'tray.SLDPRT', 'Tray', 'c1d00000-0000-4000-8000-000000000044', repeat('e', 64), false, null, null, null, null);
select results_eq($$select outcome from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', '', 'Tray.SLDPRT', 'Tray', 'c1d00000-0000-4000-8000-000000000045', repeat('f', 64), false, null, null, null, null)$$,
  $$values ('new_version'::text)$$, 'a filename match in the project adds a version to the same item');

-- Part number found in another project of the organization: saved here as
-- an item of its own, the other project's item recorded as a possible
-- duplicate (Blaine, Dec 3: allow duplicates, reconcile later).
insert into t select 'x100', item_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'x-100', 'x100.SLDPRT', 'X-100', 'c1d00000-0000-4000-8000-000000000046', repeat('c', 64), false, null, null, null, null);
select isnt((select id from t where key = 'x100'), 'c1d00000-0000-4000-8000-000000000060'::uuid, 'a part number held in another project gets an item of its own in this project');
select results_eq($$select project_id, part_number from public.items where id = (select id from t where key = 'x100')$$,
  $$values ('c1d00000-0000-4000-8000-000000000030'::uuid, 'x-100'::text)$$, 'the new item is in the import''s project');
select results_eq($$select candidate_item_id, match_kind, source, cad_import_id from public.pdm_item_duplicates where item_id = (select id from t where key = 'x100')$$,
  $$values ('c1d00000-0000-4000-8000-000000000060'::uuid, 'part_number'::text, 'cad_import'::text, (select id from t where key = 'import'))$$, 'the other project''s item is recorded as a possible duplicate');
select results_eq($$select item_id, outcome, duplicate_count from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'X-100', 'x100.SLDPRT', 'X-100', 'c1d00000-0000-4000-8000-000000000047', repeat('d', 64), false, null, null, null, null)$$,
  $$select (select id from t where key = 'x100'), 'new_version'::text, 1$$, 'changed bytes add a version to this project''s item and report one possible duplicate');
select is((select count(*)::int from public.item_versions where item_id = 'c1d00000-0000-4000-8000-000000000060'), 1, 'the other project''s item is never written to');
select is((select count(*)::int from public.pdm_item_duplicates where item_id = (select id from t where key = 'x100')), 1, 'the pair is recorded once');

-- Missing Toolbox file: list-only purchased row.
insert into t select 'nut', item_version_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', null, 'hex nut_am.sldprt', 'Hex nut', null, null, true, 'toolbox', null, null, null);
select is((select job_file_id from public.item_versions where id = (select id from t where key = 'nut')), null, 'a missing Toolbox file becomes a version without a file');
select results_eq($$select item_version_id, outcome from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', null, 'hex nut_am.sldprt', 'Hex nut', null, null, true, 'toolbox', null, null, null)$$,
  $$select (select id from t where key = 'nut'), 'reused'::text$$, 'the list-only row is reused on the next import');
select throws_ok($$select * from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'assembly', null, 'sub.sldasm', 'Sub', null, null, false, null, null, null, null)$$,
  'P0001', 'cad_import_list_only_part', 'only parts can be list-only');
select throws_ok($$select * from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'Q-1', 'q.sldprt', 'Q', null, repeat('a', 64), false, null, null, null, null)$$,
  'P0001', 'cad_import_file_and_hash_together', 'a hash needs a file');
select throws_ok($$select * from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'Q-1', 'q.sldprt', 'Q', 'c1d00000-0000-4000-8000-000000000048', repeat('a', 64), false, null, null, null, null)$$,
  'P0001', 'cad_import_file_scope', 'files from another job are refused');
select throws_ok($$select * from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'Q-1', 'q.sldprt', 'Q', 'c1d00000-0000-4000-8000-000000000041', 'ABC', false, null, null, null, null)$$,
  'P0001', 'cad_import_hash', 'malformed hashes are refused');
select throws_ok($$select * from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'Q-1', 'q.sldprt', 'Q', 'c1d00000-0000-4000-8000-000000000041', repeat('a', 64), true, 'guess', null, null, null)$$,
  '23514', null, 'unknown purchase sources are refused');

-- Assembly with configurations and its BOM.
insert into t select 'dolly', item_version_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'assembly', null, 'Dolly.SLDASM', 'Dolly', 'c1d00000-0000-4000-8000-000000000043', repeat('7', 64), false, null, 'Weldment',
  '[{"name":"Weldment","active":true},{"name":"8020","active":false}]'::jsonb, null);
select is((select jsonb_array_length(cad_configurations) from public.item_versions where id = (select id from t where key = 'dolly')), 2, 'all configurations are kept for the picker');
select is((select configuration_name from public.item_versions where id = (select id from t where key = 'dolly')), 'Weldment', 'the BOM configuration is recorded');
select throws_ok($$select * from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'assembly', null, 'Dolly2.SLDASM', 'Dolly', 'c1d00000-0000-4000-8000-000000000043', repeat('8', 64), false, null, null, '{"name":"x"}'::jsonb, null)$$,
  '23514', null, 'configurations must be an array');

select results_eq($$select item_version_id, outcome from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'dolly'), jsonb_build_array(
  jsonb_build_object('child_item_version_id', (select id from t where key = 'caster'), 'quantity', 4, 'instance_path', '2426T65-1', 'is_bought_part', true),
  jsonb_build_object('child_item_version_id', (select id from t where key = 'nut'), 'quantity', 8, 'instance_path', 'hex nut-1', 'is_bought_part', true),
  jsonb_build_object('child_item_version_id', (select id from t where key = 'tray'), 'quantity', 1, 'instance_path', 'tray-1')))$$,
  $$select (select id from t where key = 'dolly'), 'written'::text$$, 'three BOM lines are written to the version');
select is((select count(*)::int from public.assembly_bom_lines where assembly_item_version_id = (select id from t where key = 'dolly')), 3, 'three lines');
select results_eq($$select item_version_id, outcome from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'dolly'), jsonb_build_array(
  jsonb_build_object('child_item_version_id', (select id from t where key = 'tray'), 'quantity', 1, 'instance_path', 'tray-1'),
  jsonb_build_object('child_item_version_id', (select id from t where key = 'caster'), 'quantity', 4, 'instance_path', '2426T65-1', 'is_bought_part', true),
  jsonb_build_object('child_item_version_id', (select id from t where key = 'nut'), 'quantity', 8, 'instance_path', 'hex nut-1', 'is_bought_part', true)))$$,
  $$select (select id from t where key = 'dolly'), 'unchanged'::text$$, 'writing the same lines again is a no-op');
select throws_ok($$select * from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'tray'), jsonb_build_array(jsonb_build_object('child_item_version_id', (select id from t where key = 'nut'), 'quantity', 1, 'instance_path', 'n-1')))$$,
  'P0001', 'cad_import_bom_not_assembly', 'a part cannot hold BOM lines');
select throws_ok($$select * from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'tray'), '[]'::jsonb)$$,
  'P0001', 'cad_import_bom_not_assembly', 'nor an empty BOM');
select throws_ok($$select * from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from public.item_versions where item_id = 'c1d00000-0000-4000-8000-000000000060'), '[]'::jsonb)$$,
  'P0001', 'cad_import_bom_scope', 'an import cannot write the BOM of another project''s item');
select throws_ok($$select * from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'dolly'), jsonb_build_array(jsonb_build_object('child_item_version_id', (select id from public.item_versions where item_id = 'c1d00000-0000-4000-8000-000000000060' limit 1), 'quantity', 1, 'instance_path', 'x-1')))$$,
  'P0001', 'cad_import_bom_scope', 'a BOM line cannot point at another project''s version');
select is((select sum(quantity)::int from public.assembly_bom_lines where assembly_item_version_id = (select id from t where key = 'dolly') and configuration_name = 'Weldment'), 13, 'the lines carry quantities and the BOM configuration');
select is((select count(*)::int from public.assembly_bom_lines where assembly_item_version_id = (select id from t where key = 'dolly') and is_bought_part), 2, 'hardware lines are marked bought');

-- A different BOM for a version that has one never rewrites it: a new version
-- of the assembly (same file, same configuration) holds the new lines. This is
-- how a retry completes a BOM that an earlier attempt left without lines it
-- could not resolve, and how changed parts reach an unchanged assembly.
insert into t select 'dolly2', item_version_id from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'dolly'), jsonb_build_array(
  jsonb_build_object('child_item_version_id', (select id from t where key = 'caster'), 'quantity', 4, 'instance_path', '2426T65-1', 'is_bought_part', true),
  jsonb_build_object('child_item_version_id', (select id from t where key = 'nut'), 'quantity', 8, 'instance_path', 'hex nut-1', 'is_bought_part', true),
  jsonb_build_object('child_item_version_id', (select id from t where key = 'tray'), 'quantity', 2, 'instance_path', 'tray-1')));
select results_eq($$select v.item_id, v.content_sha256, v.configuration_name, v.version_number from public.item_versions v where v.id = (select id from t where key = 'dolly2')$$,
  $$select v.item_id, v.content_sha256, v.configuration_name, v.version_number + 1 from public.item_versions v where v.id = (select id from t where key = 'dolly')$$,
  'a changed BOM becomes the next version of the same assembly, same file and configuration');
select is((select sum(quantity)::int from public.assembly_bom_lines where assembly_item_version_id = (select id from t where key = 'dolly')), 13, 'the earlier version keeps its BOM');
select is((select sum(quantity)::int from public.assembly_bom_lines where assembly_item_version_id = (select id from t where key = 'dolly2')), 14, 'the new version holds the new BOM');
select results_eq($$select item_version_id, outcome from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'dolly'), jsonb_build_array(
  jsonb_build_object('child_item_version_id', (select id from t where key = 'caster'), 'quantity', 4, 'instance_path', '2426T65-1', 'is_bought_part', true),
  jsonb_build_object('child_item_version_id', (select id from t where key = 'nut'), 'quantity', 8, 'instance_path', 'hex nut-1', 'is_bought_part', true),
  jsonb_build_object('child_item_version_id', (select id from t where key = 'tray'), 'quantity', 2, 'instance_path', 'tray-1')))$$,
  $$select (select id from t where key = 'dolly2'), 'unchanged'::text$$, 'a retry with the same new BOM finds that version instead of adding another');
select results_eq($$select item_version_id, outcome from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'assembly', null, 'Dolly.SLDASM', 'Dolly', 'c1d00000-0000-4000-8000-000000000043', repeat('7', 64), false, null, 'Weldment', null, null)$$,
  $$select (select id from t where key = 'dolly2'), 'reused'::text$$, 'the next import of the same file and configuration resolves to the newest BOM version');

-- One assembly version per configuration: the same file in another configuration gets its own version and BOM.
insert into t select 'dolly8020', item_version_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'assembly', null, 'Dolly.SLDASM', 'Dolly', 'c1d00000-0000-4000-8000-000000000043', repeat('7', 64), false, null, '8020', null, null);
select results_eq($$select v.item_id, v.configuration_name from public.item_versions v where v.id = (select id from t where key = 'dolly8020')$$,
  $$select v.item_id, '8020'::text from public.item_versions v where v.id = (select id from t where key = 'dolly')$$, 'another configuration is a new version of the same item');
select results_eq($$select outcome from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'dolly8020'), jsonb_build_array(
  jsonb_build_object('child_item_version_id', (select id from t where key = 'tray'), 'quantity', 1, 'instance_path', 'tray-1')))$$,
  $$values ('written'::text)$$, 'its BOM is written to its own version');
select is((select configuration_name from public.assembly_bom_lines where assembly_item_version_id = (select id from t where key = 'dolly8020') limit 1), '8020', 'its lines carry its configuration');
select results_eq($$select item_version_id, outcome from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'assembly', null, 'Dolly.SLDASM', 'Dolly', 'c1d00000-0000-4000-8000-000000000043', repeat('7', 64), false, null, '8020', null, null)$$,
  $$select (select id from t where key = 'dolly8020'), 'reused'::text$$, 'each configuration is reused from its own version');

-- Transforms are part of the BOM identity.
insert into t select 'sub', item_version_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'assembly', null, 'Frame.SLDASM', 'Frame', 'c1d00000-0000-4000-8000-000000000043', repeat('6', 64), false, null, null, null, null);
select results_eq($$select outcome from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'sub'), jsonb_build_array(
  jsonb_build_object('child_item_version_id', (select id from t where key = 'tray'), 'quantity', 1, 'instance_path', 'tray-1', 'transform', '[1,0,0,0]'::jsonb),
  jsonb_build_object('child_item_version_id', (select id from t where key = 'nut'), 'quantity', 2, 'instance_path', 'nut-1', 'transform', null)))$$,
  $$values ('written'::text)$$, 'lines with and without a transform are written');
select is((select count(*)::int from public.assembly_bom_lines where assembly_item_version_id = (select id from t where key = 'sub') and transform is null), 1, 'a JSON null transform is stored as no transform');
select results_eq($$select outcome from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'sub'), jsonb_build_array(
  jsonb_build_object('child_item_version_id', (select id from t where key = 'tray'), 'quantity', 1, 'instance_path', 'tray-1', 'transform', '[0,1,0,0]'::jsonb),
  jsonb_build_object('child_item_version_id', (select id from t where key = 'nut'), 'quantity', 2, 'instance_path', 'nut-1')))$$,
  $$values ('new_version'::text)$$, 'a transform-only change is not treated as the same BOM');

-- An empty BOM (every component suppressed) is a BOM: it never keeps old lines.
insert into t select 'subempty', item_version_id from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'sub'), '[]'::jsonb);
select results_eq($$select v.item_id, v.configuration_name from public.item_versions v where v.id = (select id from t where key = 'subempty')$$,
  $$select v.item_id, v.configuration_name from public.item_versions v where v.id = (select id from t where key = 'sub')$$, 'an empty BOM for an assembly that had lines is a new version of it');
select is((select count(*)::int from public.assembly_bom_lines where assembly_item_version_id = (select id from t where key = 'subempty')), 0, 'the new version holds no lines');
select results_eq($$select item_version_id, outcome from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'sub'), '[]'::jsonb)$$,
  $$select (select id from t where key = 'subempty'), 'unchanged'::text$$, 'writing the empty BOM again returns that sibling version');
select results_eq($$select item_version_id, outcome from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'subempty'), '[]'::jsonb)$$,
  $$select (select id from t where key = 'subempty'), 'unchanged'::text$$, 'replaying the recorded empty BOM on that version returns it');
select results_eq($$select outcome from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'subempty'), jsonb_build_array(
  jsonb_build_object('child_item_version_id', (select id from t where key = 'tray'), 'quantity', 3, 'instance_path', 'tray-1')))$$,
  $$values ('new_version'::text)$$, 'a non-empty BOM after a recorded empty one is a new version, not written into it');
select is((select count(*)::int from public.assembly_bom_lines where assembly_item_version_id = (select id from t where key = 'subempty')), 0, 'the recorded empty BOM stays empty');
-- A version with no BOM yet records an empty one, then treats it as history.
insert into t select 'bare', item_version_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'assembly', null, 'Bare.SLDASM', 'Bare', 'c1d00000-0000-4000-8000-000000000043', repeat('5', 64), false, null, null, null, null);
select results_eq($$select item_version_id, outcome from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'bare'), '[]'::jsonb)$$,
  $$select (select id from t where key = 'bare'), 'written'::text$$, 'an empty BOM on a version with no BOM yet is recorded on it');
select isnt((select bom_recorded_at from public.item_versions where id = (select id from t where key = 'bare')), null, 'the version is marked as holding a BOM');
select results_eq($$select outcome from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'bare'), jsonb_build_array(
  jsonb_build_object('child_item_version_id', (select id from t where key = 'tray'), 'quantity', 1, 'instance_path', 'tray-1')))$$,
  $$values ('new_version'::text)$$, 'a later non-empty BOM for it is a new version');
select is((select count(*)::int from public.assembly_bom_lines where assembly_item_version_id = (select id from t where key = 'bare')), 0, 'and the empty BOM is kept as recorded');
select throws_ok($$select * from public.cad_import_write_bom((select id from t where key = 'import'), 1, (select id from t where key = 'sub'), '{}'::jsonb)$$,
  'P0001', 'cad_import_bom_lines', 'lines must be an array');

-- Identity edge cases.
insert into public.items (id, organization_id, project_id, kind, part_number, filename, display_name)
values
  ('c1d00000-0000-4000-8000-000000000061', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', 'part', null, '777.SLDPRT', '777'),
  ('c1d00000-0000-4000-8000-000000000062', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', 'part', 'PN-55', 'bracket.SLDPRT', 'PN-55'),
  ('c1d00000-0000-4000-8000-000000000063', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', 'part', 'Y-9', 'y9.SLDPRT', 'Y-9'),
  ('c1d00000-0000-4000-8000-000000000064', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000031', 'part', 'Y-9', 'y9.SLDPRT', 'Y-9'),
  ('c1d00000-0000-4000-8000-000000000065', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000031', 'part', 'Z-2', 'z2.SLDPRT', 'Z-2');
insert into public.items (id, organization_id, job_id, kind, part_number, filename, display_name)
values ('c1d00000-0000-4000-8000-000000000066', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000021', 'part', 'Z-2 ', 'z2b.SLDPRT', 'Z-2');
select results_eq($$select item_id, outcome from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', '777', 'other.SLDPRT', 'Other', null, null, false, null, null, null, null)$$,
  $$values ('c1d00000-0000-4000-8000-000000000061'::uuid, 'created'::text)$$, 'a part number equal to a file-name-only item''s key is that item (the scope allows one item per key)');
select is((select recorded_part_number from public.items where id = 'c1d00000-0000-4000-8000-000000000061'), '777', 'and it records the part number');
select results_eq($$select item_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', null, 'Bracket.SLDPRT', 'Bracket', null, null, false, null, null, null, null)$$,
  $$values ('c1d00000-0000-4000-8000-000000000062'::uuid)$$, 'a file without a part number matches the project item with that file name');
select results_eq($$select item_id, duplicate_count from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'y-9', 'y9.SLDPRT', 'Y-9', null, null, false, null, null, null, null)$$,
  $$values ('c1d00000-0000-4000-8000-000000000063'::uuid, 1)$$, 'a part number in the same project wins; the other project''s item is a recorded possible duplicate');
insert into t select 'z2', item_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'Z-2', 'z2c.SLDPRT', 'Z-2', null, null, false, null, null, null, null);
select is((select count(*)::int from public.items where organization_id = 'c1d00000-0000-4000-8000-000000000010' and lower(btrim(part_number)) = 'z-2'), 3, 'several matches in other projects: the file is saved as a third item, never refused or merged');
select results_eq($$select candidate_item_id from public.pdm_item_duplicates where item_id = (select id from t where key = 'z2') order by candidate_item_id$$,
  $$values ('c1d00000-0000-4000-8000-000000000065'::uuid), ('c1d00000-0000-4000-8000-000000000066'::uuid)$$, 'both other items are recorded for reconciliation');

-- A part-number match beats a file-name-only match of the same kind, which is
-- recorded as a possible duplicate.
insert into public.items (id, organization_id, project_id, kind, part_number, filename, display_name)
values
  ('c1d00000-0000-4000-8000-000000000070', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', 'part', 'P-55', 'p55.SLDPRT', 'P-55'),
  ('c1d00000-0000-4000-8000-000000000071', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', 'part', null, 'clamp.SLDPRT', 'Clamp');
select results_eq($$select item_id, duplicate_count from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'P-55', 'clamp.SLDPRT', 'Clamp', null, null, false, null, null, null, null)$$,
  $$values ('c1d00000-0000-4000-8000-000000000070'::uuid, 1)$$, 'a part-number match wins over a file-name-only part');
select results_eq($$select candidate_item_id, match_kind from public.pdm_item_duplicates where item_id = 'c1d00000-0000-4000-8000-000000000070' and source = 'cad_import' order by candidate_item_id$$,
  $$values ('c1d00000-0000-4000-8000-000000000071'::uuid, 'file_name'::text)$$, 'the file-name match is recorded as a possible duplicate');
select is((select recorded_part_number from public.items where id = 'c1d00000-0000-4000-8000-000000000071'), null, 'the file-name-only part does not learn the part number');
-- An item of the other kind never displaces a same-kind file-name match.
insert into public.items (id, organization_id, project_id, kind, part_number, filename, display_name)
values
  ('c1d00000-0000-4000-8000-000000000073', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', 'assembly', 'Q-8', 'q8.SLDASM', 'Q-8'),
  ('c1d00000-0000-4000-8000-000000000074', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', 'part', null, 'hinge.SLDPRT', 'Hinge');
select results_eq($$select item_id, duplicate_count from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'Q-8', 'hinge.SLDPRT', 'Hinge', null, null, false, null, null, null, null)$$,
  $$values ('c1d00000-0000-4000-8000-000000000074'::uuid, 1)$$, 'a part goes to the same-kind file-name item, not the assembly with its part number');
-- A learned part number is kept whole, so a later lookup by it finds the item.
insert into t select 'long', item_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', null, 'long.SLDPRT', 'Long', null, null, false, null, null, null, null);
select results_eq($$select item_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', repeat('L', 250), 'long.SLDPRT', 'Long', null, null, false, null, null, null, null)$$,
  $$select (select id from t where key = 'long')$$, 'a 250-character part number reuses the file-name-only item');
select is((select char_length(recorded_part_number) from public.items where id = (select id from t where key = 'long')), 250, 'and records it whole');
select results_eq($$select item_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', repeat('L', 250), 'long-renamed.SLDPRT', 'Long', null, null, false, null, null, null, null)$$,
  $$select (select id from t where key = 'long')$$, 'the same long part number under another file name finds that item');

-- A file-name-only item reused by a file with a part number learns it.
insert into t select 'bolt', item_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', null, 'bolt.SLDPRT', 'Bolt', null, null, false, null, null, null, null);
select results_eq($$select item_id, outcome from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'B-1', 'bolt.SLDPRT', 'Bolt', null, null, false, null, null, null, null)$$,
  $$select (select id from t where key = 'bolt'), 'reused'::text$$, 'a part-numbered file reuses the file-name-only item');
select results_eq($$select part_number, recorded_part_number from public.items where id = (select id from t where key = 'bolt')$$,
  $$values (null::text, 'B-1'::text)$$, 'the reused item records the part number (part_number itself stays immutable)');
select results_eq($$select item_id, outcome from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'b-1 ', 'bolt-renamed.SLDPRT', 'Bolt', null, null, false, null, null, null, null)$$,
  $$select (select id from t where key = 'bolt'), 'reused'::text$$, 'the next import of that part number under another file name finds the same item');
select results_eq($$select outcome from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'B-2', 'bolt.SLDPRT', 'Bolt', null, null, false, null, null, null, null)$$,
  $$values ('created'::text)$$, 'a different part number with the same file name is a different part');
select is((select public.pdm_record_upload('c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', null, 'part', 'B-1', 'other.SLDPRT', 'Bolt', 'c1d00000-0000-4000-8000-000000000050', 'upload', null) is not null), true, 'an upload with the recorded part number succeeds');
select is((select count(*)::int from public.item_versions where job_file_id = 'c1d00000-0000-4000-8000-000000000050' and item_id = (select id from t where key = 'bolt')), 1, 'pdm_record_upload finds the item by its recorded part number');
-- An upload with another part number never lands on an item that learned a
-- different one, however its file is named (same check as the import).
select is((select count(*)::int from public.item_versions where item_id = (select id from t where key = 'bolt')), 2, 'bolt has two versions before the upload');
insert into t values ('b9v', public.pdm_record_upload('c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', null, 'part', 'B-9', 'bolt.SLDPRT', 'Bolt', 'c1d00000-0000-4000-8000-000000000050', 'upload', null));
insert into t select 'b9', item_id from public.item_versions where id = (select id from t where key = 'b9v');
select isnt((select id from t where key = 'b9'), (select id from t where key = 'bolt'), 'an upload with part number B-9 does not become a version of the item that recorded B-1');
select results_eq($$select part_number, filename from public.items where id = (select id from t where key = 'b9')$$, $$values ('B-9'::text, 'bolt.SLDPRT'::text)$$, 'it gets an item of its own');
select is((select count(*)::int from public.item_versions where item_id = (select id from t where key = 'bolt')), 2, 'bolt''s version history is untouched');
-- Nor does a part number equal to that item's file-name identity: the item
-- learned B-1, so part number BOLT is a different part (as in the import).
select throws_ok($$select public.pdm_record_upload('c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', null, 'part', 'BOLT', 'bolt-plain.SLDPRT', 'Bolt', 'c1d00000-0000-4000-8000-000000000050', 'upload', null)$$,
  'P0001', 'pdm_identity_conflict', 'an upload whose part number is the file-name identity of an item that recorded another part number is a conflict');
select is((select count(*)::int from public.item_versions where item_id = (select id from t where key = 'bolt')), 2, 'and bolt gets no version from it');
-- A part-number-less upload matches any project item with its file name (as the import does) ...
insert into t values ('y9v', public.pdm_record_upload('c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', null, 'part', null, 'y9.SLDPRT', 'Y9', 'c1d00000-0000-4000-8000-000000000050', 'upload', null));
select is((select item_id from public.item_versions where id = (select id from t where key = 'y9v')),
  'c1d00000-0000-4000-8000-000000000063'::uuid, 'an upload without a part number matches the part-numbered item with that file name');
-- ... of its own kind only: a plain part upload never becomes a version of a numbered assembly.
insert into public.items (id, organization_id, project_id, kind, part_number, filename, display_name)
values ('c1d00000-0000-4000-8000-000000000075', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', 'assembly', 'A-7', 'frame7.SLDASM', 'A-7');
insert into t values ('frame7v', public.pdm_record_upload('c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', null, 'part', null, 'frame7.SLDPRT', 'Frame7', 'c1d00000-0000-4000-8000-000000000050', 'upload', null));
select results_eq($$select item.kind, item.id <> 'c1d00000-0000-4000-8000-000000000075' from public.items item join public.item_versions v on v.item_id = item.id where v.id = (select id from t where key = 'frame7v')$$,
  $$values ('part'::text, true)$$, 'a part upload named like a numbered assembly gets a part item of its own');
select is((select count(*)::int from public.item_versions where item_id = 'c1d00000-0000-4000-8000-000000000075'), 0, 'the assembly gets no version from it');
-- ... and several such items are a conflict, never a guess.
insert into t values ('bolt2v', public.pdm_record_upload('c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', null, 'part', null, 'bolt.SLDPRT', 'Bolt', 'c1d00000-0000-4000-8000-000000000050', 'upload', null));
-- (Rows made in one transaction share created_at, so which of them is
-- oldest is decided by id here; the test only pins that one takes the file.)
select is((select count(*)::int from public.items item join public.item_versions v on v.item_id = item.id
  where v.id = (select id from t where key = 'bolt2v') and item.filename = 'bolt.SLDPRT' and item.project_id = 'c1d00000-0000-4000-8000-000000000030'), 1,
  'an upload without a part number whose file name several items share goes to one of them');
select is((select count(*)::int from public.pdm_item_duplicates where match_kind = 'file_name' and source = 'upload'
  and item_version_id = (select id from t where key = 'bolt2v')), 2, 'the other items with that file name are recorded as possible duplicates');
-- A file-name-only item matched by an upload that carries a part number learns it.
insert into t select 'washer', item_id from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', null, 'washer.SLDPRT', 'Washer', null, null, false, null, null, null, null);
insert into t values ('w1v', public.pdm_record_upload('c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', null, 'part', 'W-1', 'washer.SLDPRT', 'Washer', 'c1d00000-0000-4000-8000-000000000050', 'upload', null));
select is((select item_id from public.item_versions where id = (select id from t where key = 'w1v')),
  (select id from t where key = 'washer'), 'an upload with a part number reuses the file-name-only item');
select is((select recorded_part_number from public.items where id = (select id from t where key = 'washer')), 'W-1', 'and the item records that part number');

-- A file named like another item's part number is a conflict, not a raw unique-key error.
select lives_ok($$select * from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'X-200', 'plate.SLDPRT', 'Plate', null, null, false, null, null, null, null)$$, 'an item with part number X-200');
select throws_ok($$select * from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', null, 'x-200.SLDPRT', 'X', null, null, false, null, null, null, null)$$,
  'P0001', 'pdm_identity_conflict', 'a file-name-only file whose name is another item''s part number is a conflict');

-- Member files: content-addressed paths under the job, derived from the package, idempotent.
insert into t values ('member', public.cad_import_add_member_file((select id from t where key = 'import'), 1,
  'c1d00000-0000-4000-8000-000000000020/cad-imports/' || (select id from t where key = 'import') || '/' || repeat('7', 64) || '/gusset.SLDPRT',
  'gusset.SLDPRT', repeat('7', 64), 1234));
select results_eq($$select derived_from_job_file_id, file_kind::text, normalized_name, content_sha256, storage_bucket from public.job_files where id = (select id from t where key = 'member')$$,
  $$values ('c1d00000-0000-4000-8000-000000000040'::uuid, 'cad'::text, 'dolly.zip'::text, repeat('7', 64), 'job-files'::text)$$,
  'a member file is a cad job file derived from the package, under the package''s normalized name');
select is(public.cad_import_add_member_file((select id from t where key = 'import'), 1,
  'c1d00000-0000-4000-8000-000000000020/cad-imports/' || (select id from t where key = 'import') || '/' || repeat('7', 64) || '/gusset.SLDPRT',
  'gusset.SLDPRT', repeat('7', 64), 1234), (select id from t where key = 'member'), 'registering the same member again returns the same row');
select is((select count(*)::int from public.native_cad_conversions where source_job_file_id = (select id from t where key = 'member')), 0,
  'a member file does not queue a native conversion');
select throws_ok($$select public.cad_import_add_member_file((select id from t where key = 'import'), 1,
  'c1d00000-0000-4000-8000-000000000021/cad-imports/' || (select id from t where key = 'import') || '/' || repeat('7', 64) || '/gusset.SLDPRT',
  'gusset.SLDPRT', repeat('7', 64), 1234)$$, 'P0001', 'cad_import_member_file', 'a path under another job is refused');
select throws_ok($$select public.cad_import_add_member_file((select id from t where key = 'import'), 1,
  'c1d00000-0000-4000-8000-000000000020/cad-imports/' || (select id from t where key = 'import') || '/' || repeat('8', 64) || '/gusset.SLDPRT',
  'gusset.SLDPRT', repeat('7', 64), 1234)$$, 'P0001', 'cad_import_member_file', 'a path whose hash segment is not the content hash is refused');
select throws_ok($$select public.cad_import_add_member_file((select id from t where key = 'import'), 1,
  'c1d00000-0000-4000-8000-000000000020/cad-imports/' || (select id from t where key = 'import') || '/' || repeat('7', 64) || '/../x.SLDPRT',
  'x.SLDPRT', repeat('7', 64), 1234)$$, 'P0001', 'cad_import_member_file', 'a path with .. is refused');
select throws_ok($$select public.cad_import_add_member_file((select id from t where key = 'import'), 1,
  'c1d00000-0000-4000-8000-000000000020/cad-imports/' || (select id from t where key = 'import') || '/' || repeat('6', 64) || '/a.SLDPRT',
  'a/b.SLDPRT', repeat('6', 64), 1234)$$, 'P0001', 'cad_import_member_file', 'an original name with a path separator is refused');
select throws_ok($$select public.cad_import_add_member_file((select id from t where key = 'import'), 1,
  'c1d00000-0000-4000-8000-000000000020/cad-imports/' || (select id from t where key = 'import') || '/' || repeat('7', 64) || '/gusset.SLDPRT',
  'gusset.SLDPRT', repeat('5', 64), 1234)$$, 'P0001', 'cad_import_member_file', 'the same path with a different hash is refused');
select throws_ok($$select public.cad_import_add_member_file((select id from t where key = 'import'), 2,
  'c1d00000-0000-4000-8000-000000000020/cad-imports/' || (select id from t where key = 'import') || '/' || repeat('6', 64) || '/a.SLDPRT',
  'a.SLDPRT', repeat('6', 64), 1234)$$, 'P0001', 'cad_import_stale_attempt', 'a stale attempt cannot add member files');
select results_eq($$select outcome from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', null, 'gusset.SLDPRT', 'Gusset', (select id from t where key = 'member'), repeat('7', 64), false, null, null, null, null)$$,
  $$values ('created'::text)$$, 'a member file can back an item version');

select ok(not has_function_privilege('authenticated', 'public.cad_import_add_member_file(uuid, integer, text, text, text, bigint)', 'execute')
  and not has_function_privilege('anon', 'public.cad_import_add_member_file(uuid, integer, text, text, text, bigint)', 'execute'),
  'only the service role can add member files');

-- Finish.
select throws_ok($$select public.cad_import_finish((select id from t where key = 'import'), 1, 'done', null, null, null, null)$$, 'P0001', 'cad_import_status', 'unknown final status is refused');
select throws_ok($$select public.cad_import_finish((select id from t where key = 'import'), 1, 'succeeded', (select id from public.item_versions where item_id = 'c1d00000-0000-4000-8000-000000000060' limit 1), null, null, null)$$,
  'P0001', 'cad_import_root_scope', 'the import root must be in the import''s scope');
select lives_ok($$select public.cad_import_finish((select id from t where key = 'import'), 1, 'succeeded', (select id from t where key = 'dolly2'), 'Weldment', '{"missing":[],"suppressed":["Rivet-3"],"suggestions":[]}'::jsonb, null)$$, 'the worker closes the import with the version write_bom returned');
select results_eq($$select status, parts_done, completed_at is not null, root_item_version_id from public.cad_imports where id = (select id from t where key = 'import')$$,
  $$select 'succeeded'::text, 6, true, (select id from t where key = 'dolly2')$$, 'the import is closed with that root and progress');
select is((select sum(quantity)::int from public.assembly_bom_lines where assembly_item_version_id = (select id from t where key = 'dolly')), 13, 'the original version still holds its original BOM');
select throws_ok($$select public.cad_import_finish((select id from t where key = 'import'), 1, 'failed', null, null, null, 'x')$$, 'P0001', 'cad_import_not_open', 'a closed import cannot be finished again');
select throws_ok($$select * from public.cad_import_resolve_item((select id from t where key = 'import'), 1, 'part', 'Z', 'z.sldprt', 'Z', null, null, false, null, null, null, null)$$, 'P0001', 'cad_import_not_open', 'a closed import takes no more items');
insert into t values ('cart', public.cad_import_request('c1d00000-0000-4000-8000-000000000049', 'step_assembly'));
select throws_ok($$select public.cad_import_request('c1d00000-0000-4000-8000-000000000049', 'packgo_zip')$$, 'P0001', 'cad_import_file_kind', 'the file kind is checked on a repeat request');
select throws_ok($$select public.cad_import_finish((select id from t where key = 'cart'), 1, 'succeeded', null, null, null, null)$$,
  'P0001', 'cad_import_not_running', 'a queued attempt cannot succeed');
select throws_ok($$select public.cad_import_finish((select id from t where key = 'cart'), 1, 'partial', null, null, null, null)$$,
  'P0001', 'cad_import_not_running', 'nor partly succeed');
select lives_ok($$select public.cad_import_finish((select id from t where key = 'cart'), 1, 'failed', null, null, null, 'worker crashed')$$, 'an import can fail before it starts');
select is(public.cad_import_request('c1d00000-0000-4000-8000-000000000049', 'step_assembly'), (select id from t where key = 'cart'), 'requesting a failed import again returns the same import');
select results_eq($$select status, error, completed_at from public.cad_imports where id = (select id from t where key = 'cart')$$,
  $$values ('queued'::text, null::text, null::timestamptz)$$, 'a failed import is queued again');
select is((select count(*)::int from public.work_queue where task_type::text = 'cad_package_import' and payload ->> 'cad_import_id' = (select id::text from t where key = 'cart')), 2, 'the retry queues a new task');
select is(public.cad_import_request('c1d00000-0000-4000-8000-000000000049', 'step_assembly'), (select id from t where key = 'cart'), 'a queued import is returned as is');
select is((select count(*)::int from public.work_queue where task_type::text = 'cad_package_import' and payload ->> 'cad_import_id' = (select id::text from t where key = 'cart')), 2, 'no extra task for a queued import');

-- Attempts: a retry is a new attempt; the old attempt's queued task is
-- cancelled and its worker is fenced out of every worker function.
select is((select status::text from public.work_queue where task_type::text = 'cad_package_import' and payload ->> 'cad_import_id' = (select id::text from t where key = 'cart') and (payload ->> 'attempt')::int = 1), 'cancelled', 'the retry cancels the first attempt''s queued task');
select is((select count(*)::int from public.work_queue where task_type::text = 'cad_package_import' and payload ->> 'cad_import_id' = (select id::text from t where key = 'cart') and status::text = 'queued' and (payload ->> 'attempt')::int = 2), 1, 'one queued task for attempt 2');
select is((select attempt from public.cad_imports where id = (select id from t where key = 'cart')), 2, 'the import is on attempt 2');
select throws_ok($$select public.cad_import_progress((select id from t where key = 'cart'), 1, 3, 0)$$, 'P0001', 'cad_import_stale_attempt', 'a worker of the old attempt cannot report progress');
select lives_ok($$select public.cad_import_progress((select id from t where key = 'cart'), 2, 3, 2)$$, 'the current attempt runs');
select throws_ok($$select * from public.cad_import_resolve_item((select id from t where key = 'cart'), 1, 'part', 'Z-1', 'z1.sldprt', 'Z', null, null, false, null, null, null, null)$$, 'P0001', 'cad_import_stale_attempt', 'a worker of the old attempt cannot resolve items');
select throws_ok($$select * from public.cad_import_write_bom((select id from t where key = 'cart'), 1, (select id from t where key = 'dolly'), '[]'::jsonb)$$, 'P0001', 'cad_import_stale_attempt', 'a worker of the old attempt cannot write BOM lines');
select throws_ok($$select public.cad_import_finish((select id from t where key = 'cart'), 1, 'failed', null, null, null, 'old')$$, 'P0001', 'cad_import_stale_attempt', 'a worker of the old attempt cannot close the import');
select throws_ok($$select public.cad_import_progress((select id from t where key = 'cart'), 3, 3, 0)$$, 'P0001', 'cad_import_stale_attempt', 'a future attempt number is refused too');
select lives_ok($$select public.cad_import_progress((select id from t where key = 'cart'), 2, 3, 1)$$, 'progress lower than before is accepted');
select is((select parts_done from public.cad_imports where id = (select id from t where key = 'cart')), 2, 'but progress never goes backwards');
insert into t select 'cartroot', item_version_id from public.cad_import_resolve_item((select id from t where key = 'cart'), 2, 'part', null, 'Cart.step', 'Cart', 'c1d00000-0000-4000-8000-000000000049', repeat('9', 64), false, null, null, null, null);
select throws_ok($$select public.cad_import_finish((select id from t where key = 'cart'), 2, 'partial', (select id from t where key = 'dolly'), 'Default', '{}'::jsonb, null)$$,
  'P0001', 'cad_import_root_scope', 'a root from another job''s scope is refused');
select lives_ok($$select public.cad_import_finish((select id from t where key = 'cart'), 2, 'partial', (select id from t where key = 'cartroot'), 'Default', '{"missing":["a.sldprt"]}'::jsonb, null)$$, 'attempt 2 ends partial');

-- A partial import is retried with its run state cleared.
select is(public.cad_import_request('c1d00000-0000-4000-8000-000000000049', 'step_assembly'), (select id from t where key = 'cart'), 'requesting a partial import again returns the same import');
select results_eq($$select status, attempt, root_item_version_id, configuration_name, parts_total, parts_done, report, completed_at from public.cad_imports where id = (select id from t where key = 'cart')$$,
  $$values ('queued'::text, 3, null::uuid, null::text, 0, 0, '{}'::jsonb, null::timestamptz)$$, 'the retry clears root, configuration, counts and report');
select is((select count(*)::int from public.work_queue where task_type::text = 'cad_package_import' and payload ->> 'cad_import_id' = (select id::text from t where key = 'cart') and status::text = 'queued'), 1, 'only the newest attempt has a queued task');

-- An import left running by a worker that stopped is recovered after an hour; a live one is not.
select lives_ok($$select public.cad_import_progress((select id from t where key = 'cart'), 3, 4, 1)$$, 'attempt 3 runs');
select is(public.cad_import_request('c1d00000-0000-4000-8000-000000000049', 'step_assembly'), (select id from t where key = 'cart'), 'a running import is returned as is');
select is((select attempt from public.cad_imports where id = (select id from t where key = 'cart')), 3, 'a recently active running import is not retried');
reset role;
alter table public.cad_imports disable trigger touch_cad_imports_updated_at;
update public.cad_imports set updated_at = timezone('utc', now()) - interval '2 hours' where id = (select id from t where key = 'cart');
alter table public.cad_imports enable trigger touch_cad_imports_updated_at;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(public.cad_import_request('c1d00000-0000-4000-8000-000000000049', 'step_assembly'), (select id from t where key = 'cart'), 'a stalled running import is requested again');
select results_eq($$select status, attempt from public.cad_imports where id = (select id from t where key = 'cart')$$, $$values ('queued'::text, 4)$$, 'a stalled running import becomes a new attempt');
select throws_ok($$select public.cad_import_progress((select id from t where key = 'cart'), 3, 4, 2)$$, 'P0001', 'cad_import_stale_attempt', 'the stalled worker is fenced out');
-- A queued import whose task never closed it (its retries ran out) is recovered the same way.
select is(public.cad_import_request('c1d00000-0000-4000-8000-000000000049', 'step_assembly'), (select id from t where key = 'cart'), 'a recent queued import is returned as is');
select is((select attempt from public.cad_imports where id = (select id from t where key = 'cart')), 4, 'a recently queued import is not retried');
reset role;
alter table public.cad_imports disable trigger touch_cad_imports_updated_at;
update public.cad_imports set updated_at = timezone('utc', now()) - interval '2 hours' where id = (select id from t where key = 'cart');
alter table public.cad_imports enable trigger touch_cad_imports_updated_at;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(public.cad_import_request('c1d00000-0000-4000-8000-000000000049', 'step_assembly'), (select id from t where key = 'cart'), 'a stale queued import is requested again');
select results_eq($$select status, attempt from public.cad_imports where id = (select id from t where key = 'cart')$$, $$values ('queued'::text, 5)$$, 'a stale queued import becomes a new attempt');

-- A report too large to keep does not leave the import running.
select lives_ok($$select public.cad_import_finish((select id from t where key = 'cart'), 5, 'failed', null, null,
  jsonb_build_object('blob', (select string_agg(md5(i::text), '') from generate_series(1, 40000) i)), 'too big')$$, 'an oversized report still closes the import');
select results_eq($$select status, report ->> 'truncated' from public.cad_imports where id = (select id from t where key = 'cart')$$, $$values ('failed'::text, 'true'::text)$$, 'the oversized report is replaced by a marker');
reset role;

-- Plain uploads follow the same duplicate rule as imports, as their caller.
insert into public.items (id, organization_id, project_id, kind, part_number, filename, display_name)
values ('c1d00000-0000-4000-8000-000000000067', 'c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000031', 'part', 'U-7', 'u7.SLDPRT', 'U-7');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c1d00000-0000-4000-8000-000000000001","role":"authenticated"}', true);
insert into t values ('u7v', public.pdm_record_upload('c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000030', null, 'part', 'U-7', 'u7.SLDPRT', 'U-7', 'c1d00000-0000-4000-8000-000000000050', 'upload', null));
select results_eq($$select item.project_id, item.part_number from public.items item join public.item_versions v on v.item_id = item.id where v.id = (select id from t where key = 'u7v')$$,
  $$values ('c1d00000-0000-4000-8000-000000000030'::uuid, 'U-7'::text)$$, 'an upload whose part number another project holds is saved in its own project');
select results_eq($$select candidate_item_id, match_kind, source, created_by from public.pdm_item_duplicates where item_version_id = (select id from t where key = 'u7v')$$,
  $$values ('c1d00000-0000-4000-8000-000000000067'::uuid, 'part_number'::text, 'upload'::text, 'c1d00000-0000-4000-8000-000000000001'::uuid)$$, 'and the other project''s item is recorded by the uploading editor');
select throws_ok($$insert into public.pdm_item_duplicates (organization_id, item_id, candidate_item_id, match_kind, source, cad_import_id)
  values ('c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000062', 'c1d00000-0000-4000-8000-000000000063', 'file_name', 'cad_import', (select id from public.cad_imports limit 1))$$,
  '42501', null, 'an editor cannot record import pairs directly');
select throws_ok($$update public.pdm_item_duplicates set resolution = 'same_item', resolved_at = now()$$, '42501', null, 'an editor cannot resolve pairs yet');
reset role;
select is((select count(*)::int from public.pdm_item_duplicates where item_id = 'c1d00000-0000-4000-8000-000000000067' or candidate_item_id = 'c1d00000-0000-4000-8000-000000000067'), 1, 'one pair for U-7');
-- A pair an editor records directly names themselves and a version of the saved item.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c1d00000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok($$insert into public.pdm_item_duplicates (organization_id, item_id, candidate_item_id, match_kind, source, created_by)
  select 'c1d00000-0000-4000-8000-000000000010', v.item_id, 'c1d00000-0000-4000-8000-000000000067', 'geometry', 'upload', 'c1d00000-0000-4000-8000-000000000002'
  from public.item_versions v where v.id = (select id from t where key = 'u7v')$$,
  '42501', null, 'an editor cannot record a pair in another user''s name');
select throws_ok($$insert into public.pdm_item_duplicates (organization_id, item_id, candidate_item_id, match_kind, source, item_version_id)
  select 'c1d00000-0000-4000-8000-000000000010', v.item_id, 'c1d00000-0000-4000-8000-000000000067', 'geometry', 'upload',
    (select other.id from public.item_versions other where other.item_id <> v.item_id limit 1)
  from public.item_versions v where v.id = (select id from t where key = 'u7v')$$,
  '42501', null, 'an editor cannot tie a pair to another item''s version');
select lives_ok($$insert into public.pdm_item_duplicates (organization_id, item_id, candidate_item_id, match_kind, source, item_version_id, created_by)
  select 'c1d00000-0000-4000-8000-000000000010', v.item_id, 'c1d00000-0000-4000-8000-000000000067', 'geometry', 'upload', v.id, 'c1d00000-0000-4000-8000-000000000001'
  from public.item_versions v where v.id = (select id from t where key = 'u7v')$$,
  'an editor can record a pair in their own name for the saved version');
reset role;

-- Access ----------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c1d00000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select count(*)::int from public.cad_imports), 2, 'the editor reads the imports of their jobs');
reset role;

-- deny: anon public.cad_imports
set local role anon;
select throws_ok('select * from public.cad_imports', '42501', null, 'anonymous cannot read imports');
select throws_ok($$select public.cad_import_request('c1d00000-0000-4000-8000-000000000040', 'packgo_zip')$$, '42501', null, 'anonymous cannot request imports');
reset role;

-- deny: other_user public.cad_imports
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c1d00000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is((select count(*)::int from public.cad_imports), 0, 'a user of another organization sees no imports');
reset role;

-- deny: role_boundary public.cad_imports
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c1d00000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok($$insert into public.cad_imports (organization_id, job_id, source_job_file_id, source_kind) values ('c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000020', 'c1d00000-0000-4000-8000-000000000041', 'packgo_zip')$$,
  '42501', null, 'authenticated cannot write imports directly');
select throws_ok($$update public.cad_imports set status = 'succeeded'$$, '42501', null, 'authenticated cannot update imports');
select throws_ok($$select public.cad_import_finish((select id from public.cad_imports limit 1), 1, 'failed', null, null, null, null)$$, '42501', null, 'authenticated cannot finish imports');
select throws_ok($$select * from public.cad_import_resolve_item((select id from public.cad_imports limit 1), 1, 'part', 'Z', 'z.sldprt', 'Z', null, null, false, null, null, null, null)$$, '42501', null, 'authenticated cannot resolve items');
select throws_ok($$select * from public.cad_import_write_bom((select id from public.cad_imports limit 1), 1, (select id from t where key = 'dolly'), '[]'::jsonb)$$, '42501', null, 'authenticated cannot write BOM lines through the worker function');
reset role;
-- end deny

-- deny: anon public.pdm_item_duplicates
set local role anon;
select throws_ok('select * from public.pdm_item_duplicates', '42501', null, 'anonymous cannot read possible duplicates');
reset role;
-- end deny

-- deny: other_user public.pdm_item_duplicates
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c1d00000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is((select count(*)::int from public.pdm_item_duplicates), 0, 'a user of another organization sees no possible duplicates');
select throws_ok($$insert into public.pdm_item_duplicates (organization_id, item_id, candidate_item_id, match_kind, source)
  values ('c1d00000-0000-4000-8000-000000000010', 'c1d00000-0000-4000-8000-000000000062', 'c1d00000-0000-4000-8000-000000000063', 'file_name', 'upload')$$,
  '42501', null, 'a user of another organization cannot record pairs');
reset role;
-- end deny

-- deny: role_boundary public.pdm_item_duplicates
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c1d00000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok($$delete from public.pdm_item_duplicates$$, '42501', null, 'authenticated cannot delete pairs');
select throws_ok($$update public.pdm_item_duplicates set resolved_at = now(), resolution = 'different_items'$$, '42501', null, 'authenticated cannot update pairs');
reset role;
-- end deny

select * from finish();
rollback;
