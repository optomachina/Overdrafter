-- Rollback for 20261207083000_custom_or_cots_selection.sql.
-- Restores the August 15 confirmation-required, get-scope and batch-request
-- bodies (no COTS gate). Drop the new column, RPC, helper, triggers, and trigger function.

drop trigger if exists refuse_cots_fabrication_quote on private.xometry_beta_dispatch_permits;
drop trigger if exists refuse_cots_fabrication_quote on public.quote_requests;
drop function if exists private.refuse_cots_fabrication_quote();

create or replace function public.api_get_xometry_beta_dispatch_scope(
  p_job_id uuid,
  p_declared_model_units text
)
returns jsonb
language sql
security definer
set search_path = pg_catalog
as $$
  select private.resolve_xometry_beta_dispatch_scope(
    p_job_id,
    p_declared_model_units
  );
$$;

revoke all on function public.api_get_xometry_beta_dispatch_scope(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.api_get_xometry_beta_dispatch_scope(uuid, text)
  to authenticated;

create or replace function public.api_request_quotes(
  p_job_ids uuid[],
  p_force_retry boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_job_id uuid;
  v_results jsonb := '[]'::jsonb;
begin
  perform public.require_verified_auth();
  -- Each accepted batch item returns dispatch_confirmation_required through the shared gate.
  if pg_catalog.cardinality(coalesce(p_job_ids, '{}'::uuid[])) > 100 then
    raise exception 'At most 100 quote requests may be submitted at once.';
  end if;
  foreach v_job_id in array coalesce(p_job_ids, '{}'::uuid[])
  loop
    v_results := v_results || pg_catalog.jsonb_build_array(
      private.xometry_beta_confirmation_required(v_job_id)
    );
  end loop;
  return v_results;
end;
$$;

revoke all on function public.api_request_quotes(uuid[], boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.api_request_quotes(uuid[], boolean)
  to authenticated;

create or replace function private.xometry_beta_confirmation_required(p_job_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  perform public.require_verified_auth();
  if not public.user_can_edit_job(p_job_id) then
    raise exception 'You do not have permission to request quotes for job %.', p_job_id;
  end if;
  return pg_catalog.jsonb_build_object(
    'jobId', p_job_id,
    'accepted', false,
    'created', false,
    'deduplicated', false,
    'status', 'not_requested',
    'quoteRequestId', null,
    'quoteRunId', null,
    'serviceRequestLineItemId', null,
    'reasonCode', 'dispatch_confirmation_required',
    'reason', 'Review and confirm the exact Founding Beta Xometry disclosure before dispatch.',
    'requestedVendors', pg_catalog.jsonb_build_array(),
    'laneEligibility', pg_catalog.jsonb_build_array(),
    'quoteMode', 'automatic'
  );
end;
$$;

revoke all on function private.xometry_beta_confirmation_required(uuid)
  from public, anon, authenticated, service_role;

drop function if exists public.api_set_custom_or_cots(text, uuid, uuid);
drop function if exists private.job_is_marked_cots(uuid);

alter table public.jobs drop constraint if exists jobs_custom_or_cots_override_check;
alter table public.jobs drop column if exists custom_or_cots_override;
alter table public.items drop constraint if exists items_custom_or_cots_override_check;
alter table public.items drop column if exists custom_or_cots_override;
