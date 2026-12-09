import { assertOshcutWorkerGates } from "./oshcutPortalDisabled.js";
import { UNANCHORED_PRICE_NOTE } from "../extractedValue.js";
import { getAuthorizedLiveEvaluationFiles } from "../liveEvaluationFiles.js";
import {
  VendorAutomationError,
  type LiveAutomationVendorName,
  type LiveEvaluationUploadFile,
  type StagedFile,
  type VendorName,
  type VendorQuoteAdapterInput,
  type VendorQuoteAdapterOutput,
  type WorkerConfig,
} from "../types.js";
import {
  assertLocalNativeCurrencyResult,
  isLocalNativeCurrencyResult,
  LOCAL_NATIVE_CURRENCY_CONTRACT_REVISION,
  type LocalEvaluationResult,
  type LocalNativeCurrencyEvaluationResult,
} from "./localEvaluationResult.js";
import { VendorAdapter } from "./base.js";
import { PRODUCTION_NATIVE_OFFER_REVISION, productionNativeOfferDisposition } from "./productionNativeOffers.js";
import {
  classifyProviderPortalSnapshot,
  PROVIDER_PORTAL_KERNEL_REVISION,
  runProviderPortalKernel,
  type ProviderPortalDefinition,
  type ProviderPortalKernelResult,
  type ProviderPortalTerminalState,
} from "./providerPortalKernel.js";

export type PortalQuoteWorkflow = {
  vendor: LiveAutomationVendorName;
  displayName: string;
  source: string;
  publicUrl: string;
  loginUrl: string;
  uploadUrl: string;
  processFamily: "sheet_metal" | "multi_process";
  supportedFileExtensions: string[];
  officialNotes: string[];
};

type ExtractedQuoteSignal = {
  totalPriceUsd: number | null;
  leadTimeBusinessDays: number | null;
};

const LEAD_TIME_PATTERN = /(\d{1,3})\s*(?:business\s*)?(?:day|days)\b/i;
const MANUAL_REVIEW_PATTERN = /\b(manual review|engineering review|reviewing|requires review|quote request received)\b/i;
const CONFIGURATION_REQUIRED_PATTERN =
  /\b(set (?:size and )?material|enter your zip code|specify your parts configuration|select a technology|select material|select thickness|configure (?:your )?part|checkout)\b/i;
const LOGIN_ROUTE_PATTERN = /\b(login|signin|sign-in|registration|register)\b/i;
const CAPTCHA_PATTERN = /\b(captcha|verify you are human|cloudflare challenge|security check)\b/i;
const UNAVAILABLE_PATTERN = /\b(service unavailable|temporarily unavailable|maintenance)\b/i;
const QUANTITY_SELECTOR =
  "input[name*='quantity' i], input[aria-label*='quantity' i], input[placeholder*='quantity' i], input[name='qty' i]";

/** Selects captured CAD bytes and rejects unverified generic drawing upload. */
export function resolvePortalCadUploadFile(
  input: VendorQuoteAdapterInput & { stagedCadFile: StagedFile },
  vendor: LiveAutomationVendorName,
): string | LiveEvaluationUploadFile {
  const authorizedFiles = getAuthorizedLiveEvaluationFiles(input);
  if (authorizedFiles?.drawing) {
    throw new VendorAutomationError(
      "Generic portal live evaluation does not support drawing upload.",
      "upload_failure",
      {
        vendor,
        reason: "evaluation_drawing_not_supported",
        terminalState: "unsupported",
        providerInteractionAttempted: false,
      },
    );
  }

  return authorizedFiles?.cad ?? input.stagedCadFile.localPath;
}

function workflowHosts(workflow: PortalQuoteWorkflow): string[] {
  return [...new Set([
    new URL(workflow.publicUrl).hostname.toLowerCase(),
    new URL(workflow.loginUrl).hostname.toLowerCase(),
    new URL(workflow.uploadUrl).hostname.toLowerCase(),
  ])];
}

/** Builds the provider-neutral definition used by generic reconnaissance. */
export function buildPortalWorkflowDefinition(
  workflow: PortalQuoteWorkflow,
): ProviderPortalDefinition {
  const terminalSignals = {
    login: [LOGIN_ROUTE_PATTERN],
    captcha: [CAPTCHA_PATTERN],
    manualReview: [MANUAL_REVIEW_PATTERN],
    configurationRequired: [CONFIGURATION_REQUIRED_PATTERN],
    unavailable: [UNAVAILABLE_PATTERN],
  };
  return {
    provider: workflow.vendor,
    displayName: workflow.displayName,
    manifestRevision: "provider-manifest.v1",
    envelopeRevision: `${workflow.vendor}-declarative-envelope.v1`,
    adapterRevision: "generic-portal-reconnaissance.v2",
    accountMode: "isolated_authenticated_session",
    routes: {
      publicUrl: workflow.publicUrl,
      loginUrl: workflow.loginUrl,
      uploadUrl: workflow.uploadUrl,
    },
    allowedHosts: workflowHosts(workflow),
    selectors: {
      cadUpload: "input[type='file']",
      quantity: QUANTITY_SELECTOR,
    },
    supportedFileExtensions: workflow.supportedFileExtensions,
    terminalSignals,
    requirements: {
      quoteOnly: true,
      orderProhibited: true,
      isolatedSession: true,
    },
    hooks: {
      assessEligibility: (input) => {
        if (!Number.isSafeInteger(input.requestedQuantity) || input.requestedQuantity < 1) {
          return { state: "unsupported", reason: "quantity_outside_envelope" };
        }
        return { state: "eligible", reason: "conservative_file_and_quantity_fit" };
      },
      configure: () => undefined,
      classifyPortalState: (snapshot) => classifyProviderPortalSnapshot(snapshot, terminalSignals),
      // Generic reconnaissance has no reviewed vendor-specific offer anchors.
      // Whole-page currency text is evidence only and can never become an offer.
      extractOffers: () => [],
    },
  };
}

/** OVD-773: the quietly blocked off-host summary (host and count only), when a browser session ran. */
function portalBoundaryEvidence(result: ProviderPortalKernelResult): Record<string, unknown> {
  return {
    ...(result.portalBoundary
      ? {
        portalBoundary: {
          blockedOffhostCount: result.portalBoundary.blockedOffhostCount,
          blockedOffhostByHost: result.portalBoundary.blockedOffhostByHost,
        },
      }
      : {}),
    ...(result.cartCleanup ? { cartCleanup: result.cartCleanup } : {}),
  };
}

function terminalErrorCode(state: ProviderPortalTerminalState) {
  if (state === "login_required" || state === "missing_session") {
    return "login_required" as const;
  }
  if (state === "captcha") {
    return "captcha" as const;
  }
  if (state === "selector_drift") {
    return "selector_failure" as const;
  }
  return "unexpected_ui_state" as const;
}

export class PortalQuoteWorkflowAdapter extends VendorAdapter {
  constructor(
    vendor: VendorName,
    config: WorkerConfig,
    private readonly workflow: PortalQuoteWorkflow,
    private readonly definition: ProviderPortalDefinition = buildPortalWorkflowDefinition(workflow),
  ) {
    super(vendor, config);
    if (definition.provider !== vendor || workflow.vendor !== vendor) {
      throw new Error("Portal definition and workflow must match the adapter provider.");
    }
  }

  /** Keep ordinary adapter consumers on the USD contract, refusing any native local result. */
  async quote(input: VendorQuoteAdapterInput): Promise<VendorQuoteAdapterOutput> {
    const result = await this.runQuote(input);
    if (isLocalNativeCurrencyResult(result)) {
      throw new VendorAutomationError(
        "Native-currency evidence requires the standalone local result contract.",
        "unexpected_ui_state",
        this.payload(input, "native_currency_requires_local_result", "unsupported", result.providerMutationPossible),
        result.artifacts,
      );
    }
    return result;
  }

  /** Separate from quote(): native amounts can never be a customer USD output. */
  async evaluateLocally(input: VendorQuoteAdapterInput): Promise<LocalEvaluationResult> {
    if (this.vendor === "oshcut") assertOshcutWorkerGates(this.config);
    if (input.executionContext !== "live_evaluation") {
      throw new VendorAutomationError("Local evaluation context required.", "unexpected_ui_state", {
        reason: "local_evaluation_context_required", terminalState: "unsupported", providerInteractionAttempted: false,
      });
    }
    return this.runQuote(input);
  }

  private async runQuote(input: VendorQuoteAdapterInput): Promise<LocalEvaluationResult> {
    if (this.vendor === "oshcut") assertOshcutWorkerGates(this.config);
    if (this.config.workerMode !== "live") {
      return this.manualFollowUpOutput(input, "simulate_hidden_vendor", "unavailable");
    }
    if (!input.stagedCadFile) {
      throw new VendorAutomationError(
        `${this.workflow.displayName} live automation requires a staged CAD file.`,
        "upload_failure",
        this.payload(input, "missing_staged_cad_file", "unsupported", false),
      );
    }
    // Production dispatch is default-off: only a definition that opts in
    // (OVD-674, OVD-675) reaches it, and the kernel then admits nothing without a
    // current generic provider-dispatch authorization for its reviewed envelope.
    const productionDispatch = input.executionContext !== "live_evaluation";
    if (
      productionDispatch
        ? !this.definition.productionDispatch
        : !getAuthorizedLiveEvaluationFiles(input)
    ) {
      throw new VendorAutomationError(
        `${this.workflow.displayName} requires exact live-evaluation file authorization.`,
        "login_required",
        this.payload(input, "exact_file_authorization_missing", "unsupported", false, {
          providerInteractionAttempted: false,
        }),
      );
    }

    if (!productionDispatch) {
      // Retains the existing generic drawing refusal while the kernel enforces
      // the same decision before browser launch.
      resolvePortalCadUploadFile(
        input as VendorQuoteAdapterInput & { stagedCadFile: StagedFile },
        this.workflow.vendor,
      );
    }

    const result = await runProviderPortalKernel(
      this.definition,
      this.config,
      input,
      { operationalJev: this.operationalJev },
    );
    if (result.state === "native_offers_extracted" && productionDispatch) {
      return this.outputForProductionNativeResult(input, result);
    }
    if (result.state === "native_offers_extracted") {
      const local: LocalNativeCurrencyEvaluationResult = {
        kind: "local_native_currency_evaluation", contractRevision: LOCAL_NATIVE_CURRENCY_CONTRACT_REVISION,
        executionContext: "live_evaluation", localOnly: true, customerOfferPersistence: false, providerAdmission: false,
        providerMutationPossible: result.providerMutationPossible,
        vendor: this.vendor, status: "native_offers_extracted", nativeOffers: result.nativeOffers, artifacts: result.artifacts,
        manifestRevision: this.definition.manifestRevision, envelopeRevision: this.definition.envelopeRevision,
        adapterRevision: this.definition.adapterRevision,
      };
      return assertLocalNativeCurrencyResult(local, input, this.vendor);
    }
    return this.outputForKernelResult(input, result);
  }

  /**
   * OVD-675: production native money. A provider-priced USD batch is an
   * ordinary comparable quote; anything else (EUR) is recorded as explicit,
   * non-comparable native evidence with every USD field null. Nothing is
   * converted, so a currency can never be mislabelled.
   */
  private outputForProductionNativeResult(
    input: VendorQuoteAdapterInput,
    result: Extract<ProviderPortalKernelResult, { state: "native_offers_extracted" }>,
  ): VendorQuoteAdapterOutput {
    const disposition = productionNativeOfferDisposition(result.nativeOffers);
    if (!disposition) {
      throw new VendorAutomationError(
        UNANCHORED_PRICE_NOTE,
        "selector_failure",
        this.payload(input, "anchored_offer_not_found", "selector_drift", result.providerMutationPossible),
        result.artifacts,
      );
    }
    if (disposition.comparable) {
      return this.outputForKernelResult(input, {
        state: "offers_extracted",
        reason: result.reason,
        url: result.url,
        offers: disposition.offers,
        artifacts: result.artifacts,
        providerMutationPossible: result.providerMutationPossible,
        portalBoundary: result.portalBoundary,
      });
    }
    return {
      vendor: this.vendor,
      status: "manual_vendor_followup",
      unitPriceUsd: null,
      totalPriceUsd: null,
      leadTimeBusinessDays: null,
      quoteUrl: result.url,
      offers: [],
      dfmIssues: [],
      notes: [
        `${this.workflow.displayName} quoted in ${disposition.currency}. The native ${disposition.currency} quote is recorded as non-comparable evidence and was not converted to USD.`,
      ],
      artifacts: result.artifacts,
      rawPayload: this.payload(
        input,
        disposition.reason,
        "native_offers_extracted",
        result.providerMutationPossible,
        {
          nativeCurrencyQuote: {
            revision: PRODUCTION_NATIVE_OFFER_REVISION,
            comparable: false,
            currency: disposition.currency,
            currencyConversion: "none",
            offers: disposition.offers,
          },
          ...portalBoundaryEvidence(result),
        },
      ),
    };
  }

  private outputForKernelResult(
    input: VendorQuoteAdapterInput,
    result: Exclude<ProviderPortalKernelResult, { state: "native_offers_extracted" }>,
  ): VendorQuoteAdapterOutput {
    if (result.state === "offers_extracted") {
      const first = result.offers[0];
      if (!first) {
        throw new VendorAutomationError(
          `${this.workflow.displayName} returned no normalized provider offer.`,
          "selector_failure",
          this.payload(input, "anchored_offer_not_found", "selector_drift", result.providerMutationPossible),
          result.artifacts,
        );
      }
      return {
        vendor: this.vendor,
        status: "instant_quote_received",
        unitPriceUsd: first.unitPriceUsd,
        totalPriceUsd: first.totalPriceUsd,
        leadTimeBusinessDays: first.leadTimeBusinessDays,
        quoteUrl: first.quoteUrl ?? result.url,
        validUntil: first.validUntil,
        validityDurationDays: first.validityDurationDays,
        validitySource: first.validitySource,
        validityTerms: first.validityTerms,
        offers: result.offers,
        dfmIssues: [],
        notes: [`${this.workflow.displayName} returned selector-anchored quote options.`],
        artifacts: result.artifacts,
        rawPayload: this.payload(
          input,
          result.reason,
          "offers_extracted",
          result.providerMutationPossible,
          { offers: result.offers, ...portalBoundaryEvidence(result) },
        ),
      };
    }

    if (result.state === "manual_review") {
      return {
        vendor: this.vendor,
        status: "manual_review_pending",
        unitPriceUsd: null,
        totalPriceUsd: null,
        leadTimeBusinessDays: null,
        quoteUrl: result.url,
        offers: [],
        dfmIssues: [],
        notes: [`${this.workflow.displayName} accepted the upload but routed the quote to review.`],
        artifacts: result.artifacts,
        rawPayload: this.payload(input, result.reason, result.state, result.providerMutationPossible,
          portalBoundaryEvidence(result)),
      };
    }

    if (result.state === "configuration_required" || result.state === "unsupported") {
      return this.manualFollowUpOutput(input, result.reason, result.state, result);
    }

    const note = result.state === "selector_drift"
      ? UNANCHORED_PRICE_NOTE
      : `${this.workflow.displayName} evaluation stopped in ${result.state}.`;
    throw new VendorAutomationError(
      note,
      terminalErrorCode(result.state),
      this.payload(input, result.reason, result.state, result.providerMutationPossible, {
        url: result.url,
        ...portalBoundaryEvidence(result),
      }),
      result.artifacts,
    );
  }

  private manualFollowUpOutput(
    input: VendorQuoteAdapterInput,
    reason: string,
    terminalState: ProviderPortalTerminalState,
    result?: ProviderPortalKernelResult,
  ): VendorQuoteAdapterOutput {
    return {
      vendor: this.vendor,
      status: "manual_vendor_followup",
      unitPriceUsd: null,
      totalPriceUsd: null,
      leadTimeBusinessDays: null,
      quoteUrl: result?.url ?? null,
      offers: [],
      dfmIssues: [],
      notes: [
        `${this.workflow.displayName} is not eligible to publish automated quote data from the generic portal workflow.`,
      ],
      artifacts: result?.artifacts ?? [],
      rawPayload: this.payload(
        input,
        reason,
        terminalState,
        result?.providerMutationPossible ?? false,
        result ? portalBoundaryEvidence(result) : {},
      ),
    };
  }

  private payload(
    input: VendorQuoteAdapterInput,
    reason: string,
    terminalState: ProviderPortalTerminalState | "offers_extracted" | "native_offers_extracted",
    providerMutationPossible: boolean,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    const definition = this.definition;
    return {
      vendor: this.workflow.vendor,
      source: this.workflow.source,
      publicUrl: definition.routes.publicUrl,
      uploadUrl: definition.routes.uploadUrl,
      processFamily: this.workflow.processFamily,
      supportedFileExtensions: definition.supportedFileExtensions,
      requestedQuantity: input.requestedQuantity,
      mode: this.config.workerMode,
      executionContext: input.executionContext ?? "production_dispatch",
      kernelRevision: PROVIDER_PORTAL_KERNEL_REVISION,
      manifestRevision: definition.manifestRevision,
      envelopeRevision: definition.envelopeRevision,
      adapterRevision: definition.adapterRevision,
      terminalState,
      reason,
      providerMutationPossible,
      quoteOnly: true,
      orderProhibited: true,
      ...extra,
    };
  }
}

export function extractQuoteSignal(text: string): ExtractedQuoteSignal {
  const leadTimeMatch = LEAD_TIME_PATTERN.exec(text);
  const parsedTotalPriceUsd = extractCurrencySignal(text);
  const leadTimeBusinessDays = leadTimeMatch?.[1]
    ? Number.parseInt(leadTimeMatch[1], 10)
    : null;

  return {
    totalPriceUsd:
      parsedTotalPriceUsd !== null && Number.isFinite(parsedTotalPriceUsd) && parsedTotalPriceUsd > 0
        ? parsedTotalPriceUsd
        : null,
    leadTimeBusinessDays: Number.isFinite(leadTimeBusinessDays)
      ? leadTimeBusinessDays
      : null,
  };
}

function extractCurrencySignal(text: string): number | null {
  const normalizedText = text.toLowerCase();
  const markers = ["$", "usd"];
  for (const marker of markers) {
    let searchFrom = 0;
    while (searchFrom < normalizedText.length) {
      const markerIndex = normalizedText.indexOf(marker, searchFrom);
      if (markerIndex < 0) {
        break;
      }
      const parsedValue = parseCurrencyPrefix(
        text.slice(markerIndex + marker.length, markerIndex + marker.length + 24),
      );
      if (parsedValue !== null) {
        return parsedValue;
      }
      searchFrom = markerIndex + marker.length;
    }
  }
  return null;
}

function parseCurrencyPrefix(value: string): number | null {
  let cursor = 0;
  while (cursor < value.length && value[cursor]?.trim() === "") {
    cursor += 1;
  }
  let token = "";
  while (cursor < value.length) {
    const character = value[cursor];
    if (!character || (!isDigit(character) && character !== "," && character !== ".")) {
      break;
    }
    token += character;
    cursor += 1;
  }
  if (!token || ![...token].some(isDigit)) {
    return null;
  }
  const parsedValue = Number.parseFloat(token.replaceAll(",", ""));
  return Number.isFinite(parsedValue) ? parsedValue : null;
}

function isDigit(value: string) {
  return value >= "0" && value <= "9";
}

export function isLoginRequiredPageSignal(input: {
  url: string;
  bodyText: string;
  passwordInputCount: number;
}) {
  if (LOGIN_ROUTE_PATTERN.test(input.url.toLowerCase())) {
    return true;
  }
  if (input.passwordInputCount < 1) {
    return false;
  }
  return /\b(log in|login|sign in|signin|create account|password)\b/i.test(input.bodyText);
}

export function isConfigurationRequiredPageSignal(text: string) {
  return CONFIGURATION_REQUIRED_PATTERN.test(text);
}

export function excerptText(text: string, maxLength = 2000) {
  return text.replace(/\s+/g, " ").trim().slice(0, maxLength);
}
