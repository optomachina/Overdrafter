import type { SupabaseClient } from "@supabase/supabase-js";
import type { VendorAdapter } from "./adapters/base.js";
import {
  findReviewedProviderDispatchEnvelope,
  fingerprintProviderDispatchEnvelope,
  parseProviderDispatchEnvelope,
  type ReviewedProviderDispatchEnvelope,
} from "./providerDispatchEnvelope.js";
import { XometryDispatchAuthorizationError } from "./xometryDispatchPreflight.js";
import type { VendorName, VendorQuoteAdapterInput, VendorQuoteAdapterOutput } from "./types.js";

export const BETA_EXTRA_VENDORS = ["sendcutsend", "oshcut", "rmfg"] as const;

/** A beta payload never falls through to a generic (commercial) permit. */
export function hasBetaDispatchBinding(payload: Record<string, unknown>): boolean {
  return Object.hasOwn(payload, "xometryBetaDispatchPermitId");
}

/** The live beta RPC remains the authority; this validates its exact adapter binding. */
export async function quoteWithBetaVendorDispatch(input: {
  supabase: SupabaseClient;
  task: { id: string; payload: Record<string, unknown> };
  vendorQuoteResultId: string;
  vendor: VendorName;
  workerName: string;
  claimedAt: string;
  scopeSnapshot: Record<string, unknown>;
  adapter: Pick<VendorAdapter, "quote">;
  quoteInput: VendorQuoteAdapterInput;
  /** Test seam only; routing always uses the code-reviewed list. */
  reviewedEnvelopes?: readonly ReviewedProviderDispatchEnvelope[];
}): Promise<VendorQuoteAdapterOutput> {
  const refuse = (reason: string): never => { throw new XometryDispatchAuthorizationError(reason); };
  if (!(BETA_EXTRA_VENDORS as readonly string[]).includes(input.vendor)) {
    return refuse("dispatch_live_provider_not_permitted");
  }
  const expectedEnvelope = { id: `${input.vendor}-quote-envelope`, version: 1 };
  if (!findReviewedProviderDispatchEnvelope({ provider: input.vendor, envelope: expectedEnvelope }, input.reviewedEnvelopes)) {
    return refuse("provider_envelope_unknown");
  }
  const { data, error } = await input.supabase.rpc("api_authorize_xometry_beta_worker_dispatch", {
    p_work_queue_task_id: input.task.id,
    p_vendor_quote_result_id: input.vendorQuoteResultId,
    p_scope_snapshot: input.scopeSnapshot,
    p_expected_worker_name: input.workerName,
    p_expected_claimed_at: input.claimedAt,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) return refuse("dispatch_preflight_unavailable");
  const decision = data as Record<string, unknown>;
  if (decision.authorized !== true) {
    // Only known beta denials escape the server response; arbitrary text never does.
    const reason = decision.reasonCode;
    const allowed = new Set([
      "provider_kill_switch_engaged", "dispatch_provider_admission_disabled", "dispatch_provider_not_applicable",
      "dispatch_provider_file_not_admitted", "dispatch_provider_envelope_unknown", "dispatch_provider_configuration_changed", "dispatch_quantity_not_admitted",
      "dispatch_beta_authorization_revoked", "dispatch_automatic_access_revoked", "dispatch_rollout_disabled",
      "dispatch_task_not_running", "dispatch_task_identity_mismatch", "dispatch_permit_binding_missing",
      "dispatch_permit_identity_mismatch", "dispatch_lane_identity_mismatch", "dispatch_request_inactive",
      "dispatch_staged_scope_changed", "dispatch_current_scope_changed",
    ]);
    return refuse(typeof reason === "string" && allowed.has(reason) ? reason : "dispatch_authorization_denied");
  }
  const parsed = parseProviderDispatchEnvelope(decision.adapterEnvelope);
  if (!parsed.ok) return refuse("dispatch_preflight_invalid_response");
  const envelope = parsed.envelope;
  if (
    decision.provider !== input.vendor || envelope.provider !== input.vendor
    || envelope.envelope.id !== expectedEnvelope.id || envelope.envelope.version !== 1
    || decision.nonExportControlled !== true
    || envelope.permit.permitId !== input.task.payload.xometryBetaDispatchPermitId
    || decision.permitId !== envelope.permit.permitId
    || decision.envelopeRevision !== input.task.payload.xometryBetaEnvelopeRevision
    || decision.envelopeRevision !== `${expectedEnvelope.id}.v1`
    || envelope.task.workQueueTaskId !== input.task.id
    || envelope.task.vendorQuoteResultId !== input.vendorQuoteResultId
    || envelope.scope.fingerprint !== input.task.payload.quoteLaneScopeFingerprint
    || decision.scopeFingerprint !== envelope.scope.fingerprint
    || envelope.scope.requestedQuantity !== input.quoteInput.requestedQuantity
    || envelope.subject.organizationId !== input.quoteInput.organizationId
    || envelope.subject.partId !== input.quoteInput.part.id
    || envelope.task.quoteRunId !== input.quoteInput.quoteRunId
    || Date.parse(envelope.expiresAt) <= Date.now()
    || Date.parse(envelope.issuedAt) > Date.now() + 30_000
    || Date.parse(envelope.expiresAt) - Date.parse(envelope.issuedAt) > 300_000
  ) return refuse("dispatch_preflight_invalid_response");
  const files = new Map(envelope.outboundFiles.map((file) => [file.role, file.sha256]));
  if (
    !input.quoteInput.stagedCadFile || files.get("cad") !== input.quoteInput.stagedCadFile.trustedContentSha256
    || (files.get("drawing") ?? null) !== (input.quoteInput.stagedDrawingFile?.trustedContentSha256 ?? null)
  ) return refuse("dispatch_staged_scope_changed");
  return input.adapter.quote({
    ...input.quoteInput,
    providerDispatchAuthorization: {
      permitId: envelope.permit.permitId,
      provider: envelope.provider,
      envelopeFingerprint: fingerprintProviderDispatchEnvelope(envelope),
      expiresAt: envelope.expiresAt,
      sessionBindingId: envelope.sessionBindingId,
      envelope,
    },
  });
}
