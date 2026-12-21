import { addBusinessDays, format, isValid, parseISO, startOfDay } from "date-fns";
import { scoreCapabilityMatch } from "@/features/quotes/scoring";
import {
  buildClientQuoteSelectionOptions,
  buildExcludedReasonCounts,
  buildVendorLabelMap,
  resolveStoredQuoteSelection,
  resolveOfferFixedDeliveryDate,
  type ClientQuoteSelectionOption,
} from "@/features/quotes/selection";
import type {
  ClientQuoteWorkspaceItem,
  PartAggregate,
  PublishedQuoteOptionRecord,
  QuoteDiagnostics,
  VendorCapabilityProfileRecord,
} from "@/features/quotes/types";
import { getVendorDisplayName } from "@/features/quotes/vendor-colors";
import { PROVIDER_CATALOG } from "@/features/quotes/generated/provider-catalog";
import type { Json, VendorName, VendorStatus } from "@/integrations/supabase/types";

/**
 * Providers whose live-adapter payloads may be labeled as customer-visible
 * live offers.
 *
 * Authority: `OVD-199` multi-provider certification (see `PLAN.md`,
 * `TEST_STRATEGY.md`, and `docs/1-0-beta-runbook.md`). A provider joins this
 * set only through its reviewed OVD-199 production-certification evidence;
 * admission-registry metadata, adapter presence, or internal evaluation-gate
 * passes never qualify. Uncertified providers fall back to recommendations.
 */
export const PRODUCTION_CERTIFIED_LIVE_OFFER_VENDORS: readonly VendorName[] = [
  "xometry",
];

const CERTIFIED_LIVE_OFFER_VENDOR_SET = new Set<VendorName>(
  PRODUCTION_CERTIFIED_LIVE_OFFER_VENDORS,
);

const LIVE_OFFER_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const LIVE_OFFER_STATUSES = new Set<VendorStatus>([
  "instant_quote_received",
  "official_quote_received",
]);

export type SourcingLiveOfferCandidate = {
  offerKey: string;
  vendorKey: VendorName;
  vendorStatus?: VendorStatus;
  requestedQuantity: number;
  quoteDateIso: string | null;
  offerCreatedAt?: string;
  quoteUrl?: string | null;
  quoteResultCreatedAt?: string;
  quoteResultUpdatedAt?: string;
  quoteResultRawPayload?: Json;
};

export type ProviderRecommendation = {
  vendorName: VendorName;
  vendorLabel: string;
  fitScore: number;
  fitReasons: string[];
  officialRfqUrl: string;
  capabilityReviewedAt: string;
  provenance: "reviewed_provider_capability_profile";
};

export type UnsupportedPackageReason =
  | "part_not_ready"
  | "step_required"
  | "step_converting"
  | "material_unresolved"
  | "unsupported_material"
  | "process_unresolved"
  | "unsupported_process"
  | "capability_data_unavailable"
  | "no_reviewed_provider_match";

export type ClientSourcingResult =
  | {
      outcome: "live_offers_available";
      liveOfferCount: number;
      liveOfferKeys: string[];
      recommendations: ProviderRecommendation[];
    }
  | {
      outcome: "provider_recommendations_available";
      reason: "free_preview" | "automatic_collection_fallback";
      recommendations: ProviderRecommendation[];
    }
  | {
      outcome: "unsupported_package";
      reason: UnsupportedPackageReason;
      title: string;
      explanation: string;
      nextAction: string;
    };

/** Client-read native_cad_conversions state for a native upload; "loading" while that read is in flight. */
export type NativeConversionStatus = "queued" | "claimed" | "succeeded" | "failed" | "loading";

type SupportedRequirement = {
  processType: "cnc_milling" | "cnc_turning";
  material: "aluminum";
  quantity: number;
  toleranceRequiredMm?: number;
  reviewedAt?: string;
};

function readApprovedProcess(part: PartAggregate) {
  const snapshot = part.approvedRequirement?.spec_snapshot;

  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return null;
  }

  const process = snapshot.process;
  return typeof process === "string" ? process : null;
}

function normalizeProcess(value: string | null | undefined) {
  const normalized = value?.trim().toLowerCase() ?? "";

  if (normalized.includes("mill")) {
    return "cnc_milling" as const;
  }

  if (normalized.includes("turn") || normalized.includes("lathe")) {
    return "cnc_turning" as const;
  }

  return null;
}

function isMachiningProcess(value: string | null | undefined) {
  const normalized = value?.trim().toLowerCase() ?? "";
  return normalized.includes("cnc") || normalized.includes("machin");
}

function normalizeMaterial(value: string | null | undefined) {
  const normalized = value?.trim().toLowerCase() ?? "";

  if (
    normalized.includes("aluminum") ||
    normalized.includes("aluminium") ||
    /\b(?:2024|5052|6061|6063|6082|7050|7075)\b/.test(normalized)
  ) {
    return "aluminum" as const;
  }

  return null;
}

function isStepFileName(fileName: string | null | undefined) {
  const normalized = fileName?.trim().toLowerCase() ?? "";
  return normalized.endsWith(".step") || normalized.endsWith(".stp");
}

/**
 * Whether the server dispatch resolvers accept a native part (.sldprt/.sldasm) whose STEP is only
 * derived. They do once the derived-STEP quote migrations are applied (the server resolves and
 * verifies the derived STEP); while false, the client must not show such a part as quote-ready.
 */
export const SERVER_ACCEPTS_NATIVE_DERIVED_STEP = true;

let nativeDerivedStepOverride: boolean | null = null;

/** Test seam: pass a boolean to override the flag, or null to restore it. */
export function setNativeDerivedStepOverrideForTest(value: boolean | null) {
  nativeDerivedStepOverride = value;
}

function acceptsNativeDerivedStep() {
  return nativeDerivedStepOverride ?? SERVER_ACCEPTS_NATIVE_DERIVED_STEP;
}

function asRecord(value: Json | undefined): Record<string, Json | undefined> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  return value;
}

function projectPublishedLeadTime(input: {
  candidate: ClientQuoteSelectionOption;
  publishedLeadTimeBusinessDays: number | null;
  publishedCreatedAt: string;
  requestedByDate: string | null;
}): Pick<
  ClientQuoteSelectionOption,
  "leadTimeBusinessDays" | "resolvedDeliveryDate" | "dueDateEligible" | "eligible"
> {
  const {
    candidate,
    publishedLeadTimeBusinessDays,
    publishedCreatedAt,
    requestedByDate,
  } = input;

  if (publishedLeadTimeBusinessDays === null) {
    return {
      leadTimeBusinessDays: candidate.leadTimeBusinessDays,
      resolvedDeliveryDate: candidate.resolvedDeliveryDate,
      dueDateEligible: candidate.dueDateEligible,
      eligible: candidate.eligible,
    };
  }

  const leadTimeBusinessDays = Math.max(0, Math.trunc(publishedLeadTimeBusinessDays));
  const requestedByDateValue = requestedByDate?.trim().slice(0, 10) ?? null;
  const fixedDeliveryDate = resolveOfferFixedDeliveryDate({
    shipReceiveBy: candidate.shipReceiveBy,
    dueDate: candidate.dueDate,
  });
  const hasFixedDeliveryDate = Boolean(candidate.resolvedDeliveryDate && fixedDeliveryDate);

  if (hasFixedDeliveryDate) {
    const resolvedDeliveryDate = candidate.resolvedDeliveryDate;
    const dueDateEligible =
      requestedByDateValue === null || resolvedDeliveryDate <= requestedByDateValue;

    return {
      leadTimeBusinessDays,
      resolvedDeliveryDate,
      dueDateEligible,
      eligible: dueDateEligible && !candidate.excluded && candidate.isSelectable,
    };
  }

  const stableDateValues = [
    candidate.quoteDateIso,
    candidate.offerCreatedAt,
    candidate.quoteResultCreatedAt,
    candidate.quoteResultUpdatedAt,
    publishedCreatedAt,
  ];
  const quoteDate = stableDateValues.reduce<Date | null>((resolved, value) => {
    if (resolved || !value) {
      return resolved;
    }

    const parsed = parseISO(value.trim().slice(0, 10));
    return isValid(parsed) ? startOfDay(parsed) : null;
  }, null);
  const stableQuoteDate = quoteDate ?? startOfDay(parseISO(publishedCreatedAt.slice(0, 10)));
  const resolvedDeliveryDate = format(
    addBusinessDays(stableQuoteDate, leadTimeBusinessDays),
    "yyyy-MM-dd",
  );
  const dueDateEligible =
    requestedByDateValue === null || resolvedDeliveryDate <= requestedByDateValue;

  return {
    leadTimeBusinessDays,
    resolvedDeliveryDate,
    dueDateEligible,
    eligible: dueDateEligible && !candidate.excluded && candidate.isSelectable,
  };
}

/**
 * Builds the client-visible comparison set at the publication boundary.
 * Published package prices take precedence over raw supplier amounts. Before a
 * package exists, only fresh offers validated by the trusted live adapter path
 * may be shown.
 */
export function buildClientQuoteComparisonOptions(input: {
  candidates: readonly ClientQuoteSelectionOption[];
  liveOfferKeys: ReadonlySet<string>;
  publishedOptions: readonly PublishedQuoteOptionRecord[];
  publishedPackageId?: string | null;
  requestedByDate: string | null;
}): ClientQuoteSelectionOption[] {
  const candidatesByPersistedOfferId = new Map(
    input.candidates.flatMap((candidate) =>
      candidate.persistedOfferId ? [[candidate.persistedOfferId, candidate] as const] : [],
    ),
  );
  const publishedCandidates = input.publishedOptions.flatMap((publishedOption) => {
    if (input.publishedPackageId && publishedOption.package_id !== input.publishedPackageId) return [];
    const sourceOfferId = publishedOption.source_vendor_quote_offer_id;
    if (!sourceOfferId) {
      return [];
    }

    const candidate = candidatesByPersistedOfferId.get(sourceOfferId);
    if (!candidate) {
      return [];
    }

    const requestedQuantity = Math.max(1, publishedOption.requested_quantity);
    const leadTimeProjection = projectPublishedLeadTime({
      candidate,
      publishedLeadTimeBusinessDays: publishedOption.lead_time_business_days,
      publishedCreatedAt: publishedOption.created_at,
      requestedByDate: input.requestedByDate,
    });
    return [
      {
        ...candidate,
        ...leadTimeProjection,
        key: `published:${publishedOption.id}`,
        selectionTarget: {
          kind: "published_quote_option" as const,
          packageId: publishedOption.package_id,
          optionId: publishedOption.id,
        },
        requestedQuantity,
        unitPriceUsd: publishedOption.published_price_usd / requestedQuantity,
        totalPriceUsd: publishedOption.published_price_usd,
        laneLabel: publishedOption.label,
        notes: publishedOption.comparison_summary,
        quoteResultRawPayload: null,
        rawPayload: null,
      },
    ];
  });

  if (input.publishedPackageId || input.publishedOptions.length > 0) {
    return publishedCandidates;
  }

  return input.candidates.filter((candidate) => input.liveOfferKeys.has(candidate.key));
}

type WorkspacePublication = Pick<
  ClientQuoteWorkspaceItem,
  "publishedQuotePackageId" | "publishedQuoteOptions" | "publishedQuoteSelection"
>;
type WorkspaceSelectionState = Pick<ClientQuoteWorkspaceItem, "job"> & WorkspacePublication;

export function currentPackageId(item: WorkspacePublication | null | undefined) {
  return item?.publishedQuotePackageId ?? item?.publishedQuoteSelection?.package_id ?? null;
}

export function hasPublishedQuotePackage(item: WorkspacePublication | null | undefined) {
  return Boolean(currentPackageId(item) || item?.publishedQuoteOptions?.length || item?.publishedQuoteSelection);
}

// Unavailable rows and the counts explaining them belong to the buyer's
// package too. Keep the raw diagnostics separate for ingestion checks.
export function buildClientComparisonDiagnostics(
  diagnostics: QuoteDiagnostics,
  item: WorkspacePublication | null | undefined,
): QuoteDiagnostics {
  if (!hasPublishedQuotePackage(item)) return diagnostics;
  const packageId = currentPackageId(item);

  const excludedOffers = diagnostics.excludedOffers.flatMap((offer) => {
    const published = offer.offerId && item?.publishedQuoteOptions?.find((option) =>
      (!packageId || option.package_id === packageId) &&
      option.source_vendor_quote_id === offer.vendorQuoteResultId &&
      option.source_vendor_quote_offer_id === offer.offerId,
    );
    return published ? [{ ...offer, laneLabel: published.label }] : [];
  });
  return {
    ...diagnostics,
    excludedOffers,
    excludedOfferCount: excludedOffers.length,
    excludedReasonCounts: buildExcludedReasonCounts(excludedOffers),
  };
}

export function getQuoteSelectionPrompt(hasPublishedPackage: boolean) {
  return hasPublishedPackage ? "Choose a package option to continue" : "Choose a quote to continue";
}

export function getQuoteOptionsReason({ loadFailed, loading, hasPublishedPackage, promptSuffix = "" }: {
  loadFailed: boolean;
  loading: boolean;
  hasPublishedPackage: boolean;
  promptSuffix?: string;
}) {
  if (loadFailed) return "Unable to load quote options. Please try again.";
  if (loading) return "Loading quote options…";
  return `${getQuoteSelectionPrompt(hasPublishedPackage)}${promptSuffix}`;
}

/** A published package owns selection; its source offer is never a fallback. */
export function resolveWorkspaceSelectionIds(
  item: WorkspaceSelectionState | null | undefined,
  legacyOfferId = item?.job.selected_vendor_quote_offer_id,
) {
  const hasPublishedPackage = hasPublishedQuotePackage(item);
  return {
    selectedOfferId: hasPublishedPackage ? null : legacyOfferId,
    selectedPublishedOptionId: item?.publishedQuoteSelection?.option_id,
  };
}

export function resolveWorkspaceStoredQuoteSelection(
  options: readonly ClientQuoteSelectionOption[],
  item: WorkspaceSelectionState | null | undefined,
  legacyOfferId = item?.job.selected_vendor_quote_offer_id,
) {
  const { selectedOfferId, selectedPublishedOptionId } = resolveWorkspaceSelectionIds(item, legacyOfferId);
  return resolveStoredQuoteSelection(options, selectedOfferId, selectedPublishedOptionId);
}

function resolveWorkspaceSelection(
  item: ClientQuoteWorkspaceItem,
  liveOfferKeysOf: (candidates: readonly ClientQuoteSelectionOption[]) => ReadonlySet<string>,
) {
  const requestedByDate = item.summary?.requestedByDate ?? item.job.requested_by_date ?? null;
  const vendorQuotes = item.part?.vendorQuotes ?? [];
  const publishedOptions = item.publishedQuoteOptions ?? [];
  const candidates = buildClientQuoteSelectionOptions({
    vendorQuotes,
    publishedOptions,
    requestedByDate,
    vendorLabels: buildVendorLabelMap(vendorQuotes.map((quote) => quote.vendor)),
  });
  const options = buildClientQuoteComparisonOptions({
    candidates,
    liveOfferKeys: liveOfferKeysOf(candidates),
    publishedPackageId: currentPackageId(item),
    publishedOptions,
    requestedByDate,
  });

  return {
    options,
    ...resolveWorkspaceStoredQuoteSelection(options, item),
  };
}

/** Workspaces and review surfaces share package selection precedence and pricing. */
export function resolveWorkspaceQuoteSelection(item: ClientQuoteWorkspaceItem) {
  return resolveWorkspaceSelection(item, (candidates) => new Set(candidates.map((candidate) => candidate.key)));
}

/**
 * The comparison set the part page shows a client: published package options, else only the offers
 * `buildClientSourcingResult` admits as trusted, current live offers. Unpublished offers outside that boundary
 * (simulated, stale, uncertified, another quantity, or older than the reviewed requirement) are left out.
 */
export function resolveClientVisibleWorkspaceQuoteSelection(item: ClientQuoteWorkspaceItem, now: Date = new Date()) {
  return resolveWorkspaceSelection(item, (candidates) => {
    // Only the live-offer admission is used, so capability profiles are not needed.
    const result = buildClientSourcingResult({
      part: item.part,
      profiles: [],
      liveOffers: candidates.map((candidate) => ({ ...candidate, offerKey: candidate.key })),
      automaticCollectionEnabled: false,
      now,
    });
    return new Set(result.outcome === "live_offers_available" ? result.liveOfferKeys : []);
  });
}

function isTrustedLiveAdapterOffer(offer: SourcingLiveOfferCandidate) {
  if (!offer.vendorStatus || !LIVE_OFFER_STATUSES.has(offer.vendorStatus)) {
    return false;
  }

  if (!offer.quoteUrl?.startsWith("https://")) {
    return false;
  }

  if (!CERTIFIED_LIVE_OFFER_VENDOR_SET.has(offer.vendorKey)) {
    return false;
  }

  const payload = asRecord(offer.quoteResultRawPayload);
  if (!payload || payload.mode === "simulate" || payload.detectedFlow === "simulate") {
    return false;
  }

  if (offer.vendorKey === "xometry") {
    return (
      typeof payload.automationVersion === "string" &&
      payload.automationVersion.startsWith("xometry-worker-")
    );
  }

  return false;
}

function isCurrentLiveOffer(
  offer: SourcingLiveOfferCandidate,
  requirement: SupportedRequirement,
  now: Date,
) {
  if (!isTrustedLiveAdapterOffer(offer)) {
    return false;
  }

  const collectionTimestamp =
    offer.quoteDateIso ?? offer.offerCreatedAt ?? offer.quoteResultCreatedAt;
  if (!collectionTimestamp) {
    return false;
  }

  const quotedAt = new Date(collectionTimestamp).getTime();
  const ageMs = now.getTime() - quotedAt;
  if (
    !Number.isFinite(quotedAt) ||
    ageMs < 0 ||
    ageMs > LIVE_OFFER_MAX_AGE_MS ||
    offer.requestedQuantity !== requirement.quantity
  ) {
    return false;
  }

  if (!requirement.reviewedAt) {
    return true;
  }

  const payload = asRecord(offer.quoteResultRawPayload);
  const capturedAt =
    typeof payload?.requirementCapturedAt === "string"
      ? payload.requirementCapturedAt
      : offer.quoteResultCreatedAt;
  if (!capturedAt) {
    return false;
  }

  const reviewedAt = new Date(requirement.reviewedAt).getTime();
  const requirementCapturedAt = new Date(capturedAt).getTime();
  return (
    Number.isFinite(reviewedAt) &&
    Number.isFinite(requirementCapturedAt) &&
    requirementCapturedAt >= reviewedAt
  );
}

function isPlaceholderMaterial(material: string | null): boolean {
  return material?.trim().toLowerCase() === "unknown material";
}

const NATIVE_CAD_FILE_PATTERN = /\.(sldprt|sldasm)$/i;

/** Presentation only: a native part whose STEP is still on its way is not asked for a STEP. */
function resolveNativeConversionStatus(
  part: PartAggregate,
  status: NativeConversionStatus | null | undefined,
): Extract<ClientSourcingResult, { outcome: "unsupported_package" }> | null {
  if (!part.cadFile || !NATIVE_CAD_FILE_PATTERN.test(part.cadFile.original_name) || !status || status === "failed") {
    return null;
  }

  const generating = status === "queued" || status === "claimed" || status === "loading";
  return {
    outcome: "unsupported_package",
    reason: "step_converting",
    title: generating ? "Generating STEP from SolidWorks\u2026" : "Checking converted STEP\u2026",
    explanation: generating
      ? "The converted STEP model is being generated from the SolidWorks file."
      : "The converted STEP model is being checked before provider guidance is shown.",
    nextAction: "No action needed; this updates when conversion finishes.",
  };
}

function resolveSupportedRequirement(
  part: PartAggregate | null,
  nativeConversionStatus?: NativeConversionStatus | null,
): SupportedRequirement | Exclude<ClientSourcingResult, { outcome: "live_offers_available" | "provider_recommendations_available" }> {
  if (!part) {
    return {
      outcome: "unsupported_package",
      reason: "part_not_ready",
      title: "Requirements are still being prepared",
      explanation: "OverDrafter needs a resolved part record before it can recommend providers.",
      nextAction: "Wait for extraction to finish, then review the part requirements.",
    };
  }

  const ownCadIsStep = isStepFileName(part.cadFile?.original_name);
  const hasDerivedStep = isStepFileName(part.derivedStepFile?.original_name);
  if (!ownCadIsStep && hasDerivedStep && !acceptsNativeDerivedStep()) {
    return {
      outcome: "unsupported_package",
      reason: "step_required",
      title: "Converted STEP can't be quoted yet",
      explanation: "The STEP converted from the SolidWorks file can't be quoted yet.",
      nextAction: "Upload a STEP file of this part to quote it now.",
    };
  }

  if (!ownCadIsStep && !hasDerivedStep) {
    const converting = resolveNativeConversionStatus(part, nativeConversionStatus);
    if (converting) {
      return converting;
    }

    return {
      outcome: "unsupported_package",
      reason: "step_required",
      title: "A STEP model is required",
      explanation: "The launch workflow supports machined aluminum parts supplied as .step or .stp CAD files, with an optional PDF drawing.",
      nextAction: "Attach a STEP model with the same filename stem as this part.",
    };
  }

  const material =
    part.clientRequirement?.material ??
    part.approvedRequirement?.material ??
    null;
  const normalizedMaterial = normalizeMaterial(material);

  if (!material?.trim() || isPlaceholderMaterial(material)) {
    const extraction = part.clientExtraction;
    // STEP-only uploads have no drawing to extract. Older metadata RPCs also
    // default their lifecycle to uploaded, so do not make those parts wait.
    if (
      extraction?.lifecycle === "queued" ||
      extraction?.lifecycle === "extracting" ||
      (extraction?.lifecycle === "uploaded" && extraction.hasDrawingFile)
    ) {
      return {
        outcome: "unsupported_package",
        reason: "part_not_ready",
        title: "Requirements are still being prepared",
        explanation: "The material is not known yet.",
        nextAction: "Wait for extraction to finish, then review the part requirements.",
      };
    }

    return {
      outcome: "unsupported_package",
      reason: "material_unresolved",
      title: "Confirm the material",
      explanation: "Provider fit cannot be reviewed until the material is known.",
      nextAction: "Set the material to the required aluminum alloy in the request details.",
    };
  }

  if (!normalizedMaterial) {
    return {
      outcome: "unsupported_package",
      reason: "unsupported_material",
      title: "This material is outside the launch scope",
      explanation: `OverDrafter currently supports machined aluminum parts; "${material}" was provided.`,
      nextAction: "Use an aluminum alloy or follow the official provider links outside OverDrafter.",
    };
  }

  const process =
    part.clientRequirement?.process ??
    readApprovedProcess(part);
  const normalizedProcess = normalizeProcess(process);

  if (!process?.trim() || isMachiningProcess(process)) {
    if (!normalizedProcess) {
      return {
        outcome: "unsupported_package",
        reason: "process_unresolved",
        title: "Confirm milling or turning",
        explanation: "The launch workflow supports CNC milling and CNC turning, but the current process is not specific enough to rank provider fit.",
        nextAction: "Choose CNC milling or CNC turning in the request details.",
      };
    }
  }

  if (!normalizedProcess) {
    return {
      outcome: "unsupported_package",
      reason: "unsupported_process",
      title: "This process is outside the launch scope",
      explanation: `OverDrafter currently supports CNC milling and CNC turning; "${process}" was provided.`,
      nextAction: "Select a supported machining process or use a provider's official RFQ flow.",
    };
  }

  const quantity =
    part.clientRequirement?.quantity ??
    part.approvedRequirement?.quantity ??
    part.quantity ??
    1;
  const toleranceInch =
    part.clientRequirement?.tightestToleranceInch ??
    part.approvedRequirement?.tightest_tolerance_inch ??
    null;

  const requirementRevisionTimes = [
    part.approvedRequirement?.updated_at,
    part.clientRequirement?.projectPartProperties?.updatedAt,
  ]
    .filter((value): value is string => typeof value === "string")
    .map((value) => ({ value, timestamp: new Date(value).getTime() }))
    .filter((entry) => Number.isFinite(entry.timestamp))
    .sort((left, right) => right.timestamp - left.timestamp);

  return {
    processType: normalizedProcess,
    material: normalizedMaterial,
    quantity: Math.max(1, quantity),
    reviewedAt: requirementRevisionTimes[0]?.value,
    ...(toleranceInch === null
      ? {}
      : { toleranceRequiredMm: Math.abs(toleranceInch) * 25.4 }),
  };
}

function buildFitReasons(
  profile: VendorCapabilityProfileRecord,
  requirement: SupportedRequirement,
) {
  const reasons = [
    requirement.processType === "cnc_milling"
      ? "Reviewed for CNC milling"
      : "Reviewed for CNC turning",
    "Reviewed capability data includes aluminum",
  ];

  if (requirement.toleranceRequiredMm !== undefined) {
    reasons.push(
      `Reviewed tolerance capability supports ±${(requirement.toleranceRequiredMm / 25.4).toFixed(4)} in`,
    );
  }

  if (profile.domestic_us) {
    reasons.push("US-based provider");
  }

  if (profile.certifications.length > 0) {
    reasons.push(`Capabilities list ${profile.certifications.slice(0, 2).join(" and ")}`);
  }

  return reasons;
}

function profileSupportsMaterial(profile: VendorCapabilityProfileRecord) {
  return profile.materials.some((material) => normalizeMaterial(material) === "aluminum");
}

function profileSupportsTolerance(
  profile: VendorCapabilityProfileRecord,
  toleranceRequiredMm: number | undefined,
) {
  if (toleranceRequiredMm === undefined) {
    return true;
  }

  if (
    profile.tolerance_min_mm !== null &&
    toleranceRequiredMm < profile.tolerance_min_mm
  ) {
    return false;
  }

  return profile.tolerance_min_mm !== null;
}

function buildRecommendations(
  profiles: readonly VendorCapabilityProfileRecord[],
  requirement: SupportedRequirement,
) {
  return profiles
    .flatMap((profile) => {
      const officialRfqUrl = PROVIDER_CATALOG[profile.vendor_name]?.officialRfqUrl;

      if (!officialRfqUrl) {
        return [];
      }

      if (
        !profileSupportsMaterial(profile) ||
        !profileSupportsTolerance(profile, requirement.toleranceRequiredMm)
      ) {
        return [];
      }

      const capabilityScore = scoreCapabilityMatch(
        {
          vendorName: profile.vendor_name,
          processTypes: profile.process_types,
          materials: profile.materials,
          toleranceMinMm: profile.tolerance_min_mm,
          toleranceMaxMm: null,
          maxPartSizeMm: profile.max_part_size_mm,
          minQuantity: profile.min_quantity,
          maxQuantity: profile.max_quantity,
          geographicRegion: profile.geographic_region,
          certifications: profile.certifications,
          qualityScore: profile.quality_score,
          leadTimeReliability: profile.lead_time_reliability,
          costCompetitiveness: profile.cost_competitiveness,
          domesticUs: profile.domestic_us,
        },
        {
          processType: requirement.processType,
          materials: [requirement.material],
          quantity: requirement.quantity,
          toleranceRequiredMm: requirement.toleranceRequiredMm,
        },
      );

      if (capabilityScore === 0) {
        return [];
      }

      const supportingScore =
        (profile.quality_score ?? 0) * 0.4 +
        (profile.lead_time_reliability ?? 0) * 0.35 +
        (profile.cost_competitiveness ?? 0) * 0.25;

      return [{
        vendorName: profile.vendor_name,
        vendorLabel: getVendorDisplayName(profile.vendor_name),
        fitScore: Math.round(capabilityScore * 0.75 + supportingScore * 0.25),
        fitReasons: buildFitReasons(profile, requirement),
        officialRfqUrl,
        capabilityReviewedAt: profile.updated_at,
        provenance: "reviewed_provider_capability_profile" as const,
      }];
    })
    .sort((left, right) =>
      right.fitScore - left.fitScore ||
      left.vendorLabel.localeCompare(right.vendorLabel),
    )
    .slice(0, 3);
}

/**
 * Builds the client-safe sourcing terminal state.
 *
 * Live prices are admitted only from successful live-adapter payloads of
 * production-certified providers (currently Xometry only) quoted within 14
 * days, for the current quantity, and after the
 * latest approved-requirement or client-override revision.
 * All other supported packages
 * degrade to recommendations derived from reviewed capability profiles.
 */
export function buildClientSourcingResult(input: {
  part: PartAggregate | null;
  profiles: readonly VendorCapabilityProfileRecord[];
  liveOffers: readonly SourcingLiveOfferCandidate[];
  automaticCollectionEnabled: boolean;
  capabilityDataAvailable?: boolean;
  nativeConversionStatus?: NativeConversionStatus | null;
  now?: Date;
}): ClientSourcingResult {
  const requirement = resolveSupportedRequirement(input.part, input.nativeConversionStatus);

  if ("outcome" in requirement) {
    return requirement;
  }

  const liveOfferKeys = input.liveOffers
    .filter((offer) =>
      isCurrentLiveOffer(offer, requirement, input.now ?? new Date()),
    )
    .map((offer) => offer.offerKey);
  const liveOfferCount = liveOfferKeys.length;

  if (liveOfferCount > 0) {
    return {
      outcome: "live_offers_available",
      liveOfferCount,
      liveOfferKeys,
      recommendations:
        input.capabilityDataAvailable === false
          ? []
          : buildRecommendations(input.profiles, requirement),
    };
  }

  if (input.capabilityDataAvailable === false) {
    return {
      outcome: "unsupported_package",
      reason: "capability_data_unavailable",
      title: "Provider guidance is temporarily unavailable",
      explanation: "OverDrafter could not load the reviewed capability data needed to rank provider fit.",
      nextAction: "Refresh this page. Your uploaded package and reviewed requirements are preserved.",
    };
  }

  const recommendations = buildRecommendations(input.profiles, requirement);

  if (recommendations.length === 0) {
    return {
      outcome: "unsupported_package",
      reason: "no_reviewed_provider_match",
      title: "No reviewed provider match is available",
      explanation: "The current quantity or tolerance falls outside the reviewed capability data.",
      nextAction: "Adjust the requirement if appropriate or use a provider's official RFQ flow.",
    };
  }

  return {
    outcome: "provider_recommendations_available",
    reason: input.automaticCollectionEnabled
      ? "automatic_collection_fallback"
      : "free_preview",
    recommendations,
  };
}
