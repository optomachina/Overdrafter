import { buildPartCollection, buildGlobalSearchResults, parseEngineeringQuery } from "@/features/quotes/quote-intelligence-view-model";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ClientSearch from "./ClientSearch";
import ClientParts from "./ClientParts";
import ClientQuotes from "./ClientQuotes";
import type { WorkspaceNotificationsController } from "@/features/notifications/use-workspace-notifications";

const importedCollection = vi.hoisted(() => vi.fn(async (): Promise<import("@/features/quotes/api/imported-part-collection-api").ImportedCollectionAssembly[]> => []));
vi.mock("@/features/quotes/api/imported-part-collection-api", () => ({
  fetchImportedPartCollection: importedCollection,
  fetchVisibleCadImportStatuses: vi.fn(async () => []),
}));

const useClientHomeControllerMock = vi.fn();
const accountMenuMock = vi.fn();
const fetchActivityMock = vi.fn();
const fetchPlatformAdminNotificationsMock = vi.fn();

vi.mock("@/features/quotes/api/workspace-access", () => ({
  fetchClientActivityEventsByJobIds: (...args: unknown[]) => fetchActivityMock(...args),
  fetchPlatformAdminNotifications: (...args: unknown[]) => fetchPlatformAdminNotificationsMock(...args),
}));

vi.mock("@/features/quotes/use-client-home-controller", () => ({
  useClientHomeController: () => useClientHomeControllerMock(),
}));

vi.mock("@/features/quotes/use-quote-intelligence-workspace", () => ({
  useQuoteIntelligenceWorkspace: () => ({
    factsByJobId: new Map(),
    metadataByJobId: new Map(),
    workspaceQuery: { isLoading: false },
  }),
}));

vi.mock("@/components/quote-intelligence/useQuoteReferences", () => ({
  useQuoteReferences: () => new Map(),
}));

vi.mock("@/features/quotes/quote-intelligence-view-model", () => ({
  buildAppAwareHref: (href: string) => href,
  buildGlobalSearchResults: vi.fn(() => []),
  buildPartCollection: vi.fn(() => []),
  buildQuoteCollection: () => [],
  filterPartCollection: () => [],
  filterQuoteCollection: () => [],
  parseEngineeringQuery: vi.fn(() => ({ chips: [] })),
}));

vi.mock("@/components/quote-intelligence/QuoteIntelligenceShell", () => ({
  QuoteIntelligenceShell: ({ children, accountSlot }: { children: ReactNode; accountSlot: ReactNode }) => <>{accountSlot}{children}</>,
}));

vi.mock("@/components/chat/WorkspaceAccountMenu", () => ({
  WorkspaceAccountMenu: (props: { notificationCenter?: WorkspaceNotificationsController }) => {
    accountMenuMock(props);
    return null;
  },
}));

vi.mock("@/components/quote-intelligence/QuoteIntelligenceLanding", () => ({
  QuoteIntelligenceLanding: () => null,
}));

vi.mock("@/components/SignInDialog", () => ({
  SignInDialog: () => null,
}));

function SearchHistoryControls() {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <>
      <div data-testid="location-search">{location.search}</div>
      <button type="button" onClick={() => navigate(-1)}>
        Back
      </button>
    </>
  );
}

function QueryWrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
}

function renderSearch() {
  return render(
    <MemoryRouter
      initialEntries={["/search?q=first&app=ios", "/search?q=history&app=ios"]}
      initialIndex={1}
    >
      <SearchHistoryControls />
      <Routes>
        <Route path="/search" element={<ClientSearch />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: QueryWrapper },
  );
}

describe("ClientSearch", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

  beforeEach(() => {
    vi.clearAllMocks();
    importedCollection.mockResolvedValue([]);
    vi.mocked(buildPartCollection).mockReturnValue([]);
    vi.mocked(buildGlobalSearchResults).mockReturnValue([]);
    vi.mocked(parseEngineeringQuery).mockReturnValue({ raw: "", normalized: "", tokens: [], chips: [] });
    fetchActivityMock.mockResolvedValue([]);
    fetchPlatformAdminNotificationsMock.mockResolvedValue([]);
    window.localStorage.clear();
    vi.stubGlobal("Notification", { permission: "default" });
    useClientHomeControllerMock.mockReturnValue({
      user: { id: "user-1", email: "client@example.com" },
      activeMembership: { organizationId: "org-1", role: "client" },
      isAuthInitializing: false,
      accessibleJobs: [{ id: "job-1" }],
      isPlatformAdmin: false,
      accessibleJobsQuery: {
        isLoading: false,
        isError: false,
        refetch: vi.fn(),
      },
      sidebarProjects: [],
      archivedJobsQuery: { data: [] },
      archivedProjectsQuery: { data: [] },
      summariesByJobId: new Map(),
      navigationModel: { partToProjectIds: new Map() },
      workspaceAccessScope: "user-1:org-1:client",
      newJobFilePicker: {
        accept: "",
        handleFileInputChange: vi.fn(),
        inputRef: { current: null },
        openFilePicker: vi.fn(),
      },
      signOut: vi.fn(),
    });
  });

  it.each([
    ["ClientParts", ClientParts],
    ["ClientQuotes", ClientQuotes],
    ["ClientSearch", ClientSearch],
  ])("%s supplies browser permission and client preferences to the account menu", async (_name, Page) => {
    render(<MemoryRouter><Page /></MemoryRouter>, { wrapper: QueryWrapper });

    await waitFor(() => expect(accountMenuMock).toHaveBeenLastCalledWith(expect.objectContaining({
      notificationCenter: expect.objectContaining({
        browserPermission: "default",
        supportedTypes: ["client.quote_package_ready"],
        isLoading: false,
        errorMessage: null,
        items: [],
      }),
    })));
    await waitFor(() => expect(fetchActivityMock).toHaveBeenCalledWith(["job-1"], 12));
  });

  it.each(["on", "off"])("applies purchased search visibility and preserves URL state with the import flag %s", async (flag) => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", flag === "on" ? "1" : "0");
    const actual = await vi.importActual<typeof import("@/features/quotes/quote-intelligence-view-model")>("@/features/quotes/quote-intelligence-view-model");
    vi.mocked(buildPartCollection).mockImplementation(actual.buildPartCollection);
    vi.mocked(buildGlobalSearchResults).mockImplementation(actual.buildGlobalSearchResults);
    vi.mocked(parseEngineeringQuery).mockImplementation(actual.parseEngineeringQuery);
    const controller = useClientHomeControllerMock.getMockImplementation()!();
    useClientHomeControllerMock.mockReturnValue({ ...controller, accessibleJobs: [{
      id: "synthetic-package", title: "Synthetic package", description: null, status: "uploaded", tags: [],
      requested_service_kinds: [], primary_service_kind: null, created_at: "2026-12-01", updated_at: "2026-12-01",
    }] });
    importedCollection.mockResolvedValue([{ jobId: "synthetic-package", rootKind: "assembly", name: "Synthetic assembly", parts: [
      { itemId: "made", name: "Synthetic made bracket", partNumber: null, purchased: false, preview: null },
      { itemId: "bought", name: "Synthetic purchased bracket", partNumber: null, purchased: true, preview: null },
    ] }]);
    const renderAt = (path: string) => render(<MemoryRouter initialEntries={[path]}><SearchHistoryControls /><ClientSearch /></MemoryRouter>, { wrapper: QueryWrapper });
    const view = renderAt("/search?q=bracket&app=ios");
    if (flag === "off") {
      expect(screen.queryByRole("button", { name: "Show purchased" })).not.toBeInTheDocument();
      expect(importedCollection).not.toHaveBeenCalled();
      expect(screen.getByText("No accessible matches")).toBeInTheDocument();
      return;
    }
    expect(await screen.findByText("Synthetic made bracket")).toBeInTheDocument();
    expect(screen.queryByText("Synthetic purchased bracket")).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "Show purchased" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(await screen.findByText("Synthetic purchased bracket")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("location-search")).toHaveTextContent("?q=bracket&app=ios&purchased=show");
    view.unmount();
    renderAt("/search?q=bracket&app=ios&purchased=show");
    expect(await screen.findByText("Synthetic purchased bracket")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show purchased" }));
    expect(screen.queryByText("Synthetic purchased bracket")).not.toBeInTheDocument();
    expect(screen.getByTestId("location-search")).toHaveTextContent(/^\?q=bracket&app=ios$/);
  });

  it("writes a trimmed query while letting browser history restore the input", async () => {
    renderSearch();

    const input = screen.getByRole("searchbox");
    expect(input).toHaveValue("history");

    fireEvent.change(input, { target: { value: "  local query  " } });

    await waitFor(() => {
      expect(screen.getByTestId("location-search")).toHaveTextContent("?q=local+query&app=ios");
    });
    expect(input).toHaveValue("  local query  ");

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    await waitFor(() => {
      expect(input).toHaveValue("first");
      expect(screen.getByTestId("location-search")).toHaveTextContent("?q=first&app=ios");
    });
  });

  it("warns on import read failure, retains ordinary search results and retries", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    const actual = await vi.importActual<typeof import("@/features/quotes/quote-intelligence-view-model")>("@/features/quotes/quote-intelligence-view-model");
    vi.mocked(buildPartCollection).mockImplementation(actual.buildPartCollection);
    vi.mocked(buildGlobalSearchResults).mockImplementation(actual.buildGlobalSearchResults);
    vi.mocked(parseEngineeringQuery).mockImplementation(actual.parseEngineeringQuery);
    const controller = useClientHomeControllerMock.getMockImplementation()!();
    useClientHomeControllerMock.mockReturnValue({ ...controller, accessibleJobs: [{
      id: "synthetic-package", title: "Synthetic ordinary bracket", description: null, status: "uploaded", tags: [],
      requested_service_kinds: [], primary_service_kind: null, created_at: "2026-12-01", updated_at: "2026-12-01",
    }] });
    importedCollection.mockRejectedValueOnce(new Error("Read unavailable")).mockResolvedValue([
      { jobId: "synthetic-package", rootKind: "assembly", name: "Synthetic assembly", parts: [
        { itemId: "made", name: "Synthetic imported bracket", partNumber: null, purchased: false, preview: null },
      ] },
    ]);
    render(<MemoryRouter initialEntries={["/search?q=bracket"]}><ClientSearch /></MemoryRouter>, { wrapper: QueryWrapper });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Imported parts and assemblies could not be loaded.");
    expect(screen.getByText("Synthetic ordinary bracket")).toBeInTheDocument();
    expect(screen.queryByText("Building your accessible index…")).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Synthetic imported bracket")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(["  updated query  ", "   "])("keeps the current input %j when purchased toggles before debounce", async (query) => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    vi.useFakeTimers();
    renderSearch();
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const input = screen.getByRole("searchbox");
    fireEvent.change(input, { target: { value: query } });
    fireEvent.click(screen.getByRole("button", { name: "Show purchased" }));
    expect(input).toHaveValue(query);
    const expectedSearch = query.trim() ? "?q=updated+query&app=ios&purchased=show" : "?app=ios&purchased=show";
    expect(screen.getByTestId("location-search").textContent).toBe(expectedSearch);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(input).toHaveValue(query);
    expect(screen.getByTestId("location-search").textContent).toBe(expectedSearch);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(input).toHaveValue("first");
  });
});
