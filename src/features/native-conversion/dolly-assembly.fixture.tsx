// Shared test fixture: the prod "Dolly Configs r3" assembly, with one reference in each state.
import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { JobFileRecord } from "@/features/quotes/types";
import type { ConversionStatus } from "./reference-report";

export const DOLLY = "Dolly Configs r3.SLDASM";
export const DOLLY_SUBASSEMBLY = "Dolly Base Sub.SLDASM";
export const DECK = "Dolly Deck HDPE.SLDPRT";
export const FRAME = "Dolly Frame Weldment TS1.5.SLDPRT";
export const PAD = "Pad Hanger Rod 1-4-20 Nylon.SLDPRT";
export const WHEEL = "Wheel Axle 5-8.SLDPRT";
export const CASTER = "Caster 4in.SLDPRT";
export const HANDLE = "Dolly Handle.SLDASM";

export const dollyCadFile = {
  id: "file-dolly",
  job_id: "job-dolly",
  storage_bucket: "job-files",
  storage_path: "org/dolly.sldasm",
  original_name: DOLLY,
} as unknown as JobFileRecord;

// Owner-tier entries carry no ids (the row is readable by collaborators who may not see the uploader's other
// jobs); project-tier entries and their candidates do.
export const dollyResolutions = [
  { name: DECK, status: "resolved", tier: "project", jobFileId: "file-deck", jobId: "job-deck", referencedBy: [DOLLY] },
  { name: FRAME, status: "resolved", tier: "owner", jobFileId: null, jobId: null },
  {
    name: PAD, status: "ambiguous", tier: "project", jobFileId: null, jobId: null, referencedBy: [DOLLY],
    candidates: [
      { jobFileId: "file-pad-a", jobId: "job-pad-a", projectIds: ["project-1"], fileName: PAD, createdAt: "2026-11-02T10:00:00Z" },
      { jobFileId: "file-pad-b", jobId: "job-pad-b", projectIds: ["project-1"], fileName: PAD, createdAt: "2026-11-20T10:00:00Z" },
    ],
  },
  {
    name: WHEEL, status: "ambiguous", tier: "owner", jobFileId: null, jobId: null, referencedBy: [DOLLY_SUBASSEMBLY],
    candidates: [
      { fileName: WHEEL, createdAt: "2026-10-05T10:00:00Z" },
      { fileName: WHEEL, createdAt: "2026-11-12T10:00:00Z" },
    ],
  },
  { name: CASTER, status: "missing", tier: null, jobFileId: null, jobId: null, referencedBy: [DOLLY] },
  { name: HANDLE, status: "missing", tier: null, jobFileId: null, jobId: null, referencedBy: [DOLLY_SUBASSEMBLY] },
];
export const dollyMissingReferences = [CASTER, HANDLE, PAD, WHEEL];

export function dollyConversion(status: ConversionStatus = "succeeded", overrides: Record<string, unknown> = {}) {
  return {
    status,
    output_job_file_id: status === "succeeded" ? "file-dolly-step" : null,
    error: null,
    missing_references: dollyMissingReferences,
    reference_resolutions: dollyResolutions,
    ...overrides,
  };
}

// The prod Dolly saved in configuration "SheetMetal-Rivet" (read-only check on the Workstation, Dec 1): the deck and the
// frame weldment resolved but are suppressed there, so the runner recorded them as dropped. Tray and rods are exported.
export const SHEET_METAL_RIVET = "SheetMetal-Rivet";
export const TRAY = "Dolly Enclosure SM One-Piece Tray r3.SLDPRT";
export const RIVET_CASTER = "2426T65_Cardinal Caster.SLDPRT";
export const RX_PAD = "RX Pad Mockup.SLDPRT";
export const FRAME_1515 = "Dolly Frame 1515 v2.SLDPRT";
export const MCMASTER_47065T245 = "47065T245.SLDPRT";
export const sheetMetalRivetResolutions = [
  { name: TRAY, status: "resolved", tier: "project", jobFileId: "file-tray", jobId: "job-tray", referencedBy: [DOLLY] },
  { name: PAD, status: "resolved", tier: "project", jobFileId: "file-pad", jobId: "job-pad", referencedBy: [DOLLY] },
  { name: DECK, status: "dropped", reason: "suppressed", instances: 1, tier: "project", jobFileId: "file-deck", jobId: "job-deck", referencedBy: [DOLLY] },
  { name: FRAME, status: "dropped", reason: "suppressed", instances: 1, tier: "owner", jobFileId: null, jobId: null, referencedBy: [DOLLY] },
  { name: RIVET_CASTER, status: "missing", tier: null, jobFileId: null, jobId: null, referencedBy: [DOLLY] },
  { name: RX_PAD, status: "missing", tier: null, jobFileId: null, jobId: null, referencedBy: [DOLLY] },
  { name: FRAME_1515, status: "missing", tier: null, jobFileId: null, jobId: null, referencedBy: [DOLLY] },
  { name: MCMASTER_47065T245, status: "missing", tier: null, jobFileId: null, jobId: null, referencedBy: [DOLLY] },
];

export function sheetMetalRivetConversion(status: ConversionStatus = "succeeded", overrides: Record<string, unknown> = {}) {
  return dollyConversion(status, {
    missing_references: [RIVET_CASTER, RX_PAD, FRAME_1515, MCMASTER_47065T245],
    reference_resolutions: sheetMetalRivetResolutions,
    exported_configuration: SHEET_METAL_RIVET,
    ...overrides,
  });
}

// The assembly detail view over SheetMetal-Rivet, plus an owner-tier caster that resolved without ids and a handle
// left out as an envelope (excluded). Tray is quoted at its BOM quantity (selected), the dropped deck is quoted at its
// instance count (lowest of 3), the pad is quoted at 100 pcs against 4 in the BOM, and the handle has no quote.
export const assemblyDetailResolutions = [
  ...sheetMetalRivetResolutions,
  { name: CASTER, status: "resolved", tier: "owner", jobFileId: null, jobId: null, referencedBy: [DOLLY] },
  { name: HANDLE, status: "dropped", reason: "excluded", instances: 2, tier: "project", jobFileId: "file-handle", jobId: "job-handle", referencedBy: [DOLLY] },
];

export function assemblyDetailConversion(overrides: Record<string, unknown> = {}) {
  return sheetMetalRivetConversion("succeeded", { reference_resolutions: assemblyDetailResolutions, ...overrides });
}

/** Leaf instance counts as the 3D viewer's STEP parse reports them (product names carry no extension). */
export const assemblyDetailStepBom = [
  { name: "Dolly Enclosure SM One-Piece Tray r3", quantity: 2 },
  { name: "PAD HANGER ROD 1-4-20 NYLON", quantity: 4 },
];

export const assemblyDetailQuotes = new Map([
  ["job-tray", { unitPriceUsd: 12.5, totalPriceUsd: 25, source: "selected" as const, optionCount: 2, quotedQuantity: 2 }],
  ["job-deck", { unitPriceUsd: 40, totalPriceUsd: 40, source: "lowest" as const, optionCount: 3, quotedQuantity: 1 }],
  ["job-pad", { unitPriceUsd: 4.2, totalPriceUsd: 420, source: "lowest" as const, optionCount: 2, quotedQuantity: 100 }],
]);

export function renderWithProviders(ui: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{ui}</MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}
