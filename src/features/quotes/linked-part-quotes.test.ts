import { describe, expect, it } from "vitest";
import { createClientQuoteWorkspaceItemFixture, createVendorQuoteAggregate } from "@/features/quotes/client-workspace-fixtures";
import type { ClientQuoteWorkspaceItem, PublishedQuoteOptionRecord, VendorQuoteAggregate } from "@/features/quotes/types";
import { resolveClientVisibleWorkspaceQuoteSelection, resolveWorkspaceQuoteSelection } from "./sourcing-result";
import { summarizeLinkedPartQuote, summarizeLinkedPartQuotes, unavailableQuoteJobIds } from "./linked-part-quotes";

// Real workspace records end to end: vendor_quote_results + vendor_quote_offers rows and published_quote_options rows go
// through the same selection and sourcing code the part page uses. The fixture part is 6061-T6 at quantity 10, its
// requirement was reviewed 2026-03-10, and it is CNC milled, so a certified live offer quoted after that is current.
const CAPTURED = "2026-03-12T12:00:00.000Z";
const NOW = new Date("2026-03-15T00:00:00.000Z");

function workspaceItem(vendorQuotes: VendorQuoteAggregate[], extra: Partial<ClientQuoteWorkspaceItem> = {}): ClientQuoteWorkspaceItem {
  const item = createClientQuoteWorkspaceItemFixture();
  const part = item.part!;
  part.approvedRequirement = {
    ...part.approvedRequirement!,
    spec_snapshot: { ...(part.approvedRequirement!.spec_snapshot as Record<string, unknown>), process: "CNC milling" },
  };
  part.vendorQuotes = vendorQuotes;
  return { ...item, ...extra };
}

const xometryLive = (overrides: Partial<Parameters<typeof createVendorQuoteAggregate>[0]> = {}) =>
  createVendorQuoteAggregate({
    id: "xometry-result",
    partId: "part-1",
    vendor: "xometry",
    supplier: "Xometry",
    requestedQuantity: 10,
    unitPriceUsd: 12,
    // A real total includes setup, so it is not unit × quantity.
    totalPriceUsd: 131.5,
    leadTimeBusinessDays: 5,
    domestic: true,
    capturedAt: CAPTURED,
    ...overrides,
  });
const fictivUnpublished = () =>
  createVendorQuoteAggregate({
    id: "fictiv-result",
    partId: "part-1",
    vendor: "fictiv",
    supplier: "Fictiv",
    requestedQuantity: 10,
    unitPriceUsd: 3,
    totalPriceUsd: 30,
    leadTimeBusinessDays: 8,
    domestic: true,
    capturedAt: CAPTURED,
  });
const simulated = (quote: VendorQuoteAggregate): VendorQuoteAggregate => ({
  ...quote,
  raw_payload: { ...(quote.raw_payload as Record<string, unknown>), mode: "simulate" },
});
const publishedOption = (sourceOfferId: string): PublishedQuoteOptionRecord => ({
  id: "published-option-1",
  package_id: "published-package-1",
  organization_id: "org-1",
  option_kind: "lowest_cost",
  label: "Lowest Cost",
  requested_quantity: 10,
  published_price_usd: 150,
  lead_time_business_days: 8,
  comparison_summary: "Best published price.",
  source_vendor_quote_id: "fictiv-result",
  source_vendor_quote_offer_id: sourceOfferId,
  markup_policy_version: "v1_markup_20",
  created_at: CAPTURED,
});

describe("summarizeLinkedPartQuote eligibility (real quote records)", () => {
  it("prices an eligible, trusted, current live offer with its own quoted total", () => {
    expect(summarizeLinkedPartQuote(workspaceItem([xometryLive()]), NOW)).toEqual({
      unitPriceUsd: 12, totalPriceUsd: 131.5, source: "lowest", optionCount: 1, quotedQuantity: 10,
    });
  });

  it("prices a published package option at its published amount", () => {
    const fictiv = fictivUnpublished();
    const item = workspaceItem([fictiv], { publishedQuoteOptions: [publishedOption(fictiv.offers[0].id)] });
    expect(summarizeLinkedPartQuote(item, NOW)).toEqual({
      unitPriceUsd: 15, totalPriceUsd: 150, source: "lowest", optionCount: 1, quotedQuantity: 10,
    });
  });

  it("does not price an unpublished offer from an uncertified provider", () => {
    expect(summarizeLinkedPartQuote(workspaceItem([fictivUnpublished()]), NOW)).toBeNull();
  });

  it("does not price a simulated offer", () => {
    expect(summarizeLinkedPartQuote(workspaceItem([simulated(xometryLive())]), NOW)).toBeNull();
  });

  it("does not price a stale offer", () => {
    expect(summarizeLinkedPartQuote(workspaceItem([xometryLive()]), new Date("2026-04-30T00:00:00.000Z"))).toBeNull();
  });

  it("does not price an offer quoted before the reviewed requirement or at another quantity", () => {
    expect(summarizeLinkedPartQuote(workspaceItem([xometryLive({ requirementCapturedAt: "2026-03-01T00:00:00.000Z" })]), NOW)).toBeNull();
    expect(summarizeLinkedPartQuote(workspaceItem([xometryLive({ requestedQuantity: 25 })]), NOW)).toBeNull();
  });

  it("does not price an expired offer", () => {
    expect(summarizeLinkedPartQuote(workspaceItem([xometryLive({ validUntil: "2026-03-13T00:00:00.000Z" })]), NOW)).toBeNull();
  });

  it("ignores a stored selection the part page would not show, and prices only the eligible offer", () => {
    const sim = simulated(xometryLive({ id: "xometry-sim", offerId: "xometry-sim-offer", unitPriceUsd: 1, totalPriceUsd: 10 }));
    const item = workspaceItem([sim, fictivUnpublished(), xometryLive()]);
    item.job.selected_vendor_quote_offer_id = "xometry-sim-offer";
    expect(summarizeLinkedPartQuote(item, NOW)).toMatchObject({ unitPriceUsd: 12, totalPriceUsd: 131.5, source: "lowest", optionCount: 1 });

    item.job.selected_vendor_quote_offer_id = "xometry-result-offer";
    expect(summarizeLinkedPartQuote(item, NOW)).toMatchObject({ unitPriceUsd: 12, source: "selected" });
  });

  it("leaves a job with unreadable quote data unpriced and reports it as unavailable", () => {
    const healthy = workspaceItem([xometryLive()]);
    const broken = { ...workspaceItem([xometryLive()]), job: { ...healthy.job, id: "job-2" }, quoteDataStatus: "schema_unavailable" as const };
    expect(summarizeLinkedPartQuote(broken, NOW)).toBeNull();
    expect([...summarizeLinkedPartQuotes([healthy, broken], NOW).keys()]).toEqual(["job-1"]);
    expect([...unavailableQuoteJobIds([healthy, broken])]).toEqual(["job-2"]);
  });
});

describe("total-only manual publications", () => {
  function manualItem(source = "manual-quote-intake") {
    const quote = fictivUnpublished();
    quote.raw_payload = { source, sourceText: "Internal" };
    quote.quote_url = null;
    quote.unit_price_usd = null;
    const offer = quote.offers[0];
    offer.unit_price_usd = null;
    offer.sourcing = "Domestic";
    offer.geographic_origin = "unknown";
    const option = publishedOption(offer.id);
    const item = workspaceItem([quote], { publishedQuoteOptions: [option] });
    return { item, quote, offer, option };
  }

  it.each(["manual-quote-intake", "manual-quote-admin-inbox"])(
    "shows only the published amount and target for %s without asserting US origin",
    (source) => {
      const { item, offer, option } = manualItem(source);
      expect(summarizeLinkedPartQuote(item, NOW)).toEqual({
        unitPriceUsd: 15, totalPriceUsd: 150, source: "lowest", optionCount: 1, quotedQuantity: 10,
      });
      expect(resolveClientVisibleWorkspaceQuoteSelection(item, NOW).options).toMatchObject([{
        key: `published:${option.id}`, domesticStatus: "unknown", isSelectable: true,
        unitPriceUsd: 15, totalPriceUsd: 150, rawPayload: null, quoteResultRawPayload: null,
        selectionTarget: { kind: "published_quote_option", packageId: option.package_id, optionId: option.id },
      }]);
      expect(offer).toMatchObject({ unit_price_usd: null, total_price_usd: 30 });
    },
  );

  it("keeps raw, non-manual and malformed offers out of comparisons", () => {
    const { item, quote, offer, option } = manualItem();
    expect(resolveWorkspaceQuoteSelection({ ...item, publishedQuoteOptions: [] }).options).toEqual([]);
    expect(resolveWorkspaceQuoteSelection(manualItem("automatic").item).options).toEqual([]);
    for (const changes of [
      { source_vendor_quote_id: "different" }, { source_vendor_quote_offer_id: "different" },
      { requested_quantity: 11 }, { published_price_usd: 0 }, { published_price_usd: NaN },
    ]) {
      const workspace = { ...item, publishedQuoteOptions: [{ ...option, ...changes }] };
      expect(resolveWorkspaceQuoteSelection(workspace).options).toEqual([]);
    }
    for (const quantity of [0, 1.5, -1]) {
      quote.requested_quantity = option.requested_quantity = quantity;
      expect(resolveWorkspaceQuoteSelection(item).options).toEqual([]);
    }
    quote.requested_quantity = option.requested_quantity = 10;
    for (const total of [0, -1, null, NaN]) {
      offer.total_price_usd = total;
      expect(resolveWorkspaceQuoteSelection(item).options).toEqual([]);
    }
    offer.total_price_usd = 30;
    offer.unit_price_usd = NaN;
    expect(resolveWorkspaceQuoteSelection(item).options).toEqual([]);
  });

  it("retains distinct published prices for a shared source and rejects conflicting links", () => {
    const { item, offer, option } = manualItem();
    const other = { ...option, id: "other", published_price_usd: 200 };
    item.publishedQuoteOptions = [option, other];
    expect(resolveWorkspaceQuoteSelection(item).options).toMatchObject([
      { key: "published:published-option-1", unitPriceUsd: 15, totalPriceUsd: 150 },
      { key: "published:other", unitPriceUsd: 20, totalPriceUsd: 200 },
    ]);
    other.source_vendor_quote_id = "wrong";
    expect(resolveWorkspaceQuoteSelection(item).options).toEqual([]);
    item.publishedQuoteOptions = [option];
    offer.vendor_quote_result_id = "wrong";
    expect(resolveWorkspaceQuoteSelection(item).options).toEqual([]);
  });

  it("preserves invalidation and expiry on the source offer", () => {
    const { item, offer } = manualItem();
    offer.valid_until = "2020-01-01T00:00:00Z";
    expect(resolveWorkspaceQuoteSelection(item).options).toMatchObject([{ isSelectable: false }]);
    offer.valid_until = null;
    offer.invalidated_at = CAPTURED;
    expect(resolveWorkspaceQuoteSelection(item).options).toMatchObject([{ isSelectable: false }]);
    expect(summarizeLinkedPartQuote(item, NOW)).toBeNull();
  });
});
