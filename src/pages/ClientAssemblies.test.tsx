import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ClientAssemblies from "./ClientAssemblies";
import ClientParts from "./ClientParts";

const useClientHomeControllerMock = vi.fn();
const workspaceMock = vi.fn();
const refetchJobs = vi.fn();
const refetchWorkspace = vi.fn();

vi.mock("@/features/quotes/use-client-home-controller", () => ({
  useClientHomeController: (...args: unknown[]) => useClientHomeControllerMock(...args),
}));

vi.mock("@/features/notifications/use-client-workspace-notifications", () => ({
  useClientWorkspaceNotifications: () => null,
}));

vi.mock("@/features/quotes/use-quote-intelligence-workspace", () => ({
  useQuoteIntelligenceWorkspace: () => workspaceMock(),
}));

vi.mock("@/components/quote-intelligence/QuoteIntelligenceShell", () => ({
  QuoteIntelligenceShell: ({ title, children }: { title: string; children: ReactNode }) => (
    <>
      <h1>{title}</h1>
      {children}
    </>
  ),
}));

vi.mock("@/components/chat/WorkspaceAccountMenu", () => ({
  WorkspaceAccountMenu: () => null,
}));

function makeJob(id: string, title: string) {
  return {
    id,
    title,
    description: null,
    status: "uploaded",
    tags: [],
    requested_service_kinds: [],
    primary_service_kind: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  };
}

function metadata(fileNames: string[]) {
  return { material: null, finish: null, process: null, threads: null, tightestToleranceInch: null, fileNames };
}

const JOBS = [
  makeJob("job-assembly", "Dolly Configs r3"),
  makeJob("job-assembly-lower", "Caster Frame"),
  makeJob("job-part", "Dolly Deck HDPE"),
];

function mockController(jobs = JOBS, projects = [{ id: "project-1", name: "WPT2 Dolly", partCount: 3, updatedAt: null }]) {
  useClientHomeControllerMock.mockReturnValue({
    user: { id: "user-1", email: "client@example.com" },
    activeMembership: { organizationId: "org-1", role: "client" },
    isAuthInitializing: false,
    isVerifiedAuth: true,
    accessibleJobs: jobs,
    accessibleJobsQuery: { isLoading: false, isError: false, refetch: refetchJobs },
    sidebarProjects: projects,
    summariesByJobId: new Map(),
    navigationModel: { partToProjectIds: new Map() },
    workspaceAccessScope: "user-1:org-1:client",
    newJobFilePicker: { accept: "", handleFileInputChange: vi.fn(), inputRef: { current: null }, openFilePicker: vi.fn() },
    prefetchPart: vi.fn(),
    prefetchProject: vi.fn(),
    signOut: vi.fn(),
  });
}

function renderAt(path: string, page: ReactNode) {
  return render(<MemoryRouter initialEntries={[path]}>{page}</MemoryRouter>);
}

function rowTitles() {
  return screen.queryAllByRole("link").map((link) => link.querySelector(".font-display")?.textContent);
}

describe("Assemblies and Parts lists", () => {
  beforeEach(() => {
    refetchJobs.mockReset();
    refetchWorkspace.mockReset();
    mockController();
    workspaceMock.mockReturnValue({
      factsByJobId: new Map(),
      metadataByJobId: new Map([
        ["job-assembly", metadata(["Dolly Configs r3.SLDASM", "Dolly Configs r3.step"])],
        ["job-assembly-lower", metadata(["caster frame.sldasm"])],
        ["job-part", metadata(["Dolly Deck HDPE.SLDPRT", "Dolly Deck HDPE.step"])],
      ]),
      workspaceQuery: { data: [], isLoading: false, isError: false, refetch: refetchWorkspace },
    });
  });

  it("lists only native SOLIDWORKS assemblies, linking to the assembly detail", () => {
    renderAt("/assemblies", <ClientAssemblies />);

    expect(screen.getByRole("heading", { name: "Assemblies", level: 1 })).toBeInTheDocument();
    expect(rowTitles().sort()).toEqual(["Caster Frame", "Dolly Configs r3"]);
    expect(screen.getByText("Dolly Configs r3").closest("a")).toHaveAttribute("href", "/assemblies/job-assembly");
    expect(screen.queryByText("WPT2 Dolly")).not.toBeInTheDocument();
  });

  it("keeps native assemblies and project groups off Parts and drops the type filter", () => {
    renderAt("/parts", <ClientParts />);

    expect(screen.getByRole("heading", { name: "Parts", level: 1 })).toBeInTheDocument();
    expect(rowTitles().sort()).toEqual(["Dolly Deck HDPE"]);
    expect(screen.queryByRole("group", { name: "Part type" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Assemblies" })).not.toBeInTheDocument();
  });

  it("explains how to add an assembly when there are none", () => {
    mockController([makeJob("job-part", "Dolly Deck HDPE")], []);

    renderAt("/assemblies", <ClientAssemblies />);

    expect(screen.getByText("No assemblies yet")).toBeInTheDocument();
    expect(
      screen.getByText("Upload a SOLIDWORKS assembly (.SLDASM) with its parts to see it here."),
    ).toBeInTheDocument();
  });

  it.each([
    ["/assemblies", <ClientAssemblies key="assemblies" />, "Assemblies could not be loaded."],
    ["/parts", <ClientParts key="parts" />, "Parts could not be loaded."],
  ])("shows a retryable error on %s when the file metadata read fails", (path, page, message) => {
    workspaceMock.mockReturnValue({
      factsByJobId: new Map(),
      metadataByJobId: new Map(),
      workspaceQuery: { data: undefined, isLoading: false, isError: true, refetch: refetchWorkspace },
    });

    renderAt(path, page);

    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText("No assemblies yet")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetchWorkspace).toHaveBeenCalledTimes(1);
    expect(refetchJobs).not.toHaveBeenCalled();
  });

  it("separates an empty Parts list from a search with no matches", () => {
    mockController([], []);
    workspaceMock.mockReturnValue({
      factsByJobId: new Map(),
      metadataByJobId: new Map(),
      workspaceQuery: { data: undefined, isLoading: false, isError: false, refetch: refetchWorkspace },
    });

    renderAt("/parts", <ClientParts />);

    expect(screen.getByText("No parts yet")).toBeInTheDocument();
    expect(screen.getByText("Upload a part package to add accessible artifacts.")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz" } });
    expect(screen.getByText("No matching parts")).toBeInTheDocument();
  });

  it("uses assembly copy when an Assemblies search has no matches", () => {
    renderAt("/assemblies", <ClientAssemblies />);

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "no-such-assembly" } });

    expect(screen.getByText("No matching assemblies")).toBeInTheDocument();
    expect(
      screen.getByText("Change the search or upload a SOLIDWORKS assembly (.SLDASM) with its parts."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/upload a part package/)).not.toBeInTheDocument();
  });
});
