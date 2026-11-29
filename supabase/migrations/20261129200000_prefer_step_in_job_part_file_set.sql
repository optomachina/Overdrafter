-- Prefer a STEP file over a native CAD file for the same part stem.
--
-- job_part_file_set used to pick the newest CAD file per normalized name, so
-- uploading X.SLDPRT after X.STEP replaced the STEP: the part lost its 3D
-- preview and its STEP-only vendor eligibility. Upload order is fragile (the
-- attach-revision flow can demote the STEP), so the preference lives here.
--
-- Order per stem: .step/.stp first, then newest, then id. With no STEP for a
-- stem the result is unchanged. Drawings are unchanged.
--
-- Rollback: re-run the function body from
-- 20260308113000_fix_job_file_reconcile_and_add_org_blob_dedupe.sql.

create or replace function public.job_part_file_set(p_job_id uuid)
returns table (
  normalized_name text,
  cad_file_id uuid,
  drawing_file_id uuid
)
language sql
stable
set search_path = public
as $$
  with normalized_keys as (
    select distinct file.normalized_name
    from public.job_files file
    where file.job_id = p_job_id
      and file.file_kind in ('cad', 'drawing')
  ),
  preferred_cad as (
    select distinct on (file.normalized_name)
      file.normalized_name,
      file.id as cad_file_id
    from public.job_files file
    where file.job_id = p_job_id
      and file.file_kind = 'cad'
    order by
      file.normalized_name,
      (lower(file.original_name) ~ '\.(step|stp)$') desc,
      file.created_at desc,
      file.id desc
  ),
  latest_drawing as (
    select distinct on (file.normalized_name)
      file.normalized_name,
      file.id as drawing_file_id
    from public.job_files file
    where file.job_id = p_job_id
      and file.file_kind = 'drawing'
    order by file.normalized_name, file.created_at desc, file.id desc
  )
  select
    keyset.normalized_name,
    cad.cad_file_id,
    drawing.drawing_file_id
  from normalized_keys keyset
  left join preferred_cad cad
    on cad.normalized_name = keyset.normalized_name
  left join latest_drawing drawing
    on drawing.normalized_name = keyset.normalized_name;
$$;
