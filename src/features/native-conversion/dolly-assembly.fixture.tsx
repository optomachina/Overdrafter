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
export const CASTER = "Caster 4in.SLDPRT";
export const HANDLE = "Dolly Handle.SLDASM";

export const dollyCadFile = {
  id: "file-dolly",
  job_id: "job-dolly",
  storage_bucket: "job-files",
  storage_path: "org/dolly.sldasm",
  original_name: DOLLY,
} as unknown as JobFileRecord;

export const dollyResolutions = [
  { name: DECK, status: "resolved", tier: "project", jobFileId: "file-deck", jobId: "job-deck", referencedBy: [DOLLY] },
  { name: FRAME, status: "resolved", tier: "owner", jobFileId: "file-frame", jobId: "job-frame" },
  {
    name: PAD, status: "ambiguous", tier: "owner", jobFileId: null, jobId: null, referencedBy: [DOLLY],
    candidates: [
      { jobFileId: "file-pad-a", jobId: "job-pad-a", projectIds: ["project-a"], fileName: PAD, createdAt: "2026-11-02T10:00:00Z" },
      { jobFileId: "file-pad-b", jobId: "job-pad-b", projectIds: [], fileName: PAD, createdAt: "2026-11-20T10:00:00Z" },
    ],
  },
  { name: CASTER, status: "missing", tier: null, jobFileId: null, jobId: null, referencedBy: [DOLLY] },
  { name: HANDLE, status: "missing", tier: null, jobFileId: null, jobId: null, referencedBy: [DOLLY_SUBASSEMBLY] },
];
export const dollyMissingReferences = [CASTER, HANDLE, PAD];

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
