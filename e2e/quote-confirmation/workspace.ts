/** Only workspace reads are synthetic. Quote access, dispatch APIs and parsers stay real. */
export * from "../../src/features/quotes/api/workspace-access";
import { createVendorQuoteAggregate } from "../../src/features/quotes/client-workspace-fixtures";
import { detail, ID } from "./data";
export const fetchAccessibleJobs = async () => [structuredClone(detail.job)];
export const fetchAccessibleProjects = async () => [];
export const fetchArchivedJobs = async () => [];
export const fetchArchivedProjects = async () => [];
export const fetchJobPartSummariesByJobIds = async () => [structuredClone(detail.summary)];
export const fetchProjectJobMembershipsByJobIds = async () => [];
export const fetchSidebarPins = async () => ({ projectIds: [], jobIds: [] });
export const fetchClientActivityEventsByJobIds = async () => [];
export const fetchVendorCapabilityProfiles = async () => [];
export const fetchPartDetailByJobId = async () => {
  const part = structuredClone(detail);
  if (!new URLSearchParams(location.search).has("comparison") || !part.part) return part;
  // Reads go back to the Playwright backend, including after a full reload.
  const response = await fetch("/synthetic/selection");
  if (!response.ok) throw new Error("Selection fixture unavailable");
  part.job.selected_vendor_quote_offer_id = await response.json();
  const capturedAt = new Date().toISOString();
  const variants = ["Economy", "Standard", "Expedite"].map((tier, i) => createVendorQuoteAggregate({
    id: "synthetic-result", partId: ID.part, vendor: "xometry", supplier: "Xometry",
    requestedQuantity: 1, unitPriceUsd: 100 + i * 50, totalPriceUsd: 100 + i * 50,
    leadTimeBusinessDays: 12 - i * 4, domestic: true, geographicOrigin: "domestic",
    offerId: tier.toLowerCase(), laneLabel: "US " + tier, tier, capturedAt,
  }));
  part.part.vendorQuotes = [{
    ...variants[0], organization_id: ID.organization,
    offers: variants.flatMap((variant, index) => variant.offers.map((offer) => ({
      ...offer, organization_id: ID.organization, sort_rank: index,
    }))),
  }];
  return part;
};
export const resolveClientPartDetailRoute = async () => ({ routeId: ID.job, jobId: ID.job, source: "job" });
