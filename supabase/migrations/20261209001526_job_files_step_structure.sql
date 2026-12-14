-- Plain STEP uploads that are assemblies list under Assemblies even when the CAD
-- package import flag is off.
--
-- job_files.step_structure records what a statement-level scan (no geometry) of an uploaded STEP file
-- found: 'assembly' (more than one component, or an assembly root) or 'part'. It is a
-- display hint only: a finished CAD import (cad_imports) still decides first, and the
-- .sldasm/.asm file extension still decides last. Null means not scanned (every row
-- that exists today, every non-STEP file).
--
-- Additive only: a nullable column with no default (no table rewrite) and one new
-- RPC. The browser already streams the file to hash it; it scans the same bytes for
-- assembly usages (no tessellation) and records the answer once through
-- api_record_step_structure. The RPC writes a null column only, so a recorded value is
-- never rewritten, and a repeat call is a no-op.
--
-- Rollback: supabase/rollbacks/20261209001526_job_files_step_structure.rollback.sql.

alter table public.job_files
  add column if not exists step_structure text
    constraint job_files_step_structure_check
    check (step_structure is null or step_structure in ('assembly', 'part'));

comment on column public.job_files.step_structure is
  'Statement-level scan (no geometry) of an uploaded STEP file: assembly (several components or an assembly root) or part. Null when not scanned. Display hint only; a finished CAD import decides first and a native assembly file extension last.';

create or replace function public.api_record_step_structure(
  p_job_file_id uuid,
  p_structure text
)
returns text
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_file public.job_files%rowtype;
begin
  perform public.require_verified_auth();

  if p_structure is null or p_structure not in ('assembly', 'part') then
    raise exception 'invalid_step_structure' using errcode = 'P0001';
  end if;

  select file.* into v_file from public.job_files file where file.id = p_job_file_id;
  if v_file.id is null or not public.user_can_edit_job(v_file.job_id) then
    raise exception 'You do not have permission to edit this file.';
  end if;
  if v_file.file_kind <> 'cad' or v_file.original_name !~* '\.(step|stp)$' then
    raise exception 'step_structure_requires_step_file' using errcode = 'P0001';
  end if;

  update public.job_files
  set step_structure = p_structure
  where id = v_file.id
    and step_structure is null;

  return coalesce(
    (select file.step_structure from public.job_files file where file.id = v_file.id),
    p_structure
  );
end;
$$;

revoke all on function public.api_record_step_structure(uuid, text)
  from public, anon, service_role;
grant execute on function public.api_record_step_structure(uuid, text)
  to authenticated;
