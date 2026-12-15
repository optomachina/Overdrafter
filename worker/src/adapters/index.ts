import { assertOshcutWorkerGates } from "./oshcutPortalDisabled.js";
import { authorizeLiveEvaluationInput } from "../liveEvaluationFiles.js";
import {
  VendorAutomationError,
  type VendorName,
  type VendorQuoteAdapterInput,
  type WorkerConfig,
} from "../types.js";
import { FictivAdapter } from "./fictiv.js";
import { FabworksAdapter } from "./fabworks.js";
import { RmfgAdapter } from "./rmfg.js";
import { ProtolabsAdapter } from "./protolabs.js";
import { SendCutSendAdapter } from "./sendcutsend.js";
import { XometryAdapter } from "./xometry.js";
import {
  buildQuickpartsProductionPortalDefinition,
} from "./quickpartsPortal.js";
import { buildOshcutProductionPortalDefinition } from "./oshcutProductionPortal.js";
import { buildGeomiqProductionPortalDefinition } from "./geomiqProductionPortal.js";
import { buildWeergProductionPortalDefinition, createWeergPortalDefinition } from "./weergPortal.js";
import { PortalQuoteWorkflowAdapter } from "./portalWorkflow.js";
import type { ProviderPortalDefinition } from "./providerPortalKernel.js";
import { getExtendedVendorWorkflow, buildExtendedVendorAdapters } from "./extendedVendorWorkflows.js";
import { OperationalEvidenceCapture, type EvidenceUse } from "../jev/operationalEvidence.js";
import { VendorAdapter } from "./base.js";
import { captureOperationalJevConsumer, observeBoundOperationalFailure, type OperationalJevBinding } from "../jev/operationalSession.js";
import { isDispatchDecisionError } from "../dispatchDecisionError.js";
import type { LocalEvaluationAdapter, LocalEvaluationResult } from "./localEvaluationResult.js";
import {
  CANDIDATE_EVALUATION_PREFLIGHT_REVISION,
  evaluateCandidateEvaluationPreflight,
} from "./candidateEvaluationPreflight.js";

/**
 * Portal vendors whose live evaluation runs the local preflight kernel and never
 * reaches the provider. Geomiq (OVD-1058) left the set: its evaluation reaches
 * the portal, so the harness gates and guards it with the operator kill switch.
 */
export const OFFLINE_EVALUATION_PORTAL_VENDORS: ReadonlySet<VendorName> = new Set<VendorName>([
  "weerg",
  "ponoko",
  "protolabsnetwork",
  "rapiddirect",
]);

class XometryLiveEvaluationAdapter extends XometryAdapter {
  override quote(input: Parameters<XometryAdapter["quote"]>[0]) {
    return this.quoteForLiveEvaluation(input);
  }
}

class LiveEvaluationAdapter extends VendorAdapter {
  constructor(
    private readonly delegate: VendorAdapter,
    config: WorkerConfig,
  ) {
    super(delegate.vendor, config);
  }

  override async quote(input: VendorQuoteAdapterInput) {
    if (this.vendor === "oshcut") assertOshcutWorkerGates(this.config);
    return this.delegate.quote(await this.authorize(input));
  }

  /** Offline portal delegates stop in the local preflight kernel; every other delegate reaches the provider. */
  get evaluateLocallyReachesProvider(): boolean {
    return !(this.delegate instanceof PortalQuoteWorkflowAdapter && OFFLINE_EVALUATION_PORTAL_VENDORS.has(this.vendor));
  }

  /** Explicit standalone operation; it does not widen the production quote() return contract. */
  async evaluateLocally(input: VendorQuoteAdapterInput): Promise<LocalEvaluationResult> {
    if (this.vendor === "oshcut") assertOshcutWorkerGates(this.config);
    if (input.executionContext !== "live_evaluation") {
      throw new VendorAutomationError("Local evaluation context required.", "unexpected_ui_state", {
        reason: "local_evaluation_context_required", terminalState: "unsupported", providerInteractionAttempted: false,
      });
    }
    const authorizedInput = await this.authorize(input);
    return this.delegate instanceof PortalQuoteWorkflowAdapter
      ? this.delegate.evaluateLocally(authorizedInput)
      : this.delegate.quote(authorizedInput);
  }

  /** Capture exact approved bytes and apply candidate preflight before invoking a delegate. */
  private async authorize(input: VendorQuoteAdapterInput) {
    const authorizedInput = await authorizeLiveEvaluationInput(input);
    if (!authorizedInput) {
      throw new VendorAutomationError(
        `Live ${this.vendor} evaluation requires a non-export-controlled confirmation bound to the selected files.`,
        "unexpected_ui_state",
        {
          vendor: this.vendor,
          reason: "evaluation_export_control_authorization_missing",
        },
      );
    }

    const candidate = evaluateCandidateEvaluationPreflight(this.vendor, authorizedInput);
    if (candidate) {
      // These candidates have no reviewed live package/session binding yet.
      // Preserve the existing envelope's evidence without granting interaction
      // authority, even if a future evaluator reports an eligible envelope.
      const terminalState = candidate.state === "unsupported" || candidate.state === "manual_review"
        ? candidate.state : "unavailable";
      throw new VendorAutomationError(
        `Live ${this.vendor} evaluation requires a reviewed evidence-backed package and provider binding.`,
        "unexpected_ui_state",
        {
          vendor: this.vendor,
          reason: `candidate_envelope_${candidate.state}`,
          eligibilityReason: candidate.reasonCodes.join(","),
          terminalState,
          manifestRevision: `${this.vendor}-manifest.v1`,
          envelopeRevision: candidate.envelopeRevision,
          adapterRevision: CANDIDATE_EVALUATION_PREFLIGHT_REVISION,
          executionContext: "live_evaluation",
          providerInteractionAttempted: false,
          providerMutationPossible: false,
          customerLiveOfferEligible: false,
          quoteOnly: true,
          orderProhibited: true,
        },
      );
    }

    return authorizedInput;
  }
}

function buildRegistry(
  config: WorkerConfig,
  xometryAdapter: VendorAdapter,
  liveEvaluation: boolean,
): Partial<Record<VendorName, VendorAdapter>> {
  const evaluationAdapter = (adapter: VendorAdapter) =>
    liveEvaluation ? new LiveEvaluationAdapter(adapter, config) : adapter;
  // Live mode filters the registry to WORKER_LIVE_ADAPTERS; Quickparts and
  // Weerg also require generic provider-dispatch authorization (OVD-674/675).
  // OSH Cut's implementation is retained, but production configuration and
  // the reviewed-envelope allow-list exclude it for 1.0 (OVD-677).
  // Quickparts evaluates through its production definition, so an approved
  // local run reaches the portal behind the kill switch and daily cap (OVD-1059).
  const localDefinitions: Partial<Record<VendorName, ProviderPortalDefinition>> = liveEvaluation
    ? {
      oshcut: buildOshcutProductionPortalDefinition(),
      quickparts: buildQuickpartsProductionPortalDefinition(),
      weerg: createWeergPortalDefinition(),
      geomiq: buildGeomiqProductionPortalDefinition(),
    }
    : {
      quickparts: buildQuickpartsProductionPortalDefinition(),
      weerg: buildWeergProductionPortalDefinition(),
    };
  const registry: Partial<Record<VendorName, VendorAdapter>> = {
    xometry: xometryAdapter,
    fictiv: evaluationAdapter(new FictivAdapter("fictiv", config)),
    protolabs: evaluationAdapter(new ProtolabsAdapter("protolabs", config)),
    sendcutsend: evaluationAdapter(new SendCutSendAdapter("sendcutsend", config)),
    ...Object.fromEntries(
      Object.entries(buildExtendedVendorAdapters(config)).map(([vendor, adapter]) => {
        const definition = localDefinitions[vendor as VendorName];
        if (!definition) {
          return [vendor, evaluationAdapter(adapter)];
        }
        const workflow = getExtendedVendorWorkflow(vendor);
        if (!workflow) {
          throw new Error(`Missing local evaluation workflow for ${vendor}.`);
        }
        return [vendor, evaluationAdapter(
          new PortalQuoteWorkflowAdapter(workflow.vendor, config, workflow, definition),
        )];
      }),
    ),
    fabworks: evaluationAdapter(new FabworksAdapter(config)),
    // Default off: quotes only in live mode with rmfg in WORKER_LIVE_ADAPTERS
    // and a dispatch authorization for its unreviewed envelope (OVD-678).
    rmfg: evaluationAdapter(new RmfgAdapter(config)),
  };

  if (config.workerMode !== "live") {
    return registry;
  }

  const enabledLiveAdapters = new Set<string>(config.workerLiveAdapters);

  return Object.fromEntries(
    Object.entries(registry).filter(([vendor]) => enabledLiveAdapters.has(vendor as VendorName)),
  );
}

class OperationalAdvisoryAdapter extends VendorAdapter {
  constructor(private readonly delegate: VendorAdapter, config: WorkerConfig, private readonly binding: OperationalJevBinding) {
    super(delegate.vendor, config);
    delegate.operationalJev = binding;
  }

  override async quote(input: VendorQuoteAdapterInput) {
    if (this.vendor === "oshcut") assertOshcutWorkerGates(this.config);
    const { session, scope } = this.binding;
    // Derive caller identities from the actual adapter invocation, never from admission.
    const actualScope = Object.freeze({ ...scope, provider: this.vendor,
      organizationId: input.organizationId, quoteRunId: input.quoteRunId });
    let capture: OperationalEvidenceCapture | undefined;
    try { if (session.captureEnabled(actualScope)) capture = new OperationalEvidenceCapture(actualScope, input, this.binding.engineeringCatalog); } catch { /* No authority on capture failure. */ }
    this.delegate.operationalProviderObserver = capture?.observe;
    try { return await this.delegate.quote(input); }
    catch (error) {
      // OVD-723: a dispatch or export-control decision is a hold, not an
      // operational failure, so it is not reported to Jev (as in the adapters).
      if (!isDispatchDecisionError(error)) await observeBoundOperationalFailure(this.binding, actualScope, error);
      throw error;
    } finally {
      this.delegate.operationalProviderObserver = undefined;
      try { if (capture) {
        capture.close();
        const captured = capture;
        const review = session.reviewEvidence.bind(session);
        this.binding.observations.retainLocal("provider_source", captured.source());
        for (const use of ["quote_evidence", "catalog_mapping", "clarification", "relevance"] satisfies EvidenceUse[]) {
          this.binding.observations.enqueue(use, async () => {
            const plan = await captured.plan(use);
            const receipt = await review(actualScope, plan);
            const result = await plan.resolve(receipt.outcome === "observed" ? receipt.proposal ?? plan.baseline : "abstain");
            this.binding.observations.retainLocal(use, Object.freeze({ receipt, result }));
          });
        }
      } } catch { /* Advisory capture cannot replace authoritative result or error. */ }
    }
  }
}

export function buildAdapterRegistry(config: WorkerConfig, operationalJev?: OperationalJevBinding): Partial<Record<VendorName, VendorAdapter>> {
  const registry = buildRegistry(config, new XometryAdapter("xometry", config), false);
  if (!operationalJev) return registry;
  const binding = Object.freeze({ ...operationalJev, scope: Object.freeze({ ...operationalJev.scope }),
    session: captureOperationalJevConsumer(operationalJev.session) });
  return Object.fromEntries(Object.entries(registry).map(([vendor, adapter]) => [vendor,
    new OperationalAdvisoryAdapter(adapter, config, binding),
  ]));
}

/** Builds adapters for the standalone OVD-407 local-evidence evaluation harness. */
export function buildLiveEvaluationAdapterRegistry(
  config: WorkerConfig,
): Partial<Record<VendorName, LocalEvaluationAdapter>> {
  return buildRegistry(
    config,
    new XometryLiveEvaluationAdapter("xometry", config),
    true,
  );
}

export {
  assertProviderAdapterContract,
  evaluateProviderAdapterFailureContract,
  evaluateProviderAdapterContract,
  PROVIDER_ADAPTER_CONTRACT_REVISION,
} from "./providerAdapterContract.js";
export type { ProviderAdapterContractDefinition } from "./providerAdapterContract.js";
export { runRmfgQuoteOnly, RMFG_QUOTE_TRANSPORT_REVISION } from "./rmfgQuoteTransport.js";
export {
  evaluateRmfgEligibility,
  RMFG_ADAPTER_REVISION,
  RMFG_API_KEY_ENV,
  RmfgAdapter,
} from "./rmfg.js";
export { RMFG_DISPATCH_ENVELOPE } from "./rmfgDispatchAuthorization.js";
export type {
  RmfgQuoteInput,
  RmfgQuoteOffer,
  RmfgQuoteRequest,
  RmfgQuoteResult,
  RmfgQuoteTransport,
} from "./rmfgQuoteTransport.js";
export {
  captureScrubbedProviderEvidence,
  buildExpectedProviderPortalApproval,
  classifyProviderPortalSnapshot,
  isAllowedProviderUrl,
  normalizeAnchoredProviderOffers,
  parseProviderPortalApprovalDescriptor,
  PROVIDER_PORTAL_KERNEL_REVISION,
  runIntentionalPortalRetry,
  runProviderPortalKernel,
  readProviderPortalApprovalFile,
} from "./providerPortalKernel.js";
export type {
  ProviderPortalDefinition,
  ProviderPortalConfigurationCapability,
  ProviderPortalKernelResult,
  ProviderPortalNormalizedOffer,
  ProviderPortalReadCapability,
  ProviderPortalTerminalState,
} from "./providerPortalKernel.js";
export {
  evaluateQuickpartsEnvelope,
  QUICKPARTS_ENVELOPE_REVISION,
  QUICKPARTS_OFFLINE_AUTHORIZATION_BOUNDARY,
} from "./quickpartsEnvelope.js";
export type {
  QuickpartsEnvelopeDecision,
  QuickpartsEnvelopeInput,
  QuickpartsEnvelopeReason,
  QuickpartsEnvelopeState,
} from "./quickpartsEnvelope.js";
export {
  createEvidenceBackedEnvelopeEvaluator,
  OFFLINE_ENVELOPE_AUTHORIZATION_BOUNDARY,
} from "./evidenceBackedEnvelope.js";
export type {
  EvidenceBackedEnvelopeDecision,
  EvidenceBackedEnvelopeInput,
  EvidenceBackedEnvelopePolicy,
  EvidenceBackedEnvelopeReason,
  EvidenceBackedEnvelopeState,
} from "./evidenceBackedEnvelope.js";
export {
  evaluateWeergEnvelope,
  WEERG_ENVELOPE_REVISION,
} from "./weergEnvelope.js";
export type { WeergEnvelopeDecision, WeergEnvelopeInput } from "./weergEnvelope.js";
export {
  evaluateGeomiqEnvelope,
  GEOMIQ_ENVELOPE_REVISION,
} from "./geomiqEnvelope.js";
export type { GeomiqEnvelopeInput } from "./geomiqEnvelope.js";
export {
  evaluateRapidDirectEnvelope,
  RAPIDDIRECT_ENVELOPE_REVISION,
} from "./rapiddirectEnvelope.js";
export type {
  RapidDirectEnvelopeDecision,
  RapidDirectEnvelopeInput,
} from "./rapiddirectEnvelope.js";
export {
  evaluateProtolabsNetworkEnvelope,
  PROTOLABS_NETWORK_ENVELOPE_REVISION,
} from "./protolabsNetworkEnvelope.js";
export type {
  ProtolabsNetworkEnvelopeInput,
} from "./protolabsNetworkEnvelope.js";
export {
  evaluatePonokoEnvelope,
  PONOKO_ENVELOPE_REVISION,
  PONOKO_OFFLINE_AUTHORIZATION_BOUNDARY,
} from "./ponokoEnvelope.js";
export type {
  PonokoEnvelopeDecision,
  PonokoEnvelopeInput,
} from "./ponokoEnvelope.js";
export {
  evaluateProtolabsEnvelope,
  PROTOLABS_ENVELOPE_REVISION,
  PROTOLABS_OFFLINE_AUTHORIZATION_BOUNDARY,
} from "./protolabsEnvelope.js";
export type {
  ProtolabsEnvelopeDecision,
  ProtolabsEnvelopeInput,
} from "./protolabsEnvelope.js";
export {
  EMACHINESHOP_ENVELOPE_REVISION,
  evaluateEMachineShopEnvelope,
} from "./emachineShopEnvelope.js";
export type {
  EMachineShopEnvelopeInput,
} from "./emachineShopEnvelope.js";
