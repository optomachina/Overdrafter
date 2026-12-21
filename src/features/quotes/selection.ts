import { addBusinessDays, format, isValid, parse, parseISO, startOfDay } from "date-fns";
import type { VendorName, VendorStatus, Json } from "@/integrations/supabase/types";
import type {
  PublishedQuoteOptionRecord,
  QuoteDiagnostics,
  QuotePlotExclusionReason,
  VendorQuoteAggregate,
} from "@/features/quotes/types";
import { resolveProviderNotes } from "@/features/quotes/provider-notes";
import { formatVendorName, getImportedVendorOffers } from "@/features/quotes/utils";

export type QuotePreset = "balanced" | "cheapest" | "fastest" | "domestic" | "balanced_domestic" | "balanced_global" | "cheapest_domestic" | "fastest_domestic" | "cheapest_global" | "fastest_global";
export type QuotePresetScope = "domestic" | "global";
export type QuotePresetMode = "balanced" | "cheapest" | "fastest";

export type DomesticStatus = "domestic" | "foreign" | "unknown";

export type ClientQuoteSelectionTarget =
  | { kind: "published_quote_option"; packageId: string; optionId: string }
  | { kind: "vendor_quote_offer"; offerId: string };

export type ClientQuoteSelectionOption = {
  key: string;
  offerId: string;
  persistedOfferId: string | null;
  selectionTarget?: ClientQuoteSelectionTarget | null;
  vendorKey: VendorName;
  vendorQuoteResultId: string;
  vendorStatus?: VendorStatus;
  vendorLabel: string;
  supplier: string;
  requestedQuantity: number;
  unitPriceUsd: number;
  totalPriceUsd: number;
  leadTimeBusinessDays: number | null;
  resolvedDeliveryDate: string | null;
  domesticStatus: DomesticStatus;
  geographicOrigin: DomesticStatus;
  excluded: boolean;
  dueDateEligible: boolean;
  eligible: boolean;
  isSelectable: boolean;
  expedite: boolean;
  shipReceiveBy: string | null;
  dueDate: string | null;
  quoteDateIso: string | null;
  validUntil?: string | null;
  invalidatedAt?: string | null;
  offerCreatedAt?: string;
  quoteUrl?: string | null;
  quoteResultCreatedAt?: string;
  quoteResultUpdatedAt?: string;
  quoteResultRawPayload?: Json;
  sourcing: string | null;
  tier: string | null;
  laneLabel: string | null;
  process: string | null;
  material: string | null;
  finish: string | null;
  tightestTolerance: string | null;
  notes: string | null;
  /**
   * Offer notes that the worker marked as copied from the provider's own page
   * (`raw_payload.notesSource === "provider"`); null otherwise. The only field the customer
   * "Provider notes" block may render. `notes` itself can hold worker automation text.
   */
  providerNotes?: string | null;
  rawPayload: Json | null;
};

export type BulkSelectionChange = {
  jobId: string;
  previousOfferId: string | null;
  appliedOfferId: string;
};

export type BulkPresetSelectionResult = {
  nextSelectedOfferIdsByJobId: Record<string, string | null>;
  changes: BulkSelectionChange[];
  unavailableJobIds: string[];
};

export type BulkPresetRevertResult = {
  nextSelectedOfferIdsByJobId: Record<string, string | null>;
  restoredJobIds: string[];
};

export type QuoteSelectionSummary = {
  totalPriceUsd: number;
  selectedCount: number;
  domesticCount: number;
  foreignCount: number;
  unknownCount: number;
};

export type ClientQuoteSelectionResult = {
  options: ClientQuoteSelectionOption[];
  diagnostics: QuoteDiagnostics;
};

type NormalizedOfferInput = {
  publishedOptions?: readonly PublishedQuoteOptionRecord[];
  quote: VendorQuoteAggregate;
  requestedByDate: string | null;
  excludedVendorKeys: Set<VendorName>;
  vendorLabels: Map<VendorName, string>;
  now: Date;
};

type QuoteOptionBuildResult = {
  options: ClientQuoteSelectionOption[];
  rawOfferCount: number;
  excludedOffers: QuoteDiagnostics["excludedOffers"];
};

type ParsedNumericField = {
  value: number | null;
  reason: QuotePlotExclusionReason | null;
};

const EXPEDITE_PATTERNS = [/\bexped/i, /\brush\b/i, /\bpriority\b/i, /\bfast\b/i];

const DATE_FORMATS = [
  "yyyy-MM-dd",
  "yyyy/M/d",
  "M/d/yyyy",
  "M/d/yy",
  "MM/dd/yyyy",
  "MM/dd/yy",
  "MMM d yyyy",
  "MMM d, yyyy",
  "MMMM d yyyy",
  "MMMM d, yyyy",
  "MMM d",
  "MMMM d",
] as const;

function parseLooseDate(value: string | null | undefined, now: Date): Date | null {
  if (!value) {
    return null;
  }

  const trimmed = value.trim();

  if (!trimmed) {
    return null;
  }

  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const parsed = parseISO(trimmed.slice(0, 10));
    return isValid(parsed) ? startOfDay(parsed) : null;
  }

  for (const formatString of DATE_FORMATS) {
    const parsed = parse(trimmed, formatString, now);

    if (!isValid(parsed)) {
      continue;
    }

    if (formatString === "MMM d" || formatString === "MMMM d") {
      const withCurrentYear = startOfDay(parsed);
      if (withCurrentYear < startOfDay(now)) {
        return startOfDay(
          parse(`${trimmed} ${now.getFullYear() + 1}`, `${formatString} yyyy`, now),
        );
      }
    }

    return startOfDay(parsed);
  }

  return null;
}

function formatDateValue(value: Date | null): string | null {
  return value ? format(value, "yyyy-MM-dd") : null;
}

/**
 * Resolves only an offer's explicit receive-by or due-date value. Invalid or
 * absent fixed-date text returns null instead of falling back to lead time.
 */
export function resolveOfferFixedDeliveryDate(input: {
  shipReceiveBy: string | null;
  dueDate: string | null;
  now?: Date;
}): string | null {
  const now = input.now ?? new Date();
  return formatDateValue(
    parseLooseDate(input.shipReceiveBy, now) ?? parseLooseDate(input.dueDate, now),
  );
}

function resolveOfferDeliveryDate(input: {
  shipReceiveBy: string | null;
  dueDate: string | null;
  quoteDateIso: string | null;
  leadTimeBusinessDays: number | null;
  now?: Date;
}): string | null {
  const now = input.now ?? new Date();
  const fixedDeliveryDate = resolveOfferFixedDeliveryDate({
    shipReceiveBy: input.shipReceiveBy,
    dueDate: input.dueDate,
    now,
  });

  if (fixedDeliveryDate) {
    return fixedDeliveryDate;
  }

  if (input.leadTimeBusinessDays === null || input.leadTimeBusinessDays === undefined) {
    return null;
  }

  const leadTimeBusinessDays = Math.max(0, Math.trunc(input.leadTimeBusinessDays));
  const quoteDate = parseLooseDate(input.quoteDateIso, now) ?? startOfDay(now);

  return formatDateValue(addBusinessDays(quoteDate, leadTimeBusinessDays));
}

export function resolveDomesticStatus(input: {
  geographicOrigin: unknown;
}): DomesticStatus {
  return input.geographicOrigin === "domestic" || input.geographicOrigin === "foreign"
    ? input.geographicOrigin
    : "unknown";
}

function resolveExpedite(input: {
  laneLabel: string | null;
  tier: string | null;
  notes: string | null;
}): boolean {
  const blob = [input.laneLabel, input.tier, input.notes].filter(Boolean).join(" ");
  return EXPEDITE_PATTERNS.some((pattern) => pattern.test(blob));
}

function compareDateString(left: string | null, right: string | null): number {
  if (left === right) {
    return 0;
  }

  if (left === null) {
    return 1;
  }

  if (right === null) {
    return -1;
  }

  return left.localeCompare(right);
}

function compareNumber(left: number | null, right: number | null): number {
  if (left === right) {
    return 0;
  }

  if (left === null) {
    return 1;
  }

  if (right === null) {
    return -1;
  }

  return left - right;
}

function parseCurrencyField(
  value: number | string | null | undefined,
  missingReason: QuotePlotExclusionReason,
  invalidReason: QuotePlotExclusionReason,
): ParsedNumericField {
  if (value === null || value === undefined) {
    return { value: null, reason: missingReason };
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? { value, reason: null } : { value: null, reason: invalidReason };
  }

  const trimmed = value.trim();

  if (!trimmed) {
    return { value: null, reason: missingReason };
  }

  const normalized = trimmed.replace(/[$,\s]/g, "");

  if (!normalized) {
    return { value: null, reason: missingReason };
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? { value: parsed, reason: null } : { value: null, reason: invalidReason };
}

function parseLeadTimeField(value: number | string | null | undefined): ParsedNumericField {
  if (value === null || value === undefined) {
    return { value: null, reason: null };
  }

  if (typeof value === "number") {
    return Number.isFinite(value)
      ? { value: Math.max(0, Math.trunc(value)), reason: null }
      : { value: null, reason: "invalid_lead_time_format" };
  }

  const trimmed = value.trim();

  if (!trimmed) {
    return { value: null, reason: null };
  }

  const direct = Number(trimmed);
  if (Number.isFinite(direct)) {
    return { value: Math.max(0, Math.trunc(direct)), reason: null };
  }

  const match = trimmed.match(/-?\d+(?:\.\d+)?/);

  if (!match) {
    return { value: null, reason: "invalid_lead_time_format" };
  }

  const parsed = Number(match[0]);
  return Number.isFinite(parsed)
    ? { value: Math.max(0, Math.trunc(parsed)), reason: null }
    : { value: null, reason: "invalid_lead_time_format" };
}

export function buildExcludedReasonCounts(
  excludedOffers: QuoteDiagnostics["excludedOffers"],
): QuoteDiagnostics["excludedReasonCounts"] {
  const reasonCounts = new Map<QuotePlotExclusionReason, number>();

  excludedOffers.forEach((offer) => {
    offer.reasons.forEach((reason) => {
      reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
    });
  });

  return [...reasonCounts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((left, right) => right.count - left.count || left.reason.localeCompare(right.reason));
}

export function formatQuotePlotExclusionReason(reason: QuotePlotExclusionReason): string {
  switch (reason) {
    case "missing_unit_price":
      return "Missing unit price";
    case "missing_total_price":
      return "Missing total price";
    case "invalid_unit_price_format":
      return "Invalid unit price format";
    case "invalid_total_price_format":
      return "Invalid total price format";
    case "invalid_lead_time_format":
      return "Invalid lead time format";
    case "missing_persisted_offer_id":
      return "Offer row was not materialized";
    default:
      return reason;
  }
}

export function summarizeQuoteDiagnostics(diagnostics: QuoteDiagnostics): string | null {
  if (diagnostics.excludedOfferCount === 0) {
    return null;
  }

  const topReasons = diagnostics.excludedReasonCounts
    .slice(0, 2)
    .map((entry) => `${formatQuotePlotExclusionReason(entry.reason)} (${entry.count})`);

  if (topReasons.length === 0) {
    return `${diagnostics.excludedOfferCount} quote lanes were excluded before plotting.`;
  }

  return `${diagnostics.excludedOfferCount} quote lanes were excluded before plotting: ${topReasons.join(", ")}.`;
}

function defaultDisplayComparator(
  left: ClientQuoteSelectionOption,
  right: ClientQuoteSelectionOption,
): number {
  if (left.excluded !== right.excluded) {
    return left.excluded ? 1 : -1;
  }

  if (left.eligible !== right.eligible) {
    return left.eligible ? -1 : 1;
  }

  if (left.totalPriceUsd !== right.totalPriceUsd) {
    return left.totalPriceUsd - right.totalPriceUsd;
  }

  const leadTimeComparison = compareNumber(left.leadTimeBusinessDays, right.leadTimeBusinessDays);
  if (leadTimeComparison !== 0) {
    return leadTimeComparison;
  }

  return left.vendorLabel.localeCompare(right.vendorLabel);
}

function fastestComparator(
  left: ClientQuoteSelectionOption,
  right: ClientQuoteSelectionOption,
): number {
  const deliveryComparison = compareDateString(left.resolvedDeliveryDate, right.resolvedDeliveryDate);

  if (deliveryComparison !== 0) {
    return deliveryComparison;
  }

  const leadTimeComparison = compareNumber(left.leadTimeBusinessDays, right.leadTimeBusinessDays);

  if (leadTimeComparison !== 0) {
    return leadTimeComparison;
  }

  if (left.totalPriceUsd !== right.totalPriceUsd) {
    return left.totalPriceUsd - right.totalPriceUsd;
  }

  return left.vendorLabel.localeCompare(right.vendorLabel);
}

function cheapestComparator(
  left: ClientQuoteSelectionOption,
  right: ClientQuoteSelectionOption,
): number {
  if (left.totalPriceUsd !== right.totalPriceUsd) {
    return left.totalPriceUsd - right.totalPriceUsd;
  }

  const leadTimeComparison = compareNumber(left.leadTimeBusinessDays, right.leadTimeBusinessDays);

  if (leadTimeComparison !== 0) {
    return leadTimeComparison;
  }

  return left.vendorLabel.localeCompare(right.vendorLabel);
}

function getDeliverySortValue(option: ClientQuoteSelectionOption): number {
  if (option.leadTimeBusinessDays !== null) {
    return option.leadTimeBusinessDays;
  }

  if (option.resolvedDeliveryDate) {
    return Date.parse(option.resolvedDeliveryDate);
  }

  return Number.POSITIVE_INFINITY;
}

function getParetoOptimalQuoteOptionKey(
  options: readonly ClientQuoteSelectionOption[],
): string | null {
  const candidates = options.filter((option) => option.eligible && option.isSelectable);

  if (candidates.length === 0) {
    return null;
  }

  const paretoFront = candidates.filter((candidate) =>
    !candidates.some((other) => {
      if (other.key === candidate.key) {
        return false;
      }

      const otherDelivery = getDeliverySortValue(other);
      const candidateDelivery = getDeliverySortValue(candidate);
      const noWorse =
        other.totalPriceUsd <= candidate.totalPriceUsd && otherDelivery <= candidateDelivery;
      const strictlyBetter =
        other.totalPriceUsd < candidate.totalPriceUsd || otherDelivery < candidateDelivery;

      return noWorse && strictlyBetter;
    })
  );

  const sortedByPrice = [...candidates].sort(cheapestComparator);
  const sortedBySpeed = [...candidates].sort(fastestComparator);
  const priceRank = new Map(sortedByPrice.map((option, index) => [option.key, index]));
  const speedRank = new Map(sortedBySpeed.map((option, index) => [option.key, index]));

  const best = [...paretoFront].sort((left, right) => {
    const leftPriceRank = priceRank.get(left.key) ?? Number.MAX_SAFE_INTEGER;
    const rightPriceRank = priceRank.get(right.key) ?? Number.MAX_SAFE_INTEGER;
    const leftSpeedRank = speedRank.get(left.key) ?? Number.MAX_SAFE_INTEGER;
    const rightSpeedRank = speedRank.get(right.key) ?? Number.MAX_SAFE_INTEGER;
    const leftWorstRank = Math.max(leftPriceRank, leftSpeedRank);
    const rightWorstRank = Math.max(rightPriceRank, rightSpeedRank);

    if (leftWorstRank !== rightWorstRank) {
      return leftWorstRank - rightWorstRank;
    }

    const leftBalanceGap = Math.abs(leftPriceRank - leftSpeedRank);
    const rightBalanceGap = Math.abs(rightPriceRank - rightSpeedRank);

    if (leftBalanceGap !== rightBalanceGap) {
      return leftBalanceGap - rightBalanceGap;
    }

    const leftScore = leftPriceRank + leftSpeedRank;
    const rightScore = rightPriceRank + rightSpeedRank;

    if (leftScore !== rightScore) {
      return leftScore - rightScore;
    }

    return cheapestComparator(left, right);
  })[0];

  return best?.key ?? null;
}

function balancedComparator(
  left: ClientQuoteSelectionOption,
  right: ClientQuoteSelectionOption,
  balancedKey: string | null,
): number {
  const leftIsBalanced = left.key === balancedKey;
  const rightIsBalanced = right.key === balancedKey;

  if (leftIsBalanced !== rightIsBalanced) {
    return leftIsBalanced ? -1 : 1;
  }

  const leftScore = left.totalPriceUsd + getDeliverySortValue(left);
  const rightScore = right.totalPriceUsd + getDeliverySortValue(right);

  if (leftScore !== rightScore) {
    return leftScore - rightScore;
  }

  return cheapestComparator(left, right);
}

function domesticComparator(
  left: ClientQuoteSelectionOption,
  right: ClientQuoteSelectionOption,
): number {
  const domesticRank = (value: DomesticStatus) => {
    switch (value) {
      case "domestic":
        return 0;
      case "unknown":
        return 1;
      case "foreign":
      default:
        return 2;
    }
  };

  const rankComparison = domesticRank(left.domesticStatus) - domesticRank(right.domesticStatus);

  if (rankComparison !== 0) {
    return rankComparison;
  }

  return cheapestComparator(left, right);
}

function isPresetCandidate(option: ClientQuoteSelectionOption, preset: QuotePreset): boolean {
  if (!option.eligible || !option.isSelectable) {
    return false;
  }

  if (preset === "domestic" || preset === "cheapest_domestic" || preset === "fastest_domestic") {
    return option.domesticStatus === "domestic";
  }

  return true;
}

// Manual intake accepts a total without a unit price. Recover that source only for
// the matching publication. The comparison still projects each option’s published
// price, never this intermediate supplier amount. Do not change the stored offer.
function manualUnitPrice(
  { quote, publishedOptions }: NormalizedOfferInput,
  offer: VendorQuoteAggregate["offers"][number] | undefined,
  total: number | null,
): number | null {
  const payload = quote.raw_payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      (payload.source !== "manual-quote-intake" && payload.source !== "manual-quote-admin-inbox") ||
      !offer?.id || offer.vendor_quote_result_id !== quote.id || offer.unit_price_usd !== null ||
      total === null || total <= 0 || !Number.isSafeInteger(quote.requested_quantity) || quote.requested_quantity <= 0) {
    return null;
  }

  const linked = publishedOptions?.filter((option) => option.source_vendor_quote_offer_id === offer.id);
  if (!linked?.length || !linked.every((option) =>
    option.source_vendor_quote_id === quote.id &&
    option.requested_quantity === quote.requested_quantity &&
    Number.isFinite(option.published_price_usd) && option.published_price_usd > 0
  )) {
    return null;
  }
  return total / quote.requested_quantity;
}

function buildOptionRecords(input: NormalizedOfferInput): QuoteOptionBuildResult {
  const { quote, requestedByDate, excludedVendorKeys, vendorLabels, now } = input;
  const rawOfferRecords = quote.offers.length > 0 ? quote.offers : null;

  const importedOffers =
    rawOfferRecords === null
      ? getImportedVendorOffers(quote)
      : rawOfferRecords.map((offer) => ({
          id: offer.id,
          offerId: offer.offer_key,
          requestedQuantity: quote.requested_quantity,
          supplier: offer.supplier,
          laneLabel: offer.lane_label,
          sourcing: offer.sourcing,
          geographicOrigin: offer.geographic_origin,
          tier: offer.tier,
          quoteRef: offer.quote_ref,
          quoteDateIso: offer.quote_date,
          validUntil: offer.valid_until ?? null,
          invalidatedAt: offer.invalidated_at ?? null,
          totalPriceUsd: offer.total_price_usd as number | string | null,
          unitPriceUsd: offer.unit_price_usd as number | string | null,
          leadTimeBusinessDays: offer.lead_time_business_days as number | string | null,
          shipReceiveBy: offer.ship_receive_by,
          dueDate: offer.due_date,
          process: offer.process,
          material: offer.material,
          finish: offer.finish,
          tightestTolerance: offer.tightest_tolerance,
          toleranceSource: offer.tolerance_source,
          threadCallouts: offer.thread_callouts,
          threadMatchNotes: offer.thread_match_notes,
          notes: offer.notes,
        }));

  const options: ClientQuoteSelectionOption[] = [];
  const excludedOffers: QuoteDiagnostics["excludedOffers"] = [];

  importedOffers.forEach((offer) => {
    const reasons: QuotePlotExclusionReason[] = [];
    const rawOfferRecord = rawOfferRecords?.find((record) => record.id === offer.id);
    const totalPrice = parseCurrencyField(
      offer.totalPriceUsd,
      "missing_total_price",
      "invalid_total_price_format",
    );
    const unitPrice = parseCurrencyField(
      offer.unitPriceUsd ?? manualUnitPrice(input, rawOfferRecord, totalPrice.value),
      "missing_unit_price",
      "invalid_unit_price_format",
    );
    const leadTime = parseLeadTimeField(offer.leadTimeBusinessDays);

    if (unitPrice.reason) {
      reasons.push(unitPrice.reason);
    }

    if (totalPrice.reason) {
      reasons.push(totalPrice.reason);
    }

    if (leadTime.reason) {
      reasons.push(leadTime.reason);
    }

    if (!offer.id) {
      reasons.push("missing_persisted_offer_id");
    }

    if (reasons.length > 0) {
      excludedOffers.push({
        vendorQuoteResultId: quote.id,
        vendorKey: quote.vendor,
        offerId: offer.id,
        offerKey: offer.offerId || null,
        supplier: offer.supplier || null,
        laneLabel: offer.laneLabel,
        reasons: [...new Set(reasons)],
      });
      return;
    }

    const rawPayload = rawOfferRecord?.raw_payload ?? quote.raw_payload;
    const resolvedDeliveryDate = resolveOfferDeliveryDate({
      shipReceiveBy: offer.shipReceiveBy,
      dueDate: offer.dueDate,
      quoteDateIso: offer.quoteDateIso,
      leadTimeBusinessDays: leadTime.value,
      now,
    });
    const dueDateEligible =
      requestedByDate === null
        ? true
        : resolvedDeliveryDate !== null && resolvedDeliveryDate <= requestedByDate;
    // Preserve unknown validity for legacy rows, but never offer an explicitly
    // expired or malformed deadline as selectable. Match the server's inclusive bound.
    const commerciallyValid = offer.validUntil == null || Date.parse(offer.validUntil) >= now.getTime();
    const isSelectable = Boolean(offer.id) && !offer.invalidatedAt && commerciallyValid;

    options.push({
      key: offer.id ?? `${quote.id}:${offer.offerId}`,
      offerId: offer.offerId,
      persistedOfferId: offer.id,
      selectionTarget: offer.id
        ? { kind: "vendor_quote_offer", offerId: offer.id }
        : null,
      vendorKey: quote.vendor,
      vendorQuoteResultId: quote.id,
      vendorStatus: quote.status,
      vendorLabel: vendorLabels.get(quote.vendor) ?? "Vendor",
      supplier: offer.supplier,
      requestedQuantity: offer.requestedQuantity,
      unitPriceUsd: unitPrice.value ?? 0,
      totalPriceUsd: totalPrice.value ?? 0,
      leadTimeBusinessDays: leadTime.value,
      resolvedDeliveryDate,
      domesticStatus: resolveDomesticStatus({ geographicOrigin: offer.geographicOrigin }),
      geographicOrigin: resolveDomesticStatus({ geographicOrigin: offer.geographicOrigin }),
      excluded: excludedVendorKeys.has(quote.vendor),
      dueDateEligible,
      eligible: dueDateEligible && !excludedVendorKeys.has(quote.vendor) && isSelectable,
      isSelectable,
      expedite: resolveExpedite({
        laneLabel: offer.laneLabel,
        tier: offer.tier,
        notes: offer.notes,
      }),
      shipReceiveBy: offer.shipReceiveBy,
      dueDate: offer.dueDate,
      quoteDateIso: offer.quoteDateIso,
      validUntil: offer.validUntil,
      invalidatedAt: offer.invalidatedAt,
      ...(rawOfferRecord?.created_at
        ? { offerCreatedAt: rawOfferRecord.created_at }
        : {}),
      quoteUrl: quote.quote_url,
      quoteResultCreatedAt: quote.created_at,
      quoteResultUpdatedAt: quote.updated_at,
      quoteResultRawPayload: quote.raw_payload,
      sourcing: offer.sourcing,
      tier: offer.tier,
      laneLabel: offer.laneLabel,
      process: offer.process,
      material: offer.material,
      finish: offer.finish,
      tightestTolerance: offer.tightestTolerance,
      notes: offer.notes,
      providerNotes: resolveProviderNotes(offer.notes, rawOfferRecord?.raw_payload),
      rawPayload,
    } satisfies ClientQuoteSelectionOption);
  });

  return {
    options: options.sort(defaultDisplayComparator),
    rawOfferCount: importedOffers.length,
    excludedOffers,
  };
}

export function buildVendorLabelMap(vendorKeys: readonly VendorName[]): Map<VendorName, string> {
  const sortedKeys = [...new Set(vendorKeys)].sort();

  return new Map(
    sortedKeys.map((vendorKey) => [vendorKey, formatVendorName(vendorKey)] as const),
  );
}

export function buildClientQuoteSelectionResult(input: {
  publishedOptions?: readonly PublishedQuoteOptionRecord[];
  vendorQuotes: VendorQuoteAggregate[];
  requestedByDate?: string | null;
  excludedVendorKeys?: readonly VendorName[];
  vendorLabels?: Map<VendorName, string>;
  now?: Date;
}): ClientQuoteSelectionResult {
  const vendorLabels =
    input.vendorLabels ?? buildVendorLabelMap(input.vendorQuotes.map((quote) => quote.vendor));
  const excludedVendorKeys = new Set(input.excludedVendorKeys ?? []);
  const now = input.now ?? new Date();

  const results = input.vendorQuotes.map((quote) =>
    buildOptionRecords({
      quote,
      publishedOptions: input.publishedOptions,
      requestedByDate: input.requestedByDate ?? null,
      excludedVendorKeys,
      vendorLabels,
      now,
    }),
  );

  const options = results.flatMap((result) => result.options).sort(defaultDisplayComparator);
  const excludedOffers = results.flatMap((result) => result.excludedOffers);

  return {
    options,
    diagnostics: {
      rawQuoteRowCount: input.vendorQuotes.length,
      rawOfferCount: results.reduce((total, result) => total + result.rawOfferCount, 0),
      plottableOfferCount: options.length,
      excludedOfferCount: excludedOffers.length,
      excludedOffers,
      excludedReasonCounts: buildExcludedReasonCounts(excludedOffers),
    },
  };
}

export function buildClientQuoteSelectionOptions(input: {
  publishedOptions?: readonly PublishedQuoteOptionRecord[];
  vendorQuotes: VendorQuoteAggregate[];
  requestedByDate?: string | null;
  excludedVendorKeys?: readonly VendorName[];
  vendorLabels?: Map<VendorName, string>;
  now?: Date;
}): ClientQuoteSelectionOption[] {
  return buildClientQuoteSelectionResult(input).options;
}

export function sortQuoteOptionsForPreset(
  options: readonly ClientQuoteSelectionOption[],
  preset: QuotePreset,
): ClientQuoteSelectionOption[] {
  const comparator = getPresetComparator(preset, options);

  const candidates = options.filter((option) => isPresetCandidate(option, preset)).sort(comparator);
  const fallbacks = options.filter((option) => !isPresetCandidate(option, preset)).sort(defaultDisplayComparator);

  return [...candidates, ...fallbacks];
}

export function getTopRankedQuoteOptionKeys(
  options: readonly ClientQuoteSelectionOption[],
  preset: QuotePreset,
): Set<string> {
  if (preset === "balanced" || preset === "balanced_domestic" || preset === "balanced_global") {
    const balancedKey = getParetoOptimalQuoteOptionKey(
      options.filter((option) => isPresetCandidate(option, preset)),
    );

    return balancedKey ? new Set([balancedKey]) : new Set();
  }

  const comparator = getPresetComparator(preset, options);
  const candidates = options.filter((option) => isPresetCandidate(option, preset)).sort(comparator);
  const first = candidates[0];

  if (!first) {
    return new Set();
  }

  return new Set(
    candidates
      .filter((option) => comparator(first, option) === 0)
      .map((option) => option.key),
  );
}

export function getPresetScope(preset: QuotePreset | null): QuotePresetScope {
  if (
    preset === null ||
    preset === "domestic" ||
    preset === "balanced_domestic" ||
    preset === "cheapest_domestic" ||
    preset === "fastest_domestic"
  ) {
    return "domestic";
  }

  return "global";
}

export function getPresetMode(preset: QuotePreset | null): QuotePresetMode {
  if (preset === null || preset === "balanced" || preset === "balanced_domestic" || preset === "balanced_global") {
    return "balanced";
  }

  if (preset === "fastest" || preset === "fastest_domestic" || preset === "fastest_global") {
    return "fastest";
  }

  return "cheapest";
}

export function buildScopedPreset(mode: QuotePresetMode, scope: QuotePresetScope): QuotePreset {
  if (mode === "balanced") {
    return scope === "domestic" ? "balanced_domestic" : "balanced_global";
  }

  if (mode === "fastest") {
    return scope === "domestic" ? "fastest_domestic" : "fastest_global";
  }

  return scope === "domestic" ? "cheapest_domestic" : "cheapest_global";
}

export function filterVisibleQuoteOptions(
  options: readonly ClientQuoteSelectionOption[],
  requestedByDate?: string | null,
): ClientQuoteSelectionOption[] {
  if (!requestedByDate) {
    return [...options];
  }

  return options.filter((option) => option.dueDateEligible);
}

/** Applies the customer sourcing view without inferring unknown provenance. */
export function filterQuoteOptionsForScope(
  options: readonly ClientQuoteSelectionOption[],
  scope: QuotePresetScope,
): ClientQuoteSelectionOption[] {
  if (scope === "global") {
    return [...options];
  }

  return options.filter((option) => option.geographicOrigin === "domestic");
}

export function pickPresetOption(
  options: readonly ClientQuoteSelectionOption[],
  preset: QuotePreset,
): ClientQuoteSelectionOption | null {
  return sortQuoteOptionsForPreset(options, preset).find((option) => isPresetCandidate(option, preset)) ?? null;
}

function getPresetComparator(
  preset: QuotePreset,
  options: readonly ClientQuoteSelectionOption[],
) {
  if (preset === "balanced" || preset === "balanced_domestic" || preset === "balanced_global") {
    const balancedKey = getParetoOptimalQuoteOptionKey(
      options.filter((option) => isPresetCandidate(option, preset)),
    );

    return (left: ClientQuoteSelectionOption, right: ClientQuoteSelectionOption) =>
      balancedComparator(left, right, balancedKey);
  }

  return preset === "fastest" || preset === "fastest_domestic" || preset === "fastest_global"
    ? fastestComparator
    : preset === "domestic"
      ? domesticComparator
      : cheapestComparator;
}

export function applyBulkPresetSelection(input: {
  optionsByJobId: Record<string, readonly ClientQuoteSelectionOption[]>;
  currentSelectedOfferIdsByJobId: Record<string, string | null>;
  preset: QuotePreset;
}): BulkPresetSelectionResult {
  const nextSelectedOfferIdsByJobId = { ...input.currentSelectedOfferIdsByJobId };
  const unavailableJobIds: string[] = [];
  const changes: BulkSelectionChange[] = [];

  Object.entries(input.optionsByJobId).forEach(([jobId, options]) => {
    const nextOption = pickPresetOption(options, input.preset);

    if (!nextOption?.persistedOfferId) {
      unavailableJobIds.push(jobId);
      return;
    }

    const previousOfferId = input.currentSelectedOfferIdsByJobId[jobId] ?? null;

    if (previousOfferId === nextOption.persistedOfferId) {
      nextSelectedOfferIdsByJobId[jobId] = previousOfferId;
      return;
    }

    nextSelectedOfferIdsByJobId[jobId] = nextOption.persistedOfferId;
    changes.push({
      jobId,
      previousOfferId,
      appliedOfferId: nextOption.persistedOfferId,
    });
  });

  return {
    nextSelectedOfferIdsByJobId,
    changes,
    unavailableJobIds,
  };
}

export function revertBulkPresetSelection(input: {
  currentSelectedOfferIdsByJobId: Record<string, string | null>;
  lastBulkAction: readonly BulkSelectionChange[];
}): BulkPresetRevertResult {
  const nextSelectedOfferIdsByJobId = { ...input.currentSelectedOfferIdsByJobId };
  const restoredJobIds: string[] = [];

  input.lastBulkAction.forEach((change) => {
    if (nextSelectedOfferIdsByJobId[change.jobId] !== change.appliedOfferId) {
      return;
    }

    nextSelectedOfferIdsByJobId[change.jobId] = change.previousOfferId;
    restoredJobIds.push(change.jobId);
  });

  return {
    nextSelectedOfferIdsByJobId,
    restoredJobIds,
  };
}

export function sanitizeBulkSelectionHistory(input: {
  optionsByJobId: Readonly<Record<string, readonly ClientQuoteSelectionOption[]>>;
  lastBulkAction: readonly BulkSelectionChange[];
}): BulkSelectionChange[] {
  return input.lastBulkAction.map((change) => {
    const previousOfferIsTrusted =
      change.previousOfferId === null ||
      (input.optionsByJobId[change.jobId] ?? []).some(
        (option) => option.persistedOfferId === change.previousOfferId,
      );

    return {
      ...change,
      previousOfferId: previousOfferIsTrusted ? change.previousOfferId : null,
    };
  });
}

export function summarizeSelectedQuoteOptions(
  options: readonly (ClientQuoteSelectionOption | null | undefined)[],
): QuoteSelectionSummary {
  return options.reduce<QuoteSelectionSummary>(
    (summary, option) => {
      if (!option) {
        return summary;
      }

      summary.totalPriceUsd += option.totalPriceUsd;
      summary.selectedCount += 1;

      if (option.domesticStatus === "domestic") {
        summary.domesticCount += 1;
      } else if (option.domesticStatus === "foreign") {
        summary.foreignCount += 1;
      } else {
        summary.unknownCount += 1;
      }

      return summary;
    },
    {
      totalPriceUsd: 0,
      selectedCount: 0,
      domesticCount: 0,
      foreignCount: 0,
      unknownCount: 0,
    },
  );
}

/**
 * Resolves the persisted client choice from the available comparison options.
 * A matching published option takes precedence over the legacy vendor-offer
 * pointer; when no published option matches, selection falls back to that
 * legacy offer ID.
 */
export function getSelectedOption(
  options: readonly ClientQuoteSelectionOption[],
  selectedOfferId: string | null | undefined,
  selectedPublishedOptionId?: string | null,
): ClientQuoteSelectionOption | null {
  if (selectedPublishedOptionId) {
    const publishedSelection = options.find(
      (option) =>
        option.isSelectable &&
        option.selectionTarget?.kind === "published_quote_option" &&
        option.selectionTarget.optionId === selectedPublishedOptionId,
    );
    if (publishedSelection) {
      return publishedSelection;
    }
  }

  if (!selectedOfferId) {
    return null;
  }

  return options.find(
    (option) => option.isSelectable && option.persistedOfferId === selectedOfferId,
  ) ?? null;
}

export type StoredQuoteSelection = {
  selectedOption: ClientQuoteSelectionOption | null;
  /** A stored choice exists but no longer resolves to a selectable current option. */
  previousSelectionUnavailable: boolean;
};

/**
 * Resolve the stored quote selection without substituting another offer. When
 * the stored choice is expired, invalidated, or absent from the current options,
 * nothing is selected and the caller is told the previous choice is gone.
 */
export function resolveStoredQuoteSelection(
  options: readonly ClientQuoteSelectionOption[],
  selectedOfferId: string | null | undefined,
  selectedPublishedOptionId?: string | null,
): StoredQuoteSelection {
  const selectedOption = getSelectedOption(options, selectedOfferId, selectedPublishedOptionId);

  return {
    selectedOption,
    previousSelectionUnavailable:
      selectedOption === null && Boolean(selectedOfferId || selectedPublishedOptionId),
  };
}
