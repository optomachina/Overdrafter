import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ClientSearch from "./ClientSearch";

const useClientHomeControllerMock = vi.fn();

vi.mock("@/features/quotes/use-client-home-controller", () => ({
  useClientHomeController: () => useClientHomeControllerMock(),
}));
vi.mock("@/features/notifications/use-client-workspace-notifications", () => ({
  useClientWorkspaceNotifications: () => null,
}));
vi.mock("@/features/quotes/use-quote-intelligence-workspace", () => ({
  useQuoteIntelligenceWorkspace: () => ({
    factsByJobId: new Map(),
    metadataByJobId: new Map(),
    workspaceQuery: { data: [], isLoading: false },
  }),
}));
vi.mock("@/components/quote-intelligence/useQuoteReferences", () => ({
  useQuoteReferences: () => new Map(),
}));
vi.mock("@/components/quote-intelligence/QuoteIntelligenceShell", () => ({
  QuoteIntelligenceShell: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/chat/WorkspaceAccountMenu", () => ({ WorkspaceAccountMenu: () => null }));
vi.mock("@/components/quote-intelligence/QuoteIntelligenceLanding", () => ({ QuoteIntelligenceLanding: () => null }));
vi.mock("@/components/SignInDialog", () => ({ SignInDialog: () => null }));

function makeJob(id: string, title: string, archivedAt: string | null = null) {
  return {
    id,
    title,
    description: null,
    status: "uploaded",
    tags: [],
    requested_service_kinds: [],
    primary_service_kind: null,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    archived_at: archivedAt,
  };
}

function mockController({ archivedTitles = [] as string[] } = {}) {
  useClientHomeControllerMock.mockReturnValue({
    user: { id: "user-1", email: "client@example.com" },
    activeMembership: { organizationId: "org-1", role: "client" },
    isAuthInitializing: false,
    isVerifiedAuth: true,
    // The workspace reads live jobs only (archived_at is null); trashed parts arrive through archivedJobsQuery.
    accessibleJobs: [makeJob("job-live", "Bracket live")],
    accessibleJobsQuery: { isLoading: false, isError: false, refetch: vi.fn() },
    archivedJobsQuery: {
      data: archivedTitles.map((title, index) => ({
        job: makeJob(`job-trash-${index}`, title, "2026-11-30T00:00:00Z"),
        summary: null,
        projectNames: [],
      })),
    },
    archivedProjectsQuery: { data: [] },
    sidebarProjects: [],
    summariesByJobId: new Map(),
    navigationModel: { partToProjectIds: new Map() },
    workspaceAccessScope: "user-1:org-1:client",
    newJobFilePicker: { accept: "", handleFileInputChange: vi.fn(), inputRef: { current: null }, openFilePicker: vi.fn() },
    signOut: vi.fn(),
  });
}

function renderSearch(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <ClientSearch />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ClientSearch and Trash", () => {
  beforeEach(() => {
    useClientHomeControllerMock.mockReset();
  });

  it("lists live matches only and links to the trashed matches", () => {
    mockController({ archivedTitles: ["Bracket old", "Bracket older", "Spacer"] });

    renderSearch("/search?q=bracket");

    expect(screen.getAllByText("Bracket live").length).toBeGreaterThan(0);
    expect(screen.queryByText("Bracket old")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "2 matches in Trash" })).toHaveAttribute("href", "/trash?q=bracket");
  });

  it("links to Trash when only trashed items match", () => {
    mockController({ archivedTitles: ["Spacer"] });

    renderSearch("/search?q=spacer");

    expect(screen.getByText("No accessible matches")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "1 match in Trash" })).toHaveAttribute("href", "/trash?q=spacer");
  });

  it("shows no Trash link when nothing in Trash matches", () => {
    mockController({ archivedTitles: ["Spacer"] });

    renderSearch("/search?q=bracket");

    expect(screen.queryByRole("link", { name: /in Trash/ })).not.toBeInTheDocument();
  });
});
