import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { CadPreviewSource } from "@/lib/cad-preview";
import ClientParts from "./ClientParts";

const sources: CadPreviewSource[] = [];
vi.mock("@/components/CadIsoThumbnail", () => ({
  CadIsoThumbnail: ({ source }: { source: CadPreviewSource }) => {
    sources.push(source);
    return <canvas aria-label={`Geometry ${source.fileName}`} />;
  },
}));

const file = (id: string, name: string, derivedFrom: string | null = null) => ({
  id, original_name: name, file_kind: "cad", storage_bucket: "files", storage_path: id,
  derived_from_job_file_id: derivedFrom,
});
const nativeA = file("native-a", "bracket-a.sldprt");
const nativeB = file("native-b", "bracket-b.sldprt");
const stepA = file("step-a", "bracket-a.step", nativeA.id);
const job = (id: string, title: string) => ({
  id, title, description: null, status: "uploaded", tags: [], requested_service_kinds: [],
  primary_service_kind: null, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
});
const jobs = [job("a", "Bracket A"), job("b", "Bracket B")];
const workspace = [
  { job: jobs[0], files: [nativeA, stepA], part: { cadFile: nativeA }, quoteDataStatus: "schema_unavailable" },
  { job: jobs[1], files: [nativeB], part: { cadFile: nativeB }, quoteDataStatus: "schema_unavailable" },
];
vi.mock("@/features/quotes/use-client-home-controller", () => ({
  useClientHomeController: () => ({
    user: { id: "user-1", email: "client@example.com" },
    activeMembership: { organizationId: "org-1", role: "client" },
    isAuthInitializing: false, isVerifiedAuth: true, archivedJobsQuery: { data: [] },
    accessibleJobs: jobs, accessibleJobsQuery: { isLoading: false, isError: false },
    sidebarProjects: [], summariesByJobId: new Map(), navigationModel: { partToProjectIds: new Map() },
    workspaceAccessScope: "user-1:org-1:client",
    newJobFilePicker: { accept: "", handleFileInputChange: vi.fn(), inputRef: { current: null }, openFilePicker: vi.fn() },
    prefetchPart: vi.fn(), prefetchProject: vi.fn(), signOut: vi.fn(),
  }),
}));
vi.mock("@/features/quotes/use-quote-intelligence-workspace", () => ({
  useQuoteIntelligenceWorkspace: () => ({
    metadataByJobId: new Map(), factsByJobId: new Map(), workspaceQuery: { data: workspace, isLoading: false, isError: false },
  }),
}));
vi.mock("@/features/quotes/use-imported-part-collection", () => ({
  useImportedPartCollection: () => ({ data: undefined, isPending: false, isError: false }),
}));
vi.mock("@/features/notifications/use-client-workspace-notifications", () => ({
  useClientWorkspaceNotifications: () => null,
}));

describe("ClientParts native previews", () => {
  it("renders the matching conversion and keeps its source stable on search rerenders", () => {
    sources.length = 0;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><ClientParts /></MemoryRouter></QueryClientProvider>);

    const rowA = screen.getByText("Bracket A").closest("a")!;
    const rowB = screen.getByText("Bracket B").closest("a")!;
    expect(within(rowA).getByLabelText("Geometry bracket-a.step")).toBeInTheDocument();
    expect(within(rowB).getByRole("img", { name: "Preview not generated yet" })).toBeInTheDocument();
    expect(within(rowB).queryByLabelText("Geometry bracket-a.step")).not.toBeInTheDocument();

    const original = sources[0];
    expect(original).toBeDefined();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search parts" }), { target: { value: "Bracket" } });
    expect(sources.length).toBeGreaterThan(1);
    expect(sources.at(-1)).toBe(original);
  });
});
