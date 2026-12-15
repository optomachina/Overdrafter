-- Do not apply to production without a verified backup and an explicit go.
alter table public.items drop constraint if exists items_custom_or_cots_override_check;
alter table public.items add constraint items_custom_or_cots_override_check check (custom_or_cots_override is null or custom_or_cots_override in ('custom', 'cots', 'reference'));
alter table public.jobs drop constraint if exists jobs_custom_or_cots_override_check;
alter table public.jobs add constraint jobs_custom_or_cots_override_check check (custom_or_cots_override is null or custom_or_cots_override in ('custom', 'cots', 'reference'));


comment on column public.items.custom_or_cots_override is
  'User-selected Custom, COTS or Reference. When set, wins over is_purchased and survives re-imports.';
comment on column public.jobs.custom_or_cots_override is
  'User-selected Custom, COTS or Reference for a plain-upload part. Null means Custom. COTS and Reference jobs are not sent for fabrication quotes.';

create or replace function private.job_is_marked_reference(p_job_id uuid)
returns boolean language sql stable security definer set search_path = pg_catalog
as $$ select exists (select 1 from public.jobs where id = p_job_id and custom_or_cots_override = 'reference'); $$;
revoke all on function private.job_is_marked_reference(uuid) from public, anon, authenticated, service_role;

create or replace function public.api_set_custom_or_cots(
  p_selection text,
  p_item_id uuid default null,
  p_job_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_item public.items%rowtype;
  v_job public.jobs%rowtype;
  v_rows integer;
begin
  perform public.require_verified_auth();

  if p_selection is null or p_selection not in ('custom', 'cots', 'reference') then
    raise exception 'invalid_custom_or_cots' using errcode = 'P0001';
  end if;
  if (p_item_id is null) = (p_job_id is null) then
    raise exception 'custom_or_cots_target_required' using errcode = 'P0001';
  end if;

  if p_item_id is not null then
    select item.* into v_item from public.items item where item.id = p_item_id;
    if v_item.id is null or not public.pdm_item_editable(v_item.organization_id, v_item.project_id, v_item.job_id) then
      raise exception 'You do not have permission to edit this part.';
    end if;
    update public.items
    set custom_or_cots_override = p_selection
    where id = v_item.id
      and custom_or_cots_override is distinct from p_selection;
    get diagnostics v_rows = row_count;
    if v_rows > 0 then
      perform public.log_audit_event(
        v_item.organization_id,
        'client.part_custom_or_cots_set',
        pg_catalog.jsonb_build_object('itemId', v_item.id, 'selection', p_selection),
        v_item.job_id,
        null
      );
    end if;
    return pg_catalog.jsonb_build_object('itemId', v_item.id, 'selection', p_selection);
  end if;

  if not public.user_can_edit_job(p_job_id) then
    raise exception 'You do not have permission to edit job %.', p_job_id;
  end if;
  select job.* into v_job from public.jobs job where job.id = p_job_id;
  if v_job.id is null then
    raise exception 'Job % not found.', p_job_id;
  end if;
  update public.jobs
  set custom_or_cots_override = p_selection
  where id = v_job.id
    and custom_or_cots_override is distinct from p_selection;
  get diagnostics v_rows = row_count;
  if v_rows > 0 then
    perform public.log_audit_event(
      v_job.organization_id,
      'client.part_custom_or_cots_set',
      pg_catalog.jsonb_build_object('jobId', v_job.id, 'selection', p_selection),
      v_job.id,
      null
    );
  end if;
  return pg_catalog.jsonb_build_object('jobId', v_job.id, 'selection', p_selection);
end;
$$;

revoke all on function public.api_set_custom_or_cots(text, uuid, uuid)
  from public, anon, service_role;
grant execute on function public.api_set_custom_or_cots(text, uuid, uuid)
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
  if private.job_is_marked_reference(p_job_id) then
    raise exception 'reference_parts_are_not_quoted' using errcode = 'P0001';
  end if;
  if private.job_is_marked_cots(p_job_id) then
    raise exception 'cots_parts_are_not_quoted' using errcode = 'P0001';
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

create or replace function public.api_get_xometry_beta_dispatch_scope(
  p_job_id uuid,
  p_declared_model_units text
)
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
  if private.job_is_marked_reference(p_job_id) then
    raise exception 'reference_parts_are_not_quoted' using errcode = 'P0001';
  end if;
  if private.job_is_marked_cots(p_job_id) then
    raise exception 'cots_parts_are_not_quoted' using errcode = 'P0001';
  end if;
  return private.resolve_xometry_beta_dispatch_scope(
    p_job_id,
    p_declared_model_units
  );
end;
$$;

revoke all on function public.api_get_xometry_beta_dispatch_scope(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.api_get_xometry_beta_dispatch_scope(uuid, text)
  to authenticated;

create or replace function private.refuse_cots_fabrication_quote()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if private.job_is_marked_reference(new.job_id) then
    raise exception 'reference_parts_are_not_quoted' using errcode = 'P0001';
  end if;
  if private.job_is_marked_cots(new.job_id) then
    raise exception 'cots_parts_are_not_quoted' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function private.refuse_cots_fabrication_quote()
  from public, anon, authenticated, service_role;

drop trigger if exists refuse_cots_fabrication_quote on public.quote_requests;
create trigger refuse_cots_fabrication_quote
  before insert on public.quote_requests
  for each row execute function private.refuse_cots_fabrication_quote();

drop trigger if exists refuse_cots_fabrication_quote on private.xometry_beta_dispatch_permits;
create trigger refuse_cots_fabrication_quote
  before insert on private.xometry_beta_dispatch_permits
  for each row execute function private.refuse_cots_fabrication_quote();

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
    -- A COTS job gets its own not_requested entry so it does not abort the batch.
    -- A job the caller cannot edit still reaches the gate and raises as before.
    if public.user_can_edit_job(v_job_id) and private.job_is_marked_reference(v_job_id) then
      v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'jobId', v_job_id, 'accepted', false, 'created', false, 'deduplicated', false,
        'status', 'not_requested', 'reasonCode', 'reference_parts_are_not_quoted',
        'reason', 'This part is marked Reference and is not sent for fabrication quotes.',
        'quoteRequestId', null, 'quoteRunId', null, 'serviceRequestLineItemId', null,
        'requestedVendors', pg_catalog.jsonb_build_array(), 'laneEligibility', pg_catalog.jsonb_build_array(), 'quoteMode', 'automatic'
      ));
    elsif public.user_can_edit_job(v_job_id) and private.job_is_marked_cots(v_job_id) then
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'jobId', v_job_id,
          'accepted', false,
          'created', false,
          'deduplicated', false,
          'status', 'not_requested',
          'quoteRequestId', null,
          'quoteRunId', null,
          'serviceRequestLineItemId', null,
          'reasonCode', 'cots_parts_are_not_quoted',
          'reason', 'This part is marked COTS and is not sent for fabrication quotes.',
          'requestedVendors', pg_catalog.jsonb_build_array(),
          'laneEligibility', pg_catalog.jsonb_build_array(),
          'quoteMode', 'automatic'
        )
      );
    else
      v_results := v_results || pg_catalog.jsonb_build_array(
        private.xometry_beta_confirmation_required(v_job_id)
      );
    end if;
  end loop;
  return v_results;
end;
$$;

revoke all on function public.api_request_quotes(uuid[], boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.api_request_quotes(uuid[], boolean)
  to authenticated;
