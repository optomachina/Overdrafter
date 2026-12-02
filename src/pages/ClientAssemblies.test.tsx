import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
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

// Quote facts per row are summarizeLinkedPartQuotes' job (covered by its own tests); here a row is quoted when flagged.
vi.mock("@/features/quotes/linked-part-quotes", () => ({
  summarizeLinkedPartQuotes: (items: Array<{ job: { id: string }; quoted?: boolean }>) =>
    new Map(items.filter((item) => item.quoted).map((item) => [item.job.id, { unitPriceUsd: 10, source: "lowest", optionCount: 1 }])),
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
    archivedJobsQuery: { data: [] },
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

function LocationEcho() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}

function renderAt(path: string, page: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}><LocationEcho />{page}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const METADATA = new Map([
  ["job-assembly", metadata(["Dolly Configs r3.SLDASM", "Dolly Configs r3.step"])],
  ["job-assembly-lower", metadata(["caster frame.sldasm"])],
  ["job-part", metadata(["Dolly Deck HDPE.SLDPRT", "Dolly Deck HDPE.step"])],
  ["job-part-quoted", metadata(["Cardinal Caster.SLDPRT"])],
]);

function mockQuotes(quotedJobIds: string[], query: Record<string, unknown> = { isLoading: false, isError: false }) {
  const data = query.isLoading || query.isError ? undefined
    : [...METADATA.keys()].map((id) => ({ job: { id }, files: [], part: null, quoted: quotedJobIds.includes(id) }));
  workspaceMock.mockReturnValue({ factsByJobId: new Map(), metadataByJobId: METADATA, workspaceQuery: { data, ...query } });
}

const quoteFilter = (name: string) => within(screen.getByRole("group", { name: "Quote state" })).getByRole("button", { name });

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

  it.each([ ["/parts", <ClientParts key="p" />, "part"], ["/assemblies", <ClientAssemblies key="a" />, "assembly"] ])(
    "shows matching archived %s jobs even without live matches", (path, page, kind) => {
      mockController([], []);
      const archivedJobs = ["part", "assembly"].map((type) => ({
        job: { ...makeJob(type, "Hidden bracket"), archived_at: "2026-12-01T00:00:00Z" },
        summary: null, projectNames: [], fileNames: [type === "assembly" ? "bracket.SLDASM" : "bracket.SLDPRT"],
      }));
      const original = useClientHomeControllerMock.getMockImplementation()!;
      useClientHomeControllerMock.mockImplementation((...args) => ({ ...original(...args), archivedJobsQuery: { data: archivedJobs } }));
      renderAt(path, page);
      expect(screen.queryByText(/match in Trash/)).not.toBeInTheDocument();
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Hidden bracket" } });
      expect(screen.getByRole("link", { name: "1 match in Trash" })).toHaveAttribute("href", "/trash?q=Hidden%20bracket");
      expect(screen.getByText(`No matching ${kind === "part" ? "parts" : "assemblies"}`)).toBeInTheDocument();
    },
  );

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

describe("Needs quote / Quoted filter", () => {
  beforeEach(() => {
    mockController([...JOBS, makeJob("job-part-quoted", "Cardinal Caster")]);
    mockQuotes(["job-part-quoted", "job-assembly"]);
  });

  it("defaults to All, with project groups left to the Projects list", () => {
    renderAt("/parts", <ClientParts />);

    expect(quoteFilter("All")).toHaveAttribute("aria-pressed", "true");
    expect(rowTitles().sort()).toEqual(["Cardinal Caster", "Dolly Deck HDPE"]);
  });

  it("splits parts by real quote state, lists only parts, and syncs ?quote= keeping other params", () => {
    renderAt("/parts?fixture=dolly", <ClientParts />);

    fireEvent.click(quoteFilter("Needs quote"));
    expect(screen.getByTestId("location")).toHaveTextContent("/parts?fixture=dolly&quote=needs");
    expect(quoteFilter("Needs quote")).toHaveAttribute("aria-pressed", "true");
    expect(rowTitles()).toEqual(["Dolly Deck HDPE"]);

    fireEvent.click(quoteFilter("Quoted"));
    expect(screen.getByTestId("location")).toHaveTextContent("/parts?fixture=dolly&quote=quoted");
    expect(rowTitles()).toEqual(["Cardinal Caster"]);

    fireEvent.click(quoteFilter("All"));
    expect(screen.getByTestId("location")).toHaveTextContent(/^\/parts\?fixture=dolly$/);
    expect(rowTitles()).toHaveLength(2);
  });

  it("reads the filter from the URL and treats unknown values as All", () => {
    const { unmount } = renderAt("/assemblies?quote=quoted", <ClientAssemblies />);
    expect(rowTitles()).toEqual(["Dolly Configs r3"]);
    unmount();

    const needs = renderAt("/assemblies?quote=needs", <ClientAssemblies />);
    expect(rowTitles()).toEqual(["Caster Frame"]);
    needs.unmount();

    renderAt("/assemblies?quote=bogus", <ClientAssemblies />);
    expect(quoteFilter("All")).toHaveAttribute("aria-pressed", "true");
    expect(rowTitles().sort()).toEqual(["Caster Frame", "Dolly Configs r3"]);
  });

  it.each([
    ["/parts?quote=needs", ["job-part", "job-part-quoted"], "No parts need a quote."],
    ["/parts?quote=quoted", [], "No quoted parts yet."],
    ["/assemblies?quote=needs", ["job-assembly", "job-assembly-lower"], "No assemblies need a quote."],
    ["/assemblies?quote=quoted", [], "No quoted assemblies yet."],
  ])("explains an empty %s", (path, quoted, copy) => {
    mockQuotes(quoted);

    renderAt(path, path.startsWith("/parts") ? <ClientParts /> : <ClientAssemblies />);

    expect(screen.getByText(copy)).toBeInTheDocument();
  });

  it("shows the retryable error and keeps the quote filters disabled when quote data fails to load", () => {
    mockQuotes([], { isLoading: false, isError: true, refetch: refetchWorkspace });

    renderAt("/parts?quote=quoted", <ClientParts />);

    expect(screen.getByRole("alert")).toHaveTextContent("Parts could not be loaded.");
    expect(quoteFilter("All")).toHaveAttribute("aria-pressed", "true");
    expect(quoteFilter("Needs quote")).toBeDisabled();
    expect(quoteFilter("Quoted")).toBeDisabled();
  });

  it("disables the quote filters while quotes are loading", () => {
    mockQuotes([], { isLoading: true, isError: false });

    renderAt("/assemblies", <ClientAssemblies />);

    expect(quoteFilter("Needs quote")).toBeDisabled();
    expect(quoteFilter("Quoted")).toHaveAttribute("title", "Checking quotes…");
    expect(quoteFilter("All")).toBeEnabled();
  });
});
