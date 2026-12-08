import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ClientParts from "./ClientParts";

const useClientHomeControllerMock = vi.fn();
const prefetchPartMock = vi.fn();
const prefetchProjectMock = vi.fn();

vi.mock("@/features/quotes/use-client-home-controller", () => ({
  useClientHomeController: (...args: unknown[]) => useClientHomeControllerMock(...args),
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

type Row = { kind: "part" | "project_group"; id: string; title: string; href: string };

const ROWS: Row[] = [
  ...Array.from({ length: 3 }, (_, index) => ({
    kind: "project_group" as const,
    id: `project-${index + 1}`,
    title: `Project ${index + 1}`,
    href: `/projects/project-${index + 1}`,
  })),
  ...Array.from({ length: 10 }, (_, index) => ({
    kind: "part" as const,
    id: `job-${index + 1}`,
    title: `Part ${index + 1}`,
    href: `/parts/job-${index + 1}`,
  })),
];

vi.mock("@/features/quotes/quote-intelligence-view-model", () => ({
  buildPartCollection: () =>
    ROWS.map((row) => ({
      ...row,
      description: "",
      statusLabel: row.kind === "part" ? "Uploaded" : "Project group",
      reference: null,
      revision: null,
      quantity: null,
      partCount: row.kind === "part" ? null : 2,
      material: null,
      finish: null,
      process: null,
      projectNames: [],
      matchExplanations: [],
      updatedAt: null,
    })),
  filterPartCollection: (collection: unknown) => collection,
  parseEngineeringQuery: () => ({ chips: [] }),
  buildAppAwareHref: (href: string) => href,
}));

vi.mock("@/components/quote-intelligence/QuoteIntelligenceShell", () => ({
  QuoteIntelligenceShell: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/components/chat/WorkspaceAccountMenu", () => ({
  WorkspaceAccountMenu: () => null,
}));

/** Item links only: the Library's Parts | Assemblies switch is navigation, not a row. */
function itemLinks() {
  return screen.queryAllByRole("link").filter((link) => !link.closest('nav[aria-label="Item type"]'));
}

function renderParts() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/parts"]}>
        <ClientParts />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function rowLink(title: string) {
  return screen.getByText(title).closest("a") as HTMLAnchorElement;
}

describe("ClientParts prefetch (OVD-1033 P2-11)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useClientHomeControllerMock.mockReturnValue({
      user: { id: "user-1", email: "client@example.com" },
      activeMembership: { organizationId: "org-1", role: "client" },
      isAuthInitializing: false,
      isVerifiedAuth: true,
      archivedJobsQuery: { data: [] },
      accessibleJobs: ROWS.filter((row) => row.kind === "part").map((row) => ({ id: row.id })),
      accessibleJobsQuery: { isLoading: false, isError: false, refetch: vi.fn() },
      sidebarProjects: [],
      summariesByJobId: new Map(),
      navigationModel: { partToProjectIds: new Map() },
      workspaceAccessScope: "user-1:org-1:client",
      newJobFilePicker: {
        accept: "",
        handleFileInputChange: vi.fn(),
        inputRef: { current: null },
        openFilePicker: vi.fn(),
      },
      prefetchPart: prefetchPartMock,
      prefetchProject: prefetchProjectMock,
      signOut: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not warm part or project detail on landing", () => {
    renderParts();
    act(() => {
      vi.advanceTimersByTime(1_000);
    });

    expect(itemLinks()).toHaveLength(13);
    expect(useClientHomeControllerMock).toHaveBeenCalledWith({ warmWorkspaceNavigation: false });
    expect(prefetchPartMock).not.toHaveBeenCalled();
    expect(prefetchProjectMock).not.toHaveBeenCalled();
  });

  it("prefetches exactly the hovered part", () => {
    renderParts();

    fireEvent.mouseEnter(rowLink("Part 3"));
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(prefetchPartMock).toHaveBeenCalledTimes(1);
    expect(prefetchPartMock).toHaveBeenCalledWith("job-3");
    expect(prefetchProjectMock).not.toHaveBeenCalled();
  });

  it("prefetches a project row on keyboard focus", () => {
    renderParts();

    fireEvent.focus(rowLink("Project 2"));
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(prefetchProjectMock).toHaveBeenCalledTimes(1);
    expect(prefetchProjectMock).toHaveBeenCalledWith("project-2");
    expect(prefetchPartMock).not.toHaveBeenCalled();
  });

  it("skips rows the pointer only passes over", () => {
    renderParts();

    for (const title of ["Part 1", "Part 2", "Part 3"]) {
      fireEvent.mouseEnter(rowLink(title));
      act(() => {
        vi.advanceTimersByTime(20);
      });
      fireEvent.mouseLeave(rowLink(title));
    }
    fireEvent.mouseEnter(rowLink("Part 4"));
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(prefetchPartMock).toHaveBeenCalledTimes(1);
    expect(prefetchPartMock).toHaveBeenCalledWith("job-4");
  });

  it("cancels a pending prefetch when the pointer leaves a row", () => {
    renderParts();

    fireEvent.mouseEnter(rowLink("Part 1"));
    act(() => {
      vi.advanceTimersByTime(20);
    });
    fireEvent.mouseLeave(rowLink("Part 1"));
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(prefetchPartMock).not.toHaveBeenCalled();
    expect(prefetchProjectMock).not.toHaveBeenCalled();
  });
});

describe("ClientParts bulk select and Unused", () => {
  beforeEach(() => {
    useClientHomeControllerMock.mockReturnValue({
      user: { id: "user-1", email: "client@example.com" },
      activeMembership: { organizationId: "org-1", role: "client" },
      isAuthInitializing: false,
      isVerifiedAuth: true,
      archivedJobsQuery: { data: [] },
      accessibleJobs: ROWS.filter((row) => row.kind === "part").map((row) => ({ id: row.id })),
      accessibleJobsQuery: { isLoading: false, isError: false, refetch: vi.fn() },
      sidebarProjects: [],
      summariesByJobId: new Map(),
      // Parts 1 and 2 sit in a project; the rest are in no project and no assembly.
      navigationModel: { partToProjectIds: new Map([["job-1", ["project-1"]], ["job-2", ["project-1"]]]) },
      workspaceAccessScope: "user-1:org-1:client",
      newJobFilePicker: { accept: "", handleFileInputChange: vi.fn(), inputRef: { current: null }, openFilePicker: vi.fn() },
      prefetchPart: prefetchPartMock,
      prefetchProject: prefetchProjectMock,
      handleCreateProjectFromSelection: vi.fn(),
      signOut: vi.fn(),
    });
  });

  it("marks parts no assembly or project uses as Unused and filters to them", () => {
    renderParts();

    expect(screen.getAllByTitle("Not used by any assembly or project")).toHaveLength(8);
    fireEvent.click(screen.getByRole("button", { name: "Unused" }));

    expect(itemLinks()).toHaveLength(8);
    expect(screen.queryByText("Part 1")).not.toBeInTheDocument();
    expect(screen.getByText("Part 3")).toBeInTheDocument();
  });

  it("shows a checkbox per row and a bulk bar once a row is selected", () => {
    renderParts();

    expect(screen.getAllByRole("checkbox", { name: /^Select Part/ })).toHaveLength(10);
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Part 2" }));
    const bar = screen.getByRole("region", { name: "Bulk actions" });
    expect(bar).toHaveTextContent("1 part selected");

    // With a selection, a plain row click selects that row instead of opening it.
    const notCancelled = fireEvent.click(rowLink("Part 5"));
    expect(notCancelled).toBe(false);
    expect(screen.getByRole("checkbox", { name: "Select Part 5" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Select Part 2" })).not.toBeChecked();
  });

  it("drops rows hidden by the Unused filter from the selection", () => {
    renderParts();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Part 1" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Part 3" }));
    expect(screen.getByRole("region", { name: "Bulk actions" })).toHaveTextContent("2 parts selected");

    fireEvent.click(screen.getByRole("button", { name: "Unused" }));
    expect(screen.getByRole("region", { name: "Bulk actions" })).toHaveTextContent("1 part selected");
  });
});
