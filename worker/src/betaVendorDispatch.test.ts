// @vitest-environment node
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { genericFictivEnvelope } from "../test-support/genericDispatchResponse";
import { quoteWithBetaVendorDispatch } from "./betaVendorDispatch";
import { providerDispatchClaimFromTask, quoteWithRoutedDispatchPreflight, dispatchAuthorizationFailure } from "./dispatchRouting";
import type { ReviewedProviderDispatchEnvelope } from "./providerDispatchEnvelope";
import { isRetryableVendorTaskError } from "./vendorTaskRetry";
import type { VendorName, VendorQuoteAdapterInput } from "./types";

function fixture(provider: "sendcutsend" | "oshcut" | "rmfg" = "rmfg") {
  const now = Date.now();
  const envelope = genericFictivEnvelope({
    provider, envelope: { id: `${provider}-quote-envelope`, version: 1 },
    issuedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 60_000).toISOString(),
  });
  const task = { id: envelope.task.workQueueTaskId, payload: {
    xometryBetaDispatchPermitId: envelope.permit.permitId,
    xometryBetaEnvelopeRevision: `${provider}-quote-envelope.v1`,
    quoteLaneScopeFingerprint: envelope.scope.fingerprint,
    // A stray generic permit cannot move this task to the commercial path.
    providerDispatchPermitId: "stray", providerDispatchEnvelopeFingerprint: "stray",
  } };
  const decision = { authorized: true, provider, permitId: envelope.permit.permitId,
    scopeFingerprint: envelope.scope.fingerprint, envelopeRevision: `${provider}-quote-envelope.v1`,
    nonExportControlled: true, adapterEnvelope: envelope };
  const rpc = vi.fn().mockResolvedValue({ data: decision, error: null });
  const quote = vi.fn().mockResolvedValue({ status: "unsupported", artifacts: [], notes: ["flat plate required"] });
  const input = {
    supabase: { rpc } as unknown as SupabaseClient,
    task, vendorQuoteResultId: envelope.task.vendorQuoteResultId, vendor: provider as VendorName,
    workerName: "fixture-worker", claimedAt: new Date(now).toISOString(),
    scopeSnapshot: { vendor: provider }, adapter: { quote },
    quoteInput: {
      organizationId: envelope.subject.organizationId, quoteRunId: envelope.task.quoteRunId,
      part: { id: envelope.subject.partId }, requestedQuantity: envelope.scope.requestedQuantity,
      stagedCadFile: { trustedContentSha256: envelope.sourceFiles.find((file) => file.role === "cad")!.sha256 },
      stagedDrawingFile: envelope.sourceFiles.find((file) => file.role === "drawing")
        ? { trustedContentSha256: envelope.sourceFiles.find((file) => file.role === "drawing")!.sha256 } : null,
    } as VendorQuoteAdapterInput,
    reviewedEnvelopes: [{ provider, id: `${provider}-quote-envelope`, version: 1, requiredAdmission: "generic_dispatch" }] as ReviewedProviderDispatchEnvelope[],
  };
  return { input, rpc, quote, decision };
}

describe("OVD-1179 beta vendor routing", () => {
  it.each(["sendcutsend", "oshcut", "rmfg"] as const)("refuses unreviewed %s finitely before any RPC or adapter", async (provider) => {
    const { input, rpc, quote } = fixture(provider);
    await expect(quoteWithRoutedDispatchPreflight({
      ...input, config: { workerMode: "live", workerName: "fixture-worker" },
    })).rejects.toSatisfy((error: unknown) => dispatchAuthorizationFailure(error)?.reasonCode === "provider_envelope_unknown" && !isRetryableVendorTaskError(error));
    expect(rpc).not.toHaveBeenCalled();
    expect(quote).not.toHaveBeenCalled();
    expect(providerDispatchClaimFromTask(input)).toBeNull();
  });

  it.each(["sendcutsend", "oshcut", "rmfg"] as const)("uses the beta RPC for a synthetically reviewed %s, and preserves unsupported", async (provider) => {
    const { input, rpc, quote } = fixture(provider);
    await expect(quoteWithBetaVendorDispatch(input)).resolves.toMatchObject({ status: "unsupported" });
    expect(rpc).toHaveBeenCalledWith("api_authorize_xometry_beta_worker_dispatch", expect.objectContaining({
      p_work_queue_task_id: input.task.id, p_vendor_quote_result_id: input.vendorQuoteResultId,
    }));
    expect(quote).toHaveBeenCalledWith(expect.objectContaining({ providerDispatchAuthorization: expect.objectContaining({ provider }) }));
  });

  it.each(["dispatch_provider_admission_disabled", "provider_kill_switch_engaged", "dispatch_quantity_not_admitted", "dispatch_provider_not_applicable"])("never launches after %s", async (reasonCode) => {
    const { input, rpc, quote } = fixture();
    rpc.mockResolvedValue({ data: { authorized: false, reasonCode }, error: null });
    await expect(quoteWithBetaVendorDispatch(input)).rejects.toMatchObject({ reasonCode });
    expect(quote).not.toHaveBeenCalled();
  });

  it.each([
    { data: null, error: null },
    { data: [], error: null },
    { data: "authorized", error: null },
    { data: { authorized: true }, error: { message: "unavailable" } },
  ])("refuses an unavailable or malformed beta decision before launch: %j", async (response) => {
    const { input, rpc, quote } = fixture();
    rpc.mockResolvedValue(response);
    await expect(quoteWithBetaVendorDispatch(input)).rejects.toMatchObject({ reasonCode: "dispatch_preflight_unavailable" });
    expect(quote).not.toHaveBeenCalled();
  });

  it.each(["provider", "permit", "task", "quantity", "files", "expiry"])("refuses a mismatched %s binding", async (binding) => {
    const { input, decision, quote } = fixture();
    if (binding === "provider") decision.provider = "oshcut";
    if (binding === "permit") decision.permitId = "00000000-0000-4000-8000-000000000001";
    if (binding === "task") decision.adapterEnvelope.task.workQueueTaskId = "00000000-0000-4000-8000-000000000001";
    if (binding === "quantity") input.quoteInput.requestedQuantity += 1;
    if (binding === "files") input.quoteInput.stagedCadFile!.trustedContentSha256 = "f".repeat(64);
    if (binding === "expiry") decision.adapterEnvelope.expiresAt = new Date(Date.now() - 100).toISOString();
    await expect(quoteWithBetaVendorDispatch(input)).rejects.toThrow();
    expect(quote).not.toHaveBeenCalled();
  });
});
