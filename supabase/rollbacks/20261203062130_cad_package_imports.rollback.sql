-- Rollback for 20261203062130_cad_package_imports.sql.
-- Drops the import functions and table and the added columns. Item, version and
-- BOM rows that an import created stay; only their purchase, configuration and
-- geometry-signature columns go. The queue_task_type value cad_package_import
-- stays (Postgres cannot drop an enum value); queued cad_package_import tasks,
-- if any, are cancelled so no worker picks them up.
set local lock_timeout = '5s';

update public.work_queue
set status = 'cancelled', last_error = 'cad_imports rolled back'
where task_type::text = 'cad_package_import' and status in ('queued', 'running');

drop function if exists public.cad_import_finish(uuid, integer, text, uuid, text, jsonb, text);
drop function if exists public.cad_import_write_bom(uuid, integer, uuid, jsonb);
drop function if exists public.cad_import_resolve_item(uuid, integer, text, text, text, text, uuid, text, boolean, text, text, jsonb, text);
drop function if exists public.cad_import_progress(uuid, integer, integer, integer);
drop function if exists public.cad_import_request(uuid, text);
drop table if exists public.cad_imports;
drop index if exists public.item_versions_geometry_signature_idx;
alter table public.item_versions
  drop constraint if exists item_versions_geometry_signature_check,
  drop constraint if exists item_versions_cad_configurations_check,
  drop column if exists geometry_signature,
  drop column if exists cad_configurations;
alter table public.items
  drop constraint if exists items_purchase_source_check,
  drop column if exists purchase_source,
  drop column if exists is_purchased;
