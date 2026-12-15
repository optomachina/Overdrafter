-- Rollback for 20261209001526_job_files_step_structure.sql.
-- Drops the RPC and the column. The column is a display hint only; dropping it sends
-- plain STEP uploads back to the file-extension fallback. No other data changes.
drop function if exists public.api_record_step_structure(uuid, text);
alter table public.job_files drop column if exists step_structure;
