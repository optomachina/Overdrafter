import { describe, expect, it } from "vitest";
import { getClientItemPresentation, realPartDescription, UNTITLED_PART_PLACEHOLDER } from "./client-presentation";
import type { JobPartSummary, JobRecord } from "@/features/quotes/types";

function makeJob(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id: "job-1",
    organization_id: "org-1",
    project_id: null,
    selected_vendor_quote_offer_id: null,
    created_by: "user-1",
    title: "1093-05589 rev 2",
    description: null,
    status: "uploaded",
    source: "client_home",
    active_pricing_policy_id: null,
    tags: [],
    requested_service_kinds: [],
    primary_service_kind: null,
    service_notes: null,
    requested_quote_quantities: [],
    requested_by_date: null,
    archived_at: null,
    created_at: "2026-03-05T12:00:00.000Z",
    updated_at: "2026-03-05T12:30:00.000Z",
    ...overrides,
  };
}

function makeSummary(overrides: Partial<JobPartSummary> = {}): JobPartSummary {
  return {
    jobId: "job-1",
    partNumber: "1093-05589",
    revision: "B",
    description: "Part description",
    requestedServiceKinds: [],
    primaryServiceKind: null,
    serviceNotes: null,
    quantity: 1,
    requestedQuoteQuantities: [],
    requestedByDate: null,
    importedBatch: null,
    selectedSupplier: null,
    selectedPriceUsd: null,
    selectedLeadTimeBusinessDays: null,
    ...overrides,
  };
}

describe("getClientItemPresentation", () => {
  it("strips title-derived revisions from the normalized display title", () => {
    expect(getClientItemPresentation(makeJob())).toMatchObject({
      title: "1093-05589",
      originalTitle: "1093-05589 rev 2",
      partNumber: "1093-05589",
    });
  });

  it("keeps explicit summary revisions in the display title", () => {
    expect(getClientItemPresentation(makeJob(), makeSummary())).toMatchObject({
      title: "1093-05589 rev B",
      originalTitle: "1093-05589 rev 2",
      partNumber: "1093-05589",
    });
  });

  it("keeps a real summary description", () => {
    expect(getClientItemPresentation(makeJob(), makeSummary())).toMatchObject({
      description: "Part description",
      hasDescription: true,
    });
  });

  it("ignores the placeholder description and falls back to the job description", () => {
    expect(
      getClientItemPresentation(makeJob({ description: "Rev C bracket" }), makeSummary({ description: "Untitled part" })),
    ).toMatchObject({ description: "Rev C bracket", hasDescription: true });
  });

  it("reports no description when only the placeholder is present, in any case or spacing", () => {
    for (const placeholder of ["Untitled part", "untitled PART ", "  "]) {
      expect(getClientItemPresentation(makeJob(), makeSummary({ description: placeholder }))).toMatchObject({
        description: "No description provided.",
        hasDescription: false,
      });
    }
  });
});

describe("realPartDescription", () => {
  it("returns null for missing, blank and placeholder values and keeps real text", () => {
    expect(realPartDescription(null)).toBeNull();
    expect(realPartDescription(undefined)).toBeNull();
    expect(realPartDescription(" ")).toBeNull();
    expect(realPartDescription(UNTITLED_PART_PLACEHOLDER)).toBeNull();
    expect(realPartDescription(" untitled PART ")).toBeNull();
    expect(realPartDescription("Untitled part bracket")).toBe("Untitled part bracket");
  });
});
