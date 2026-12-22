import { UncertainQuoteSave } from "@/features/quotes/api/shared/selection-outcome";
import { markQuoteAsTrustedLive, createVendorQuoteFixture, createPublishedQuoteOptionsFixture, createOfflineQuoteOptionsClient, expectOfflineQuoteOptionsRecovery } from "@/test-support/project-quote-workspace";
import "@testing-library/jest-dom/vitest";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ClientPartRequirementView,
  ClientQuoteWorkspaceItem,
  ClientQuoteRequestStatus,
  PublishedQuoteOptionRecord,
  QuoteRequestRecord,
  QuoteRunRecord,
  VendorCapabilityProfileRecord,
} from "@/features/quotes/types";
import { createClientQuoteWorkspaceItemFixture } from "@/features/quotes/client-workspace-fixtures";
import { parseRequestIntake } from "@/features/quotes/request-intake";
import ClientProject from "./ClientProject";
import { useClientProjectController } from "@/features/quotes/use-client-project-controller";


function syntheticCadFile(name: string, contents: string): File {
  const file = new File([contents], name);
  const bytes = new TextEncoder().encode(contents);
  Object.defineProperty(file, "slice", { value: (start: number, end: number) => ({
    text: async () => contents.slice(start, end),
    arrayBuffer: async () => bytes.slice(start, end).buffer,
  }) });
  return file;
}

const {
  api,
  mockQuoteCollectionMode,
  mockUseAppSession,
  mockUseIsMobile,
  prefetchProjectPage,
  prefetchPartPage,
  toastMock,
} = vi.hoisted(() => ({
  api: {
    archiveJob: vi.fn(),
    archiveProject: vi.fn(),
    assignJobToProject: vi.fn(),
    createClientDraft: vi.fn(),
    createJobsFromUploadFiles: vi.fn(),
    createProject: vi.fn(),
    deleteArchivedJob: vi.fn(),
    deleteArchivedJobs: vi.fn(),
    dissolveProject: vi.fn(),
    fetchAccessibleJobs: vi.fn(),
    fetchAccessibleProjects: vi.fn(),
    fetchArchivedJobs: vi.fn(),
    fetchArchivedProjects: vi.fn(),
    fetchClientActivityEventsByJobIds: vi.fn(),
    fetchClientQuoteWorkspaceByJobIds: vi.fn(),
    fetchVendorCapabilityProfiles: vi.fn(),
    fetchJobVendorPreferenceContext: vi.fn(),
    fetchProjectAssigneeProfiles: vi.fn(),
    fetchJobPartSummariesByJobIds: vi.fn(),
    fetchJobsByProject: vi.fn(),
    fetchProject: vi.fn(),
    fetchProjectInvites: vi.fn(),
    fetchProjectJobMembershipsByJobIds: vi.fn(),
    fetchProjectMemberships: vi.fn(),
    fetchSidebarPins: vi.fn(),
    inviteProjectMember: vi.fn(),
    isArchivedDeleteCapabilityError: vi.fn(() => false),
    isProjectCollaborationSchemaUnavailable: vi.fn(),
    pinJob: vi.fn(),
    pinProject: vi.fn(),
    reconcileJobParts: vi.fn(),
    removeJobFromProject: vi.fn(),
    removeProjectMember: vi.fn(),
    cancelQuoteRequest: vi.fn(),
    requestExtraction: vi.fn(),
    requestQuotes: vi.fn(),
    persistClientQuoteSelection: vi.fn(),
    setJobVendorPreferences: vi.fn(),
    setJobSelectedVendorQuoteOffer: vi.fn(),
    setProjectVendorPreferences: vi.fn(),
    unarchiveJob: vi.fn(),
    unarchiveProject: vi.fn(),
    unpinJob: vi.fn(),
    unpinProject: vi.fn(),
    updateClientPartRequest: vi.fn(),
    updateProject: vi.fn(),
    uploadFilesToJob: vi.fn(),
  },
  mockQuoteCollectionMode: vi.fn(() => ({
    automaticEnabled: true,
    hasAutomaticEntitlement: true,
    isLoading: false,
    plan: "pro" as "free" | "pro" | null,
    setAutomaticEnabled: vi.fn(),
  })),
  mockUseAppSession: vi.fn(),
  mockUseIsMobile: vi.fn(() => false),
  prefetchProjectPage: vi.fn(),
  prefetchPartPage: vi.fn(),
  toastMock: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@/features/quotes/api", () => api);
vi.mock("@/components/CadPreviewThumbnail", () => ({
  CadPreviewThumbnail: ({ asset, fallbackSource }: { asset: { id: string } | null; fallbackSource: { fileName: string } | null }) => (
    <span role="img" aria-label="Isometric CAD sketch preview" data-asset={asset?.id} data-file={fallbackSource?.fileName} />
  ),
}));
const fetchCadImports = vi.hoisted(() => vi.fn());
vi.mock("@/features/quotes/api/cad-imports-api", () => ({ fetchJobCadImports: fetchCadImports }));
vi.mock("@/features/quotes/api/archive-api", () => ({
  archiveJob: api.archiveJob,
  deleteArchivedJobs: api.deleteArchivedJobs,
  isArchivedDeleteCapabilityError: api.isArchivedDeleteCapabilityError,
  unarchiveJob: api.unarchiveJob,
}));
vi.mock("@/features/quotes/api/extraction-api", () => ({
  reconcileJobParts: api.reconcileJobParts,
  requestExtraction: api.requestExtraction,
}));
vi.mock("@/features/quotes/api/jobs-api", () => ({
  createClientDraft: api.createClientDraft,
  updateClientPartRequest: api.updateClientPartRequest,
}));
vi.mock("@/features/quotes/api/projects-api", () => ({
  archiveProject: api.archiveProject,
  assignJobToProject: api.assignJobToProject,
  createProject: api.createProject,
  dissolveProject: api.dissolveProject,
  fetchProject: api.fetchProject,
  fetchProjectInvites: api.fetchProjectInvites,
  fetchProjectMemberships: api.fetchProjectMemberships,
  inviteProjectMember: api.inviteProjectMember,
  pinJob: api.pinJob,
  pinProject: api.pinProject,
  removeJobFromProject: api.removeJobFromProject,
  removeProjectMember: api.removeProjectMember,
  unarchiveProject: api.unarchiveProject,
  unpinJob: api.unpinJob,
  unpinProject: api.unpinProject,
  updateProject: api.updateProject,
}));
vi.mock("@/features/quotes/api/quote-requests-api", () => ({
  cancelQuoteRequest: api.cancelQuoteRequest,
  requestManualQuotes: api.requestQuotes,
  requestQuotes: api.requestQuotes,
  persistClientQuoteSelection: api.persistClientQuoteSelection,
  setJobSelectedVendorQuoteOffer: api.setJobSelectedVendorQuoteOffer,
}));
vi.mock("@/features/quotes/organization-entitlements", () => ({
  useOrganizationQuoteCollectionMode: () => mockQuoteCollectionMode(),
}));
vi.mock("@/features/quotes/api/vendor-preferences-api", () => ({
  fetchJobVendorPreferenceContext: api.fetchJobVendorPreferenceContext,
  setJobVendorPreferences: api.setJobVendorPreferences,
  setProjectVendorPreferences: api.setProjectVendorPreferences,
}));
vi.mock("@/features/quotes/api/shared/schema-runtime", () => ({
  isProjectCollaborationSchemaUnavailable: api.isProjectCollaborationSchemaUnavailable,
}));
vi.mock("@/features/quotes/api/uploads-api", () => ({
  createJobsFromUploadFiles: api.createJobsFromUploadFiles,
  uploadFilesToJob: api.uploadFilesToJob,
}));
vi.mock("@/features/quotes/api/workspace-access", () => ({
  fetchAccessibleJobs: api.fetchAccessibleJobs,
  fetchAccessibleProjects: api.fetchAccessibleProjects,
  fetchArchivedJobs: api.fetchArchivedJobs,
  fetchArchivedProjects: api.fetchArchivedProjects,
  fetchClientActivityEventsByJobIds: api.fetchClientActivityEventsByJobIds,
  fetchClientQuoteWorkspaceByJobIds: api.fetchClientQuoteWorkspaceByJobIds,
  fetchVendorCapabilityProfiles: api.fetchVendorCapabilityProfiles,
  fetchProjectAssigneeProfiles: api.fetchProjectAssigneeProfiles,
  fetchJobPartSummariesByJobIds: api.fetchJobPartSummariesByJobIds,
  fetchJobsByProject: api.fetchJobsByProject,
  fetchProjectJobMembershipsByJobIds: api.fetchProjectJobMembershipsByJobIds,
  fetchSidebarPins: api.fetchSidebarPins,
}));

vi.mock("@/features/quotes/workspace-navigation", async () => {
  const actual = await vi.importActual<typeof import("@/features/quotes/workspace-navigation")>(
    "@/features/quotes/workspace-navigation",
  );

  return {
    ...actual,
    prefetchProjectPage,
    prefetchPartPage,
  };
});

vi.mock("@/hooks/use-app-session", () => ({
  useAppSession: () => mockUseAppSession(),
}));

vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: () => mockUseIsMobile(),
}));

vi.mock("sonner", () => ({
  toast: toastMock,
}));

let lastAccountMenuProps: Record<string, unknown> | null = null;
let lastComposerSubmit:
  | ((input: { prompt: string; files: File[]; clear: () => void }) => Promise<void>)
  | null = null;

vi.mock("@/components/quote-intelligence/QuoteIntelligenceShell", () => ({
  QuoteIntelligenceShell: ({
    children,
    title,
    uploadSlot,
    accountSlot,
  }: {
    children?: ReactNode;
    title?: string;
    uploadSlot?: ReactNode;
    accountSlot?: ReactNode;
  }) => (
    <div>
      <div data-testid="shell-header">{title}</div>
      <div data-testid="shell-upload">{uploadSlot}</div>
      <div>{children}</div>
      <div>{accountSlot}</div>
    </div>
  ),
}));

vi.mock("@/components/chat/WorkspaceAccountMenu", () => ({
  WorkspaceAccountMenu: (props: Record<string, unknown>) => {
    lastAccountMenuProps = props;
    return <div>Account Menu</div>;
  },
}));

vi.mock("@/components/chat/ProjectMembersDialog", () => ({
  ProjectMembersDialog: () => null,
}));

vi.mock("@/components/chat/SearchPartsDialog", () => ({
  SearchPartsDialog: () => null,
}));

vi.mock("@/components/chat/PromptComposer", () => ({
  PromptComposer: (props: {
    onSubmit?: (input: { prompt: string; files: File[]; clear: () => void }) => Promise<void>;
  }) => {
    lastComposerSubmit = props.onSubmit ?? null;
    return <div>Composer</div>;
  },
}));

vi.mock("@/components/quotes/ClientQuoteAssetPanels", () => ({
  ClientCadPreviewPanel: () => <div>CAD</div>,
  ClientDrawingPreviewPanel: () => <div>Drawing</div>,
}));

vi.mock("@/components/quotes/ClientQuoteDecisionPanel", () => ({
  ClientQuoteDecisionPanel: ({
    title,
    quoteDataStatus,
    quoteDataMessage,
    emptyState,
    options,
    onSelect,
    previousSelectionUnavailable,
  }: {
    previousSelectionUnavailable?: boolean;
    title?: string;
    quoteDataStatus?: string;
    quoteDataMessage?: string | null;
    emptyState?: string;
    options?: Array<{ vendorLabel?: string; persistedOfferId?: string }>;
    onSelect: (option: unknown) => void;
  }) => {
    const deadlinePrefix = "No quotes meet the due date.";
    const deadlineDetail =
      emptyState && emptyState.startsWith(deadlinePrefix)
        ? emptyState.slice(deadlinePrefix.length).trim()
        : null;

    return (
      <div data-testid="quote-decision-panel">
        {previousSelectionUnavailable ? <span>Previous choice unavailable</span> : null}
        {title ? <div>{title}</div> : null}
        {quoteDataStatus === "schema_unavailable" ? (
          <>
            <div>Quote comparison is unavailable</div>
            {quoteDataMessage ? <div>{quoteDataMessage}</div> : null}
          </>
        ) : quoteDataStatus === "invalid_for_plotting" ? (
          <>
            <div>Quote rows were loaded but could not be plotted</div>
            {quoteDataMessage ? <div>{quoteDataMessage}</div> : null}
          </>
        ) : options && options.length > 0 ? (
          options.map((option, index) => (
            <button type="button" key={index} aria-label={`Select ${option.persistedOfferId}`} onClick={() => onSelect(option)}>
              {option.vendorLabel}
            </button>
          ))
        ) : deadlineDetail ? (
          <>
            <div>No quotes meet the due date</div>
            <div>{deadlineDetail}</div>
          </>
        ) : emptyState ? (
          <div>{emptyState}</div>
        ) : null}
      </div>
    );
  },
}));

function buildProjectTree(initialEntry: string, queryClient: QueryClient) {
  function LocationProbe() {
    const location = useLocation();
    return (
      <>
        <div data-testid="location-path">{location.pathname}</div>
        <div data-testid="location-search">{location.search}</div>
      </>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <LocationProbe />
        <Routes>
          <Route path="/projects/:projectId" element={<ClientProject />} />
          <Route path="/parts/:jobId" element={<div>Part Route</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderWithClient(initialEntry: string) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  const view = render(buildProjectTree(initialEntry, queryClient));

  return {
    ...view,
    rerenderProject: () => view.rerender(buildProjectTree(initialEntry, queryClient)),
  };
}

function createDeferredPromise<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

type InspectorQuoteStatus = Extract<
  ClientQuoteRequestStatus,
  "queued" | "requesting" | "received" | "failed" | "canceled"
>;

type WorkspaceItemOverrides = {
  summary?: ReturnType<typeof createClientQuoteWorkspaceItemFixture>["summary"];
  approvedRequirement?: ReturnType<typeof createClientQuoteWorkspaceItemFixture>["part"]["approvedRequirement"];
  clientRequirement?: ClientPartRequirementView | null;
  latestQuoteRequest?: QuoteRequestRecord | null;
  latestQuoteRun?: QuoteRunRecord | null;
};

function createQuoteRequestFixture(overrides: Partial<QuoteRequestRecord> = {}): QuoteRequestRecord {
  return {
    id: "request-1",
    organization_id: "org-1",
    job_id: "job-1",
    requested_by: "user-1",
    requested_vendors: ["xometry"],
    request_mode: "automatic",
    service_request_line_item_id: null,
    status: "queued",
    failure_reason: null,
    received_at: null,
    failed_at: null,
    canceled_at: null,
    free_quote_item_id: null,
    free_quote_unlimited: false,
    item_version_id: null,
    created_at: "2026-03-01T01:00:00Z",
    updated_at: "2026-03-01T01:00:00Z",
    ...overrides,
  };
}

function createQuoteRunFixture(overrides: Partial<QuoteRunRecord> = {}): QuoteRunRecord {
  return {
    id: "run-1",
    quote_request_id: null,
    job_id: "job-1",
    organization_id: "org-1",
    initiated_by: "user-1",
    status: "queued",
    requested_auto_publish: false,
    created_at: "2026-03-01T01:00:00Z",
    updated_at: "2026-03-01T01:00:00Z",
    ...overrides,
  };
}

function createWorkspaceItemFixture(overrides: WorkspaceItemOverrides = {}) {
  const workspaceItem = createClientQuoteWorkspaceItemFixture(overrides);

  if (
    overrides.approvedRequirement === undefined &&
    workspaceItem.part?.approvedRequirement
  ) {
    workspaceItem.part.approvedRequirement = {
      ...workspaceItem.part.approvedRequirement,
      spec_snapshot: {
        ...((workspaceItem.part.approvedRequirement.spec_snapshot as Record<string, unknown> | null) ?? {}),
        process: "CNC milling",
      },
    };
  }

  return workspaceItem;
}

function createVendorCapabilityProfile(
  overrides: Partial<VendorCapabilityProfileRecord> = {},
): VendorCapabilityProfileRecord {
  return {
    vendor_name: "xometry",
    process_types: ["cnc_milling"],
    materials: ["aluminum"],
    tolerance_min_mm: 0.01,
    tolerance_max_mm: 1,
    max_part_size_mm: 1000,
    min_quantity: 1,
    max_quantity: 1000,
    geographic_region: "United States",
    certifications: ["ISO 9001"],
    quality_score: 90,
    lead_time_reliability: 88,
    cost_competitiveness: 85,
    domestic_us: true,
    updated_at: "2026-07-31T00:00:00Z",
    ...overrides,
  };
}


function createProjectSummaryWorkspaceItem(input: {
  jobId: string;
  partId: string;
  partNumber: string;
  description: string;
  totalPriceUsd?: number | null;
  leadTimeBusinessDays?: number | null;
  quoteStatus?: ClientQuoteRequestStatus;
}): ClientQuoteWorkspaceItem {
  const base = createWorkspaceItemFixture();
  const offerId = `${input.jobId}-offer-1`;
  const selectedPriceUsd = input.totalPriceUsd ?? null;
  const selectedLeadTimeBusinessDays = input.leadTimeBusinessDays ?? null;
  const hasSelection = selectedPriceUsd !== null && selectedLeadTimeBusinessDays !== null;
  const vendorQuotes = hasSelection
    ? [
        markQuoteAsTrustedLive(createVendorQuoteFixture({
          resultId: `${input.jobId}-result-1`,
          offerId,
          supplier: `${input.partNumber} Supplier`,
          totalPriceUsd: selectedPriceUsd,
          leadTimeBusinessDays: selectedLeadTimeBusinessDays,
        })),
      ]
    : [];

  return {
    ...base,
    job: {
      ...base.job,
      id: input.jobId,
      title: input.partNumber,
      selected_vendor_quote_offer_id: hasSelection ? offerId : null,
    },
    summary: {
      ...base.summary,
      jobId: input.jobId,
      partNumber: input.partNumber,
      description: input.description,
      selectedSupplier: hasSelection ? `${input.partNumber} Supplier` : null,
      selectedPriceUsd,
      selectedLeadTimeBusinessDays,
    },
    part: base.part
      ? {
          ...base.part,
          id: input.partId,
          job_id: input.jobId,
          name: input.partNumber,
          approvedRequirement: base.part.approvedRequirement
            ? {
                ...base.part.approvedRequirement,
                part_id: input.partId,
                part_number: input.partNumber,
                description: input.description,
              }
            : null,
          vendorQuotes,
        }
      : null,
    latestQuoteRequest:
      input.quoteStatus && input.quoteStatus !== "not_requested"
        ? createQuoteRequestFixture({
            id: `${input.jobId}-request`,
            job_id: input.jobId,
            status: input.quoteStatus,
            received_at: input.quoteStatus === "received" ? "2026-03-01T02:00:00Z" : null,
          })
        : null,
  };
}

function createProjectJobFixture(input: {
  jobId: string;
  title: string;
  selectedVendorQuoteOfferId?: string | null;
}) {
  return {
    id: input.jobId,
    organization_id: "org-1",
    project_id: "project-1",
    created_by: "user-1",
    title: input.title,
    description: null,
    status: "ready_to_quote",
    source: "client_home",
    active_pricing_policy_id: null,
    tags: [],
    requested_service_kinds: ["manufacturing_quote"],
    primary_service_kind: "manufacturing_quote",
    service_notes: null,
    requested_quote_quantities: [10],
    requested_by_date: "2026-04-15",
    archived_at: null,
    created_at: "2026-03-01T00:00:00Z",
    updated_at: "2026-03-01T00:00:00Z",
    selected_vendor_quote_offer_id: input.selectedVendorQuoteOfferId ?? null,
  };
}

function createProjectMembershipFixture(jobId: string) {
  return { project_id: "project-1", job_id: jobId, created_by: "user-1" };
}

function createSelectedSummaryFixture(input: {
  jobId: string;
  partNumber: string;
  description: string;
  selectedPriceUsd?: number | null;
  selectedLeadTimeBusinessDays?: number | null;
}) {
  return {
    jobId: input.jobId,
    partNumber: input.partNumber,
    revision: "A",
    description: input.description,
    requestedServiceKinds: ["manufacturing_quote"],
    primaryServiceKind: "manufacturing_quote",
    serviceNotes: null,
    quantity: 10,
    requestedQuoteQuantities: [10],
    requestedByDate: "2026-04-15",
    importedBatch: null,
    selectedSupplier: input.selectedPriceUsd === null || input.selectedPriceUsd === undefined ? null : `${input.partNumber} Supplier`,
    selectedPriceUsd: input.selectedPriceUsd ?? null,
    selectedLeadTimeBusinessDays: input.selectedLeadTimeBusinessDays ?? null,
  };
}

function buildWorkspaceItemWithQuoteStatus(status: InspectorQuoteStatus) {
  const latestQuoteRequest = createQuoteRequestFixture({
    status,
    failure_reason:
      status === "failed"
        ? "Quote collection failed before a usable vendor response was received."
        : null,
    received_at: status === "received" ? "2026-03-01T02:00:00Z" : null,
    failed_at: status === "failed" ? "2026-03-01T02:00:00Z" : null,
    canceled_at: status === "canceled" ? "2026-03-01T02:00:00Z" : null,
  });
  const latestQuoteRunStatus =
    status === "received"
      ? "completed"
      : status === "requesting"
        ? "running"
        : status === "canceled"
          ? "failed"
          : status;

  return createWorkspaceItemFixture({
    latestQuoteRequest,
    latestQuoteRun: createQuoteRunFixture({
      quote_request_id: latestQuoteRequest.id,
      status: latestQuoteRunStatus,
    }),
  });
}

describe("ClientProject", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    // The legacy Review order handoff is off by default (OVD-1011); these cases keep covering it.
    vi.stubEnv("VITE_ENABLE_ORDER_REVIEW", "1");
    lastAccountMenuProps = null;
    lastComposerSubmit = null;
    vi.clearAllMocks();
    mockQuoteCollectionMode.mockReturnValue({
      automaticEnabled: true,
      hasAutomaticEntitlement: true,
      isLoading: false,
      plan: "pro",
      setAutomaticEnabled: vi.fn(),
    });
    class ResizeObserverMock {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: false,
        media: "",
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    mockUseAppSession.mockReturnValue({
      user: { id: "user-1", email: "client@example.com" },
      activeMembership: { organizationId: "org-1", role: "client" },
      signOut: vi.fn(),
    });
    mockUseIsMobile.mockReturnValue(false);
    api.isProjectCollaborationSchemaUnavailable.mockReturnValue(false);
    api.fetchClientActivityEventsByJobIds.mockResolvedValue([]);
    api.fetchVendorCapabilityProfiles.mockResolvedValue([
      createVendorCapabilityProfile(),
    ]);
    api.fetchAccessibleProjects.mockResolvedValue([
      {
        project: {
          id: "project-1",
          name: "Bracket Project",
          organization_id: "org-1",
          created_at: "2026-03-01T00:00:00Z",
          updated_at: "2026-03-02T00:00:00Z",
        },
        partCount: 1,
        inviteCount: 0,
        currentUserRole: "owner",
      },
    ]);
    api.fetchAccessibleJobs.mockResolvedValue([
      {
        id: "job-1",
        organization_id: "org-1",
        project_id: "project-1",
        created_by: "user-1",
        title: "Bracket",
        description: null,
        status: "ready_to_quote",
        source: "client_home",
        active_pricing_policy_id: null,
        tags: [],
        requested_service_kinds: ["manufacturing_quote"],
        primary_service_kind: "manufacturing_quote",
        service_notes: null,
        requested_quote_quantities: [10],
        requested_by_date: "2026-04-15",
        archived_at: null,
        created_at: "2026-03-01T00:00:00Z",
        updated_at: "2026-03-01T00:00:00Z",
        selected_vendor_quote_offer_id: null,
      },
    ]);
    api.fetchJobPartSummariesByJobIds.mockResolvedValue([
      {
        jobId: "job-1",
        partNumber: "BRKT-001",
        revision: "A",
        description: "Bracket",
        quantity: 10,
        importedBatch: null,
        requestedQuoteQuantities: [10],
        requestedByDate: "2026-04-15",
        selectedSupplier: null,
        selectedPriceUsd: null,
        selectedLeadTimeBusinessDays: null,
      },
    ]);
    api.fetchProjectJobMembershipsByJobIds.mockResolvedValue([
      { project_id: "project-1", job_id: "job-1", created_by: "user-1" },
    ]);
    api.fetchSidebarPins.mockResolvedValue({ projectIds: [], jobIds: [] });
    api.fetchArchivedProjects.mockResolvedValue([]);
    api.fetchArchivedJobs.mockResolvedValue([]);
    api.fetchProject.mockResolvedValue({ id: "project-1", name: "Bracket Project" });
    api.fetchJobsByProject.mockResolvedValue([
      {
        id: "job-1",
        organization_id: "org-1",
        project_id: "project-1",
        created_by: "user-1",
        title: "Bracket",
        description: null,
        status: "ready_to_quote",
        source: "client_home",
        active_pricing_policy_id: null,
        tags: [],
        requested_service_kinds: ["manufacturing_quote"],
        primary_service_kind: "manufacturing_quote",
        service_notes: null,
        requested_quote_quantities: [10],
        requested_by_date: "2026-04-15",
        archived_at: null,
        created_at: "2026-03-01T00:00:00Z",
        updated_at: "2026-03-01T00:00:00Z",
        selected_vendor_quote_offer_id: null,
      },
    ]);
    api.fetchProjectAssigneeProfiles.mockResolvedValue([
      {
        userId: "user-1",
        email: "client@example.com",
        givenName: "Blaine",
        familyName: "Wilson",
        fullName: "Blaine Wilson",
      },
    ]);
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([createWorkspaceItemFixture()]);
    api.fetchJobVendorPreferenceContext.mockResolvedValue({
      jobId: "job-1",
      projectId: "project-1",
      organizationId: "org-1",
      availableVendors: ["xometry", "fictiv", "protolabs"],
      projectVendorPreferences: {
        includedVendors: [],
        excludedVendors: [],
        updatedAt: null,
      },
      jobVendorPreferences: {
        includedVendors: [],
        excludedVendors: [],
        updatedAt: null,
      },
    });
    api.setProjectVendorPreferences.mockResolvedValue({
      includedVendors: ["xometry"],
      excludedVendors: [],
      updatedAt: "2026-04-08T19:00:00Z",
    });
    api.setJobVendorPreferences.mockResolvedValue({
      includedVendors: ["xometry"],
      excludedVendors: [],
      updatedAt: "2026-04-08T19:00:00Z",
    });
    api.fetchProjectMemberships.mockResolvedValue([]);
    api.fetchProjectInvites.mockResolvedValue([]);
    api.requestQuotes.mockResolvedValue([
      {
        jobId: "job-1",
        accepted: true,
        created: true,
        deduplicated: false,
        quoteRequestId: "request-1",
        quoteRunId: "run-1",
        serviceRequestLineItemId: "line-item-1",
        status: "queued",
        reasonCode: null,
        reason: null,
        requestedVendors: ["xometry", "fictiv", "protolabs"],
      },
    ]);
    api.cancelQuoteRequest.mockResolvedValue({
      jobId: "job-1",
      accepted: true,
      canceled: true,
      quoteRequestId: "request-1",
      quoteRunId: "run-1",
      status: "canceled",
      reasonCode: "canceled",
      reason: "Quote request canceled.",
    });
  });

  function renderQuoteProject() {
    const item = createProjectSummaryWorkspaceItem({
      jobId: "job-1", partId: "part-1", partNumber: "BRKT-001", description: "Bracket",
      totalPriceUsd: 100, leadTimeBusinessDays: 7,
    });
    item.part!.vendorQuotes.push(markQuoteAsTrustedLive(createVendorQuoteFixture({
      resultId: "result-2", offerId: "offer-2", supplier: "Fast supplier",
      totalPriceUsd: 180, leadTimeBusinessDays: 3,
    })));
    api.fetchJobsByProject.mockResolvedValue([item.job]);
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Wrapper({ children }: { children: ReactNode }) {
      return (
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={["/projects/project-1?part=job-1"]}>
            <Routes><Route path="/projects/:projectId" element={children} /></Routes>
          </MemoryRouter>
        </QueryClientProvider>
      );
    }
    return renderHook(() => useClientProjectController(), { wrapper: Wrapper });
  }

  it.each(["missing", "old id", "other package", "other option", "changed publication"])(
    "keeps only confirmed project choices after switching parts during a save (%s)", async (reason) => {
      const [first, second] = [1, 2].map((i) => createProjectSummaryWorkspaceItem({
        jobId: `job-${i}`, partId: `part-${i}`, partNumber: `PART-${i}`, description: "Bracket",
        totalPriceUsd: 100 * i, leadTimeBusinessDays: i === 1 ? 7 : 4,
      }));
      first.publishedQuoteOptions = [{
        ...createPublishedQuoteOptionsFixture()[0],
        source_vendor_quote_id: "job-1-result-1", source_vendor_quote_offer_id: "job-1-offer-1",
      }];
      first.publishedQuotePackageId = "package-1";
      const receipt = {
        id: "new", package_id: "package-1", option_id: "option-A", organization_id: "org-1",
        selected_by: "client", created_at: new Date().toISOString(), note: null,
      };
      first.publishedQuoteSelection = { ...receipt, id: "old" };
      const save = createDeferredPromise<string>();
      api.persistClientQuoteSelection.mockReturnValueOnce(save.promise);
      api.fetchJobsByProject.mockResolvedValue([first.job, second.job]);
      api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([first, second]);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const open = (project: string) => renderHook(() => useClientProjectController(), {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[`/projects/${project}?part=job-1`]}>
              <Routes><Route path="/projects/:projectId" element={children} /></Routes>
            </MemoryRouter>
          </QueryClientProvider>
        ),
      });
      let page = open("project-1");
      let { result } = page;
      await waitFor(() => expect(result.current.focusedSelectedOption?.key).toBe("published:option-A"));
      expect(result.current.focusedQuoteOptions[0].quoteUrl).toBeTruthy();
      act(() => result.current.handleSelectQuoteOption(result.current.focusedSelectedOption!));
      await waitFor(() => expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(1));
      act(() => result.current.handleOpenJobDrawer("job-2"));
      const stale = { ...first };
      if (reason === "missing") stale.publishedQuoteSelection = null;
      if (reason === "other package") stale.publishedQuoteSelection = { ...receipt, package_id: "other" };
      if (reason === "other option") stale.publishedQuoteSelection = { ...receipt, option_id: "other" };
      if (reason === "changed publication") {
        stale.publishedQuoteSelection = receipt;
        stale.publishedQuotePackageId = "package-2";
      }
      api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([stale, second]);
      await act(async () => { save.resolve(receipt.id); });
      await waitFor(() => expect(client.isMutating()).toBe(0));
      await waitFor(() => expect(result.current.isSavingProjectSelection).toBe(false));
      expect(result.current.projectSelectionNeedsRefresh).toBe(true);
      expect(result.current.selectedOptionsByJobId["job-1"]).toBeNull();
      expect(result.current.focusedSelectedOption?.persistedOfferId).toBe("job-2-offer-1");
      expect(result.current.focusedQuoteOptions[0].quoteUrl).toBeTruthy();
      act(() => result.current.handleOpenJobDrawer("job-1"));
      expect(result.current.focusedSelectedOption).toBeNull();
      expect(result.current.focusedQuoteOptions.every((o) => !o.quoteUrl)).toBe(true);
      await act(async () => { await result.current.projectWorkspaceItemsQuery.refetch(); });
      expect(result.current.projectSelectionNeedsRefresh).toBe(true);
      if (reason === "old id") {
        // Another project shares this job but reads a different set of jobs.
        // Its exact receipt cannot validate this project's stale cached copy.
        page.unmount();
        api.fetchJobsByProject.mockResolvedValue([first.job]);
        api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([{ ...first, publishedQuoteSelection: receipt }]);
        page = open("project-2");
        await waitFor(() => expect(page.result.current.focusedSelectedOption?.key).toBe("published:option-A"));
        expect(page.result.current.projectSelectionNeedsRefresh).toBe(false);
        page.unmount();
        api.fetchJobsByProject.mockResolvedValue([first.job, second.job]);
        api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([stale, second]);
        page = open("project-1");
        result = page.result;
        await waitFor(() => expect(result.current.projectWorkspaceItemsQuery.isSuccess).toBe(true));
        expect(result.current.projectSelectionNeedsRefresh).toBe(true);
        expect(result.current.focusedSelectedOption).toBeNull();
        expect(result.current.focusedQuoteOptions[0].quoteUrl).toBeNull();
      }
      api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([{ ...first, publishedQuoteSelection: receipt }, second]);
      await act(async () => { await result.current.projectWorkspaceItemsQuery.refetch(); });
      await waitFor(() => expect(result.current.projectSelectionNeedsRefresh).toBe(false));
      expect(result.current.focusedSelectedOption?.key).toBe("published:option-A");
      expect(result.current.focusedQuoteOptions[0].quoteUrl).toBeTruthy();
      await waitFor(() => expect(client.getQueriesData({
        queryKey: ["unverified-project-receipts"],
      }).map(([, data]) => data)).toEqual([{}]));
      expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(1);
    },
  );

  it("orders project saves by part and restores the saved choice when a later save fails", async () => {
    const first = createDeferredPromise<string>();
    const second = createDeferredPromise<string>();
    api.persistClientQuoteSelection.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result } = renderQuoteProject();
    await waitFor(() => expect(result.current.focusedQuoteOptions).toHaveLength(2));
    const initial = result.current.focusedSelectedOption!;
    const faster = result.current.focusedQuoteOptions.find(o => o.persistedOfferId === "offer-2")!;
    act(() => {
      result.current.handleSelectQuoteOption(initial);
      result.current.handleSelectQuoteOption(faster);
    });
    await waitFor(() => expect(result.current.isSavingProjectSelection).toBe(true));
    expect(result.current.projectSelectionSummary.selectedCount).toBe(0);
    expect(result.current.focusedSelectedOption?.persistedOfferId).toBe("offer-2");
    expect(result.current.focusedSelectedOption?.quoteUrl).toBeNull();
    expect(result.current.focusedQuoteOptions.every((option) => option.quoteUrl === null)).toBe(true);
    expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(1);
    first.resolve("job-1");
    await waitFor(() => expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(2));
    expect(result.current.isSavingProjectSelection).toBe(true);
    second.reject(new Error("Save declined"));
    await waitFor(() => expect(result.current.isSavingProjectSelection).toBe(false));
    expect(result.current.focusedSelectedOption?.persistedOfferId).toBe("job-1-offer-1");
    expect(result.current.projectSelectionSummary.selectedCount).toBe(1);
  });

  it.each(["jobs", "workspace"])("withholds handoff after the %s confirmation fails until a read-only retry", async (failed) => {
    const { result } = renderQuoteProject();
    await waitFor(() => expect(result.current.focusedSelectedOption?.quoteUrl).toBeTruthy());
    const query = failed === "jobs" ? api.fetchJobsByProject : api.fetchClientQuoteWorkspaceByJobIds;
    const saved = query.getMockImplementation()!;
    query.mockRejectedValue(new Error("Read failed"));
    act(() => result.current.handleSelectQuoteOption(result.current.focusedSelectedOption!));
    await waitFor(() => {
      expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(1);
      expect(result.current.isSavingProjectSelection).toBe(false);
      expect(result.current.projectSelectionNeedsRefresh).toBe(true);
    });
    expect(result.current.focusedSelectedOption).toBeNull();
    expect(result.current.projectSelectionSummary.selectedCount).toBe(0);
    expect(result.current.focusedQuoteOptions.every((option) => option.quoteUrl === null)).toBe(true);
    query.mockImplementation(saved);
    await act(async () => {
      await result.current.projectJobsQuery.refetch();
      await result.current.projectWorkspaceItemsQuery.refetch();
    });
    await waitFor(() => expect(result.current.focusedSelectedOption?.quoteUrl).toBeTruthy());
    expect(result.current.projectSelectionSummary.selectedCount).toBe(1);
    expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(1);
  });

  it("does not send or highlight a replacement while a lost response is being checked", async () => {
    const first = createDeferredPromise<string>();
    api.persistClientQuoteSelection.mockReturnValueOnce(first.promise);
    const { result } = renderQuoteProject();
    await waitFor(() => expect(result.current.focusedSelectedOption?.quoteUrl).toBeTruthy());
    const read = createDeferredPromise<never>();
    api.fetchClientQuoteWorkspaceByJobIds.mockReturnValueOnce(read.promise);
    act(() => {
      result.current.handleSelectQuoteOption(result.current.focusedSelectedOption!);
      result.current.handleSelectQuoteOption(result.current.focusedQuoteOptions.find(o => o.persistedOfferId === "offer-2")!);
    });
    await waitFor(() => expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(1));
    first.reject(new UncertainQuoteSave());
    await waitFor(() => expect(result.current.uncertainProjectChoice).toBe(true));
    expect(result.current.isSavingProjectSelection).toBe(true);
    expect(result.current.focusedSelectedOption).toBeNull();
    expect(result.current.focusedQuoteOptions.every((option) => option.quoteUrl === null)).toBe(true);
    read.reject(new Error("Read failed"));
    await waitFor(() => expect(result.current.isSavingProjectSelection).toBe(false));
    expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(1);
    expect(result.current.uncertainProjectChoice).toBe(true);
  });

  it("checks expiry again before writing a queued selection", async () => {
    const first = createDeferredPromise<string>();
    api.persistClientQuoteSelection.mockReturnValueOnce(first.promise);
    const { result } = renderQuoteProject();
    await waitFor(() => expect(result.current.focusedQuoteOptions).toHaveLength(2));
    const initial = result.current.focusedSelectedOption!;
    const faster = result.current.focusedQuoteOptions.find(o => o.persistedOfferId === "offer-2")!;
    const now = Date.now();
    act(() => {
      result.current.handleSelectQuoteOption(initial);
      result.current.handleSelectQuoteOption({ ...faster, validUntil: new Date(now + 60000).toISOString() });
    });
    await waitFor(() => expect(result.current.isSavingProjectSelection).toBe(true));
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 60001);
    try {
      first.resolve("job-1");
      await waitFor(() => expect(result.current.isSavingProjectSelection).toBe(false));
      expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(1);
      expect(result.current.focusedSelectedOption?.persistedOfferId).toBe("job-1-offer-1");
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    ["1,000/2,000", [1000, 2000]],
    ["10/12.5", null],
    ["250,500", null],
    ["1,250 2,500", null],
    ["1,250, 2,500", null],
    ["2,500 7,500", null],
    ["100,250 500", null],
    ["1,500,25/50", null],
    ["1,500, 2,500 / 5,000", null],
    ["10,25,50", [10, 25, 50]],
    ["100, 250, 500", [100, 250, 500]],
  ])("validates project request quantities %j before saving", async (text, expected) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/project-1"]}>
          <Routes><Route path="/projects/:projectId" element={children} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>;
    }
    const { result } = renderHook(() => useClientProjectController(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.requestDraftsByJobId["job-1"]).toBeDefined());
    act(() => result.current.handleQuoteQuantityInputChange("job-1", text as string));
    await act(async () => result.current.handleSaveRequest("job-1"));
    if (expected) {
      await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalled());
      expect(api.updateClientPartRequest.mock.calls[0]?.[0]).toMatchObject({ requestedQuoteQuantities: expected });
    } else {
      expect(toastMock.error).toHaveBeenCalled();
      expect(api.updateClientPartRequest).not.toHaveBeenCalled();
      expect(toastMock.success).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["1", "assembly.zip", "PK\u0003\u0004zip", "packgo_zip"],
    ["1", "assembly.step", "DATA;#1=PRODUCT();#2=PRODUCT();#3=NEXT_ASSEMBLY_USAGE_OCCURRENCE();ENDSEC;", "step_assembly"],
    ["1", "part.step", "DATA;#1=PRODUCT();ENDSEC;", null],
    ["0", "assembly.zip", "PK\u0003\u0004zip", null],
  ] as const)("classifies project composer raw file with flag %s: %s", async (flag, name, content, kind) => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", flag);
    api.createJobsFromUploadFiles.mockResolvedValue({ projectId: "project-1", jobIds: ["job-1"], failed: [] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}><MemoryRouter initialEntries={["/projects/project-1"]}>
        <Routes><Route path="/projects/:projectId" element={children} /></Routes>
      </MemoryRouter></QueryClientProvider>;
    }
    const { result, unmount } = renderHook(() => useClientProjectController(), { wrapper: Wrapper });
    const file = syntheticCadFile(name, content);
    await act(async () => result.current.handleAddPartSubmit({ prompt: "", files: [file], clear: vi.fn() }));
    expect(api.createJobsFromUploadFiles).toHaveBeenCalledWith(expect.objectContaining({
      files: kind ? [] : [file], cadPackages: kind ? [{ file, kind }] : [], projectId: "project-1",
    }));
    unmount();
    vi.unstubAllEnvs();
  });

  // OVD-992: a need-by date typed in the Add part prompt is a display filter only. The draft must not
  // carry it, because the approved requirement copies it and every controlled dispatch denies it.
  const ADD_PART_PROMPTS: Array<[label: string, prompt: string, quantities: number[]]> = [
    ["relative weekday", "Please quote 25 of these, need by next Friday", [25]],
    ["slash date", "Need 50 of these, needed by 11/20", [50]],
    ["month name", "Quote qty 10/50/100, deliver by Dec 5", [10, 50, 100]],
  ];

  it.each(ADD_PART_PROMPTS)("does not save a %s need-by date from the Add part prompt", async (_label, prompt, quantities) => {
    // The parser still reads a date from the prompt, so the call site is what must drop it.
    expect(parseRequestIntake(prompt).requestedByDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    api.createClientDraft.mockResolvedValue("job-9");
    renderWithClient("/projects/project-1");

    fireEvent.click(await screen.findByRole("button", { name: /Add parts/ }));
    await waitFor(() => {
      expect(lastComposerSubmit).not.toBeNull();
    });
    await act(async () => {
      await lastComposerSubmit?.({ prompt, files: [], clear: vi.fn() });
    });

    expect(api.createClientDraft).toHaveBeenCalledTimes(1);
    const draft = api.createClientDraft.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(draft).toEqual({
      title: prompt,
      description: prompt,
      projectId: "project-1",
      requestedServiceKinds: ["manufacturing_quote"],
      primaryServiceKind: "manufacturing_quote",
      serviceNotes: null,
      requestedQuoteQuantities: quantities,
    });
    expect(draft.requestedByDate ?? null).toBeNull();
  });

  it("shows import progress on the project job row", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    fetchCadImports.mockResolvedValue([{ id: "import-1", sourceKind: "packgo_zip", status: "running", partsDone: 1, partsTotal: 3, error: null }]);
    renderWithClient("/projects/project-1");
    expect(await screen.findByText("Checked 1 of 3 entries.")).toBeInTheDocument();
    expect(fetchCadImports).toHaveBeenCalledWith("job-1");
    vi.unstubAllEnvs();
  });

  it("renders the dense project ledger with semantic headers", async () => {
    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Bracket Project" })).toBeInTheDocument();
    });

    expect(screen.getByText("Review every part in this project from a single dense ledger view.")).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Project inspector" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "No part selected" })).toBeInTheDocument();
    expect(screen.queryByText("Provider recommendations available")).not.toBeInTheDocument();
    expect(screen.queryByText("Action needed")).not.toBeInTheDocument();
    expect(screen.queryByText(/Reviewing sourcing options/i)).not.toBeInTheDocument();
    expect(
      screen.getByText("Select a row in the ledger to inspect that part without leaving the project workspace."),
    ).toBeInTheDocument();
    expect(screen.getByText("Properties")).toBeInTheDocument();
    expect(screen.getByText("Project")).toBeInTheDocument();
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Preview" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Part Number" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Description" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "CAD" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "DWG" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Quote" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Sourcing" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Assignee" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Creation Date" })).toBeInTheDocument();
    expect(screen.getByText("BRKT-001")).toBeInTheDocument();
    expect(screen.getByText("Machined mounting bracket")).toBeInTheDocument();
    expect(screen.getByText("1 provider")).toBeInTheDocument();
    expect(screen.getByText("No")).toBeInTheDocument();
    expect(screen.getAllByText("BW").length).toBeGreaterThan(0);
  });

  it.each(["asset", "file", "neither"] as const)("renders the ledger thumbnail for %s", async (kind) => {
    const item = createWorkspaceItemFixture();
    const file = item.part.cadFile;
    item.part.cadPreview = kind === "asset" ? {
      id: "preview-1", part_id: "part-1", organization_id: "org-1", source_cad_file_id: "file-1",
      source_content_sha256: "hash-1", display_style: "sketch", view_orientation: "isometric",
      renderer_version: "cad-svg-sketch-v1", storage_bucket: "quote-artifacts", storage_path: "preview.svg",
      mime_type: "image/svg+xml", width: 256, height: 256, generated_at: "2026-08-05T00:00:00Z",
      created_at: "2026-08-05T00:00:00Z", updated_at: "2026-08-05T00:00:00Z",
    } : null;
    item.part.cadFile = kind === "file" ? file : null;
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
    renderWithClient("/projects/project-1");

    const row = (await screen.findByText("BRKT-001")).closest("tr")!;
    expect(row).toHaveAccessibleName(expect.not.stringContaining("Part preview unavailable"));
    expect(within(row).queryByRole("img", { name: "Isometric CAD sketch preview" })).not.toBeInTheDocument();
    if (kind === "neither") {
      expect(within(row).getByText("Part preview unavailable").closest('[aria-hidden="true"]')).toBeInTheDocument();
    } else {
      const thumbnail = row.querySelector('[role="img"]');
      expect(thumbnail?.closest('[aria-hidden="true"]')).toBeInTheDocument();
      expect(thumbnail).toHaveAttribute(kind === "asset" ? "data-asset" : "data-file", kind === "asset" ? "preview-1" : file!.original_name);
    }
  });

  it("uses the accessible project summary for the project part count when the detailed project query is empty", async () => {
    api.fetchAccessibleProjects.mockResolvedValueOnce([
      {
        project: {
          id: "project-1",
          name: "Bracket Project",
          organization_id: "org-1",
          created_at: "2026-03-01T00:00:00Z",
          updated_at: "2026-03-02T00:00:00Z",
        },
        partCount: 2,
        inviteCount: 0,
        currentUserRole: "owner",
      },
    ]);
    api.fetchJobsByProject.mockResolvedValueOnce([]);

    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Bracket Project" })).toBeInTheDocument();
    });

    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    expect(screen.getByText("Parts: 2")).toBeInTheDocument();
    expect(inspector).toBeInTheDocument();
  });

  it("shows an empty project without quote or selection claims", async () => {
    api.fetchJobsByProject.mockResolvedValueOnce([]);

    renderWithClient("/projects/project-1");

    const emptyTableMessage = "No active parts in this project. Parts moved to Trash do not appear here.";
    expect(await screen.findByText(emptyTableMessage)).toBeInTheDocument();
    const summary = screen.getByRole("region", { name: "Project summary" });
    expect(within(summary).getByText("No active parts in this project. Add parts to start quoting.")).toBeInTheDocument();
    expect(within(summary).getByText("No parts")).toBeInTheDocument();
    expect(within(summary).getByText("No selections")).toBeInTheDocument();
    expect(within(summary).queryByText("Every part in this project has at least one quote.")).not.toBeInTheDocument();
    expect(within(summary).queryByText("A selection has been made for every quoted part.")).not.toBeInTheDocument();
    expect(within(summary).queryByText(/establish the current project critical path/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    fireEvent.click(screen.getByRole("button", { name: "Published" }));
    expect(screen.getByText(emptyTableMessage)).toBeInTheDocument();
    expect(screen.queryByText("No parts match the current search or filter.")).not.toBeInTheDocument();
  });

  it("shows neutral selection coverage when parts have no quotes", async () => {
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValueOnce([]);
    renderWithClient("/projects/project-1");

    const summary = screen.getByRole("region", { name: "Project summary" });
    expect(await within(summary).findByText("No quotes to select")).toBeInTheDocument();
    expect(within(summary).getByText("No parts are quoted yet, so there is nothing to select.")).toBeInTheDocument();
    expect(within(summary).queryByText("All selections made")).not.toBeInTheDocument();
    expect(within(summary).queryByText("A selection has been made for every quoted part.")).not.toBeInTheDocument();
    expect(within(summary).queryByText("All parts quoted")).not.toBeInTheDocument();
    expect(within(summary).queryByText("Every part in this project has at least one quote.")).not.toBeInTheDocument();
  });

  it("renders a project summary with spend, critical path, coverage, and spend distribution", async () => {
    const projectJobs = [
      createProjectJobFixture({
        jobId: "job-1",
        title: "BRKT-001",
        selectedVendorQuoteOfferId: "job-1-offer-1",
      }),
      createProjectJobFixture({
        jobId: "job-2",
        title: "BRKT-002",
        selectedVendorQuoteOfferId: "job-2-offer-1",
      }),
      createProjectJobFixture({
        jobId: "job-3",
        title: "BRKT-003",
      }),
    ];

    api.fetchAccessibleProjects.mockResolvedValueOnce([
      {
        project: {
          id: "project-1",
          name: "Bracket Project",
          organization_id: "org-1",
          created_at: "2026-03-01T00:00:00Z",
          updated_at: "2026-03-02T00:00:00Z",
        },
        partCount: 3,
        inviteCount: 0,
        currentUserRole: "owner",
      },
    ]);
    api.fetchAccessibleJobs.mockResolvedValueOnce(projectJobs);
    api.fetchJobPartSummariesByJobIds.mockResolvedValueOnce([
      createSelectedSummaryFixture({
        jobId: "job-1",
        partNumber: "BRKT-001",
        description: "Primary bracket",
        selectedPriceUsd: 1200,
        selectedLeadTimeBusinessDays: 14,
      }),
      createSelectedSummaryFixture({
        jobId: "job-2",
        partNumber: "BRKT-002",
        description: "Support arm",
        selectedPriceUsd: 800,
        selectedLeadTimeBusinessDays: 22,
      }),
      createSelectedSummaryFixture({
        jobId: "job-3",
        partNumber: "BRKT-003",
        description: "Cover plate",
      }),
    ]);
    api.fetchProjectJobMembershipsByJobIds.mockResolvedValueOnce([
      createProjectMembershipFixture("job-1"),
      createProjectMembershipFixture("job-2"),
      createProjectMembershipFixture("job-3"),
    ]);
    api.fetchJobsByProject.mockResolvedValueOnce(projectJobs);
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValueOnce([
      createProjectSummaryWorkspaceItem({
        jobId: "job-1",
        partId: "part-1",
        partNumber: "BRKT-001",
        description: "Primary bracket",
        totalPriceUsd: 1200,
        leadTimeBusinessDays: 14,
        quoteStatus: "received",
      }),
      createProjectSummaryWorkspaceItem({
        jobId: "job-2",
        partId: "part-2",
        partNumber: "BRKT-002",
        description: "Support arm",
        totalPriceUsd: 800,
        leadTimeBusinessDays: 22,
        quoteStatus: "received",
      }),
      createProjectSummaryWorkspaceItem({
        jobId: "job-3",
        partId: "part-3",
        partNumber: "BRKT-003",
        description: "Cover plate",
        totalPriceUsd: null,
        leadTimeBusinessDays: null,
        quoteStatus: "not_requested",
      }),
    ]);

    renderWithClient("/projects/project-1");

    expect(await screen.findByRole("region", { name: "Project summary" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("Budget, coverage, and schedule at a glance")).toBeInTheDocument();
      expect(screen.getByText("$2,000")).toBeInTheDocument();
      expect(screen.getByText("22 bd")).toBeInTheDocument();
      expect(screen.getAllByText("67%")).toHaveLength(2);
      expect(screen.getByText("1 part unquoted")).toBeInTheDocument();
      expect(screen.getByText("BRKT-001 is 60% of spend")).toBeInTheDocument();
      expect(screen.getByText("BRKT-002 sets the schedule at 22 business days.")).toBeInTheDocument();
      expect(screen.getByText("1 part has not been quoted yet.")).toBeInTheDocument();
    });
  });

  it.each([false, true])("resets to US only on return even when the other project changes scope (%s)", async (switchOther) => {
    vi.stubEnv("VITE_ENABLE_PROJECT_SOURCING_SCOPE", "1");
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/projects/project-1"]}>
          <Link to="/projects/project-1">Return to first project</Link>
          <Link to="/projects/project-2">Next project</Link>
          <Routes><Route path="/projects/:projectId" element={<ClientProject />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "US-only sourcing" }));
    expect(screen.getByRole("button", { name: "All sourcing" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Next project" }));
    expect(await screen.findByRole("button", { name: "US-only sourcing" })).toBeInTheDocument();
    if (switchOther) {
      fireEvent.click(screen.getByRole("button", { name: "US-only sourcing" }));
      expect(screen.getByRole("button", { name: "All sourcing" })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole("link", { name: "Return to first project" }));
    expect(await screen.findByRole("button", { name: "US-only sourcing" })).toBeInTheDocument();
  });

  it("excludes pending and unconfirmed choices from project totals across sourcing changes", async () => {
    vi.stubEnv("VITE_ENABLE_PROJECT_SOURCING_SCOPE", "1");
    const items = ["domestic", "foreign"].map((_, i) => createProjectSummaryWorkspaceItem({
      jobId: `job-${i + 1}`, partId: `part-${i + 1}`, partNumber: `PART-${i + 1}`,
      description: "Bracket", totalPriceUsd: i ? 800 : 1200, leadTimeBusinessDays: i ? 22 : 14, quoteStatus: "received",
    }));
    items[0].part!.vendorQuotes[0].offers[0].geographic_origin = "domestic";
    items[1].part!.vendorQuotes[0].offers[0].geographic_origin = "foreign";
    items[1].part!.vendorQuotes.push(markQuoteAsTrustedLive(createVendorQuoteFixture({
      resultId: "faster", offerId: "replacement", supplier: "Fast supplier", totalPriceUsd: 900, leadTimeBusinessDays: 8,
    })));
    api.fetchJobsByProject.mockResolvedValue(items.map((item) => item.job));
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue(items);
    const save = createDeferredPromise<string>();
    api.persistClientQuoteSelection.mockReturnValueOnce(save.promise);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(buildProjectTree("/projects/project-1?part=job-2", client));
    const summary = within(await screen.findByRole("region", { name: "Project summary" }));
    fireEvent.click(await screen.findByRole("button", { name: "US-only sourcing" }));
    expect(await summary.findByText("$2,000")).toBeInTheDocument();
    expect(summary.getByText("22 bd")).toBeInTheDocument();
    const checkConfirmed = () => {
      expect(summary.getByText("Total spend").nextElementSibling).toHaveTextContent("$1,200");
      expect(summary.getByText("14 bd")).toBeInTheDocument();
      expect(summary.getByText("1 pending selection")).toBeInTheDocument();
      expect(summary.queryByText("All selections made")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Review order" })).toBeDisabled();
    };
    fireEvent.click(await screen.findByRole("button", { name: "Select replacement" }));
    await screen.findByText("Saving quote choice…");
    checkConfirmed();
    save.reject(new UncertainQuoteSave());
    await screen.findByText(/A quote change could not be confirmed/);
    await waitFor(() => expect(client.isMutating()).toBe(0));
    checkConfirmed();
    for (const name of ["All sourcing", "US-only sourcing"]) {
      fireEvent.click(screen.getByRole("button", { name }));
      checkConfirmed();
    }
    expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(1);
  });

  it.each(["foreign", "unknown"] as const)("reveals a saved %s choice only in All sourcing without changing it", async (origin) => {
    vi.stubEnv("VITE_ENABLE_PROJECT_SOURCING_SCOPE", "1");
    const items = ["domestic", origin].map((_, i) => createProjectSummaryWorkspaceItem({
      jobId: `job-${i + 1}`, partId: `part-${i + 1}`, partNumber: `PART-${i + 1}`,
      description: "Bracket", totalPriceUsd: i ? 800 : 1200, leadTimeBusinessDays: i ? 22 : 14, quoteStatus: "received",
    }));
    items[0].part!.vendorQuotes[0].offers[0].geographic_origin = "domestic";
    items[1].part!.vendorQuotes[0].offers[0].geographic_origin = origin;
    api.fetchJobsByProject.mockResolvedValue(items.map((item) => item.job));
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue(items);
    renderWithClient("/projects/project-1");
    const summary = within(await screen.findByRole("region", { name: "Project summary" }));
    const review = screen.getByRole("button", { name: "Review order" });
    const us = await screen.findByRole("button", { name: "US-only sourcing" });
    await waitFor(() => expect(summary.getByText("Visible spend").nextElementSibling).toHaveTextContent("$1,200"));
    expect(summary.getByText("14 bd")).toBeInTheDocument();
    expect(review).toBeDisabled();
    expect(review).toHaveAccessibleDescription(/All sourcing/);
    fireEvent.click(us);
    expect(summary.getByText("$2,000")).toBeInTheDocument();
    expect(summary.getByText("22 bd")).toBeInTheDocument();
    expect(review).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "All sourcing" }));
    expect(summary.getByText("Visible spend").nextElementSibling).toHaveTextContent("$1,200");
    expect(review).toBeDisabled();
    expect(api.persistClientQuoteSelection).not.toHaveBeenCalled();
    expect(api.setJobSelectedVendorQuoteOffer).not.toHaveBeenCalled();
  });

  it.each(["simulated", "stale"] as const)(
    "excludes %s stored prices from project totals and coverage",
    async (untrustedReason) => {
    const projectJob = createProjectJobFixture({
      jobId: "job-1",
      title: "BRKT-001",
      selectedVendorQuoteOfferId: "job-1-offer-1",
    });
    const workspaceItem = createProjectSummaryWorkspaceItem({
      jobId: "job-1",
      partId: "part-1",
      partNumber: "BRKT-001",
      description: "Primary bracket",
      totalPriceUsd: 1200,
      leadTimeBusinessDays: 14,
      quoteStatus: "received",
    });

    api.fetchAccessibleJobs.mockResolvedValueOnce([projectJob]);
    api.fetchJobsByProject.mockResolvedValueOnce([projectJob]);
    api.fetchJobPartSummariesByJobIds.mockResolvedValueOnce([
      createSelectedSummaryFixture({
        jobId: "job-1",
        partNumber: "BRKT-001",
        description: "Primary bracket",
        selectedPriceUsd: 1200,
        selectedLeadTimeBusinessDays: 14,
      }),
    ]);
    const staleTimestamp = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValueOnce([
      {
        ...workspaceItem,
        part: workspaceItem.part
          ? {
              ...workspaceItem.part,
              vendorQuotes: workspaceItem.part.vendorQuotes.map((quote) => {
                if (untrustedReason === "simulated") {
                  return {
                    ...quote,
                    raw_payload: { mode: "simulate" },
                  };
                }

                return {
                  ...quote,
                  raw_payload: {
                    automationVersion: "xometry-worker-v1",
                    detectedFlow: "quote_ready",
                    requirementCapturedAt: staleTimestamp,
                  },
                  created_at: staleTimestamp,
                  updated_at: staleTimestamp,
                  offers: quote.offers.map((offer) => ({
                    ...offer,
                    quote_date: staleTimestamp.slice(0, 10),
                    created_at: staleTimestamp,
                    updated_at: staleTimestamp,
                  })),
                };
              }),
            }
          : null,
      },
    ]);

    renderWithClient("/projects/project-1");

    const summary = await screen.findByRole("region", { name: "Project summary" });
    await waitFor(() => {
      expect(within(summary).getByText("$0")).toBeInTheDocument();
      expect(within(summary).getByText("No selections yet")).toBeInTheDocument();
      expect(within(summary).getByText("1 part unquoted")).toBeInTheDocument();
      expect(within(summary).queryByText("$1,200")).not.toBeInTheDocument();
    });
    expect(await screen.findByText("1 provider")).toBeInTheDocument();

    fireEvent.click(screen.getByText("BRKT-001"));
    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    expect(within(inspector).queryByText("Additional sourcing paths")).not.toBeInTheDocument();
    const sourcingPaths = screen.getByRole("region", { name: "Additional sourcing paths" });
    expect(within(sourcingPaths).getByText(/No live quotes yet/)).toBeInTheDocument();
  });

  it("selects a row and updates the docked inspector without navigating away", async () => {
    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByText("BRKT-001")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("BRKT-001"));

    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    const selectedRow = screen.getAllByText("BRKT-001")[0]?.closest("tr");
    expect(selectedRow).toHaveAttribute("aria-selected", "true");
    expect(within(inspector).getByRole("heading", { name: "BRKT-001" })).toBeInTheDocument();
    expect(within(inspector).getAllByText("Machined mounting bracket").length).toBeGreaterThan(0);
    expect(within(inspector).getByText("Material")).toBeInTheDocument();
    expect(within(inspector).getByText("6061-T6")).toBeInTheDocument();
    expect(within(inspector).getByText("Finish")).toBeInTheDocument();
    expect(within(inspector).getByText("Black anodize")).toBeInTheDocument();
    expect(within(inspector).getByText("Threads")).toBeInTheDocument();
    expect(within(inspector).getByText("2x 1/4-20 UNC")).toBeInTheDocument();
    expect(within(inspector).getByText("Tightest tolerance")).toBeInTheDocument();
    expect(within(inspector).getByText("±0.005 in")).toBeInTheDocument();
    expect(within(inspector).getByRole("button", { name: "Full workspace" })).toBeInTheDocument();
    expect(screen.getByTestId("location-path")).toHaveTextContent("/projects/project-1");
  });

  it("shows reviewed provider guidance for a Free project part", async () => {
    mockQuoteCollectionMode.mockReturnValue({
      automaticEnabled: false,
      hasAutomaticEntitlement: false,
      isLoading: false,
      plan: "free",
      setAutomaticEnabled: vi.fn(),
    });

    renderWithClient("/projects/project-1");

    const partNumber = await screen.findByText("BRKT-001");
    expect(screen.getByText("1 provider")).toBeInTheDocument();
    fireEvent.click(partNumber);

    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    expect(within(inspector).queryByText("Additional sourcing paths")).not.toBeInTheDocument();
    expect(within(inspector).queryByText(/potential providers ranked/i)).not.toBeInTheDocument();
    const sourcingPaths = screen.getByRole("region", { name: "Additional sourcing paths" });
    fireEvent.click(within(sourcingPaths).getByText("Additional sourcing paths"));
    const officialRfqLink = within(sourcingPaths).getByRole("link", { name: /open rfq/i });
    expect(officialRfqLink).toHaveAttribute(
      "href",
      "https://www.xometry.com/quoting/home/",
    );
    expect(officialRfqLink.closest("li")?.parentElement).not.toHaveClass("lg:grid-cols-3");
  });

  it("shows no Review order handoff in the default build (OVD-1011)", async () => {
    vi.stubEnv("VITE_ENABLE_ORDER_REVIEW", "");
    renderWithClient("/projects/project-1");
    await screen.findByRole("region", { name: "Project summary" });
    expect(screen.queryByRole("button", { name: /review order/i })).not.toBeInTheDocument();
    expect(document.getElementById("project-review-order-reason")).toBeNull();
  });

  it.each([false, true])("asks for a quote without a published package (quotes present: %s)", async (hasQuotes) => {
    const item = createProjectSummaryWorkspaceItem({
      jobId: "job-1", partId: "part-1", partNumber: "BRKT-001", description: "Bracket",
      totalPriceUsd: 100, leadTimeBusinessDays: 7,
    });
    item.job.selected_vendor_quote_offer_id = null;
    item.publishedQuoteOptions = [];
    item.publishedQuoteSelection = null;
    if (!hasQuotes && item.part) item.part.vendorQuotes = [];
    api.fetchJobsByProject.mockResolvedValue([item.job]);
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
    renderWithClient("/projects/project-1");
    await screen.findByRole("region", { name: "Project summary" });
    const button = screen.getByRole("button", { name: "Review order" });
    expect(button).toBeDisabled();
    await waitFor(() => expect(button).toHaveAccessibleDescription("Choose a quote to continue"));
    expect(screen.queryByText("Choose a package option to continue")).not.toBeInTheDocument();
  });

  it.each(["jobs", "workspace"])("shows neutral wording until %s load, then the published-package prompt", async (pendingQuery) => {
    const item = createProjectSummaryWorkspaceItem({
      jobId: "job-1", partId: "part-1", partNumber: "BRKT-001", description: "Bracket",
      totalPriceUsd: 100, leadTimeBusinessDays: 7,
    });
    item.publishedQuoteOptions = [{
      id: "option-A", package_id: "package-1", organization_id: "org-1",
      option_kind: "lowest_cost", label: "Lowest cost", requested_quantity: 10,
      published_price_usd: 402.5, lead_time_business_days: 7,
      source_vendor_quote_id: "job-1-result-1", source_vendor_quote_offer_id: "job-1-offer-1",
      comparison_summary: null, markup_policy_version: "v1", created_at: new Date().toISOString(),
    }];
    item.publishedQuoteSelection = null;
    let resolveWorkspace!: (items: ClientQuoteWorkspaceItem[]) => void;
    if (pendingQuery === "jobs") {
      api.fetchJobsByProject.mockReturnValue(new Promise((resolve) => {
        resolveWorkspace = () => resolve([item.job]);
      }));
      api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
    } else {
      api.fetchJobsByProject.mockResolvedValue([item.job]);
      api.fetchClientQuoteWorkspaceByJobIds.mockReturnValue(new Promise<ClientQuoteWorkspaceItem[]>((resolve) => {
        resolveWorkspace = resolve;
      }));
    }
    renderWithClient("/projects/project-1");
    const button = await screen.findByRole("button", { name: "Review order" });
    const summary = screen.getByRole("region", { name: "Project summary" });
    expect(within(summary).getByRole("status")).toHaveTextContent("Loading project parts…");
    expect(within(summary).queryByText(/No active parts|No parts|No selections/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Parts moved to Trash do not appear here/)).not.toBeInTheDocument();
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("Loading quote options…");
    expect(screen.queryByText("Choose a quote to continue")).not.toBeInTheDocument();
    if (pendingQuery === "jobs") expect(api.fetchClientQuoteWorkspaceByJobIds).not.toHaveBeenCalled();
    await act(async () => resolveWorkspace([item]));
    await waitFor(() => expect(button).toHaveAccessibleDescription("Choose a package option to continue"));
  });

  it.each(["jobs", "workspace"])("explains a %s load failure instead of asking for a selection", async (failedQuery) => {
    const query = failedQuery === "jobs" ? api.fetchJobsByProject : api.fetchClientQuoteWorkspaceByJobIds;
    query.mockRejectedValue(new Error("Query unavailable"));
    renderWithClient("/projects/project-1");
    const button = await screen.findByRole("button", { name: "Review order" });
    await waitFor(() => expect(button).toHaveAccessibleDescription("Unable to load quote options. Please try again."));
    expect(screen.getAllByText("Unable to load project parts. Please try again.")).toHaveLength(2);
    expect(screen.getAllByRole("alert").filter((alert) => alert.textContent?.includes("Unable to load project parts."))).toHaveLength(2);
    expect(screen.queryByText(/No active parts in this project/)).not.toBeInTheDocument();
    expect(screen.queryByText("No parts")).not.toBeInTheDocument();
    expect(button).toBeDisabled();
    expect(screen.queryByText("Choose a quote to continue")).not.toBeInTheDocument();
    expect(screen.queryByText("Choose a package option to continue")).not.toBeInTheDocument();
  });

  it.each(["jobs", "workspace"].flatMap((query) => [true, false].map((selected) => [query, selected] as const)))("keeps Review order state after a background %s failure (selected: %s)", async (failedQuery, selected) => {
    const item = createProjectSummaryWorkspaceItem({
      jobId: "job-1", partId: "part-1", partNumber: "BRKT-001", description: "Bracket",
      totalPriceUsd: 100, leadTimeBusinessDays: 7,
    });
    if (!selected) item.job.selected_vendor_quote_offer_id = null;
    api.fetchJobsByProject.mockResolvedValue([item.job]);
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(buildProjectTree("/projects/project-1", client));
    const button = await screen.findByRole("button", { name: "Review order" });
    await waitFor(() => expect(api.fetchClientQuoteWorkspaceByJobIds).toHaveBeenCalled());
    await waitFor(() => selected ? expect(button).toBeEnabled() : expect(button).toHaveAccessibleDescription("Choose a quote to continue"));
    const query = failedQuery === "jobs" ? api.fetchJobsByProject : api.fetchClientQuoteWorkspaceByJobIds;
    query.mockRejectedValue(new Error("Background refetch unavailable"));
    const calls = query.mock.calls.length;
    await act(async () => { await client.refetchQueries(); });
    expect(query.mock.calls.length).toBeGreaterThan(calls);
    expect(client.getQueryCache().getAll().some((entry) => entry.state.status === "error" && entry.state.data !== undefined)).toBe(true);
    if (selected) expect(button).toBeEnabled();
    else expect(button).toHaveAccessibleDescription("Choose a quote to continue");
    expect(screen.queryByText("Unable to load quote options. Please try again.")).not.toBeInTheDocument();
  });

  it.each([false, true])("uses package selection precedence in project review access (published: %s)", async (published) => {
    const item = createProjectSummaryWorkspaceItem({
      jobId: "job-1", partId: "part-1", partNumber: "BRKT-001", description: "Bracket",
      totalPriceUsd: 100, leadTimeBusinessDays: 7,
    });
    if (published) {
      item.publishedQuoteOptions = [{
        id: "option-A", package_id: "package-1", organization_id: "org-1",
        option_kind: "lowest_cost", label: "Lowest cost", requested_quantity: 10,
        published_price_usd: 402.5, lead_time_business_days: 7,
        source_vendor_quote_id: "job-1-result-1", source_vendor_quote_offer_id: "job-1-offer-1",
        comparison_summary: null, markup_policy_version: "v1", created_at: new Date().toISOString(),
      }];
    }
    item.publishedQuoteSelection = null;
    api.fetchJobsByProject.mockResolvedValue([item.job]);
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
    renderWithClient("/projects/project-1");
    const summary = await screen.findByRole("region", { name: "Project summary" });
    if (published) {
      expect(await within(summary).findByText("No selections yet")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Review order" })).toBeDisabled();
      await waitFor(() => expect(screen.getByRole("button", { name: "Review order" })).toHaveAccessibleDescription("Choose a package option to continue"));
    } else {
      await waitFor(() => expect(screen.getByRole("button", { name: "Review order" })).toBeEnabled());
    }
  });

  it("reports an expired saved offer without keeping its spend or review action", async () => {
    const item = createProjectSummaryWorkspaceItem({
      jobId: "job-1", partId: "part-1", partNumber: "BRKT-001", description: "Bracket",
      totalPriceUsd: 100, leadTimeBusinessDays: 7,
    });
    item.part!.vendorQuotes[0].offers[0].valid_until = "2001-01-01T00:00:00Z";
    item.publishedQuoteOptions = [];
    item.publishedQuoteSelection = null;
    api.fetchJobsByProject.mockResolvedValue([item.job]);
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
    renderWithClient("/projects/project-1?part=job-1");
    expect(await screen.findByText("Previous choice unavailable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review order" })).toBeDisabled();
    expect(within(screen.getByRole("region", { name: "Project summary" })).getByText("No selections yet")).toBeInTheDocument();
  });

  it("keeps valid imported quotes available in the project comparison", async () => {
    const workspaceItem = createWorkspaceItemFixture();
    const importedQuote = createVendorQuoteFixture({
      resultId: "result-imported-1",
      offerId: "offer-imported-1",
      vendor: "fastdms",
      supplier: "FastDMS",
      totalPriceUsd: 583.92,
      leadTimeBusinessDays: 12,
    });

    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValueOnce([
      {
        ...workspaceItem,
        publishedQuoteOptions: [
          {
            id: "published-option-imported-1",
            package_id: "published-package-imported-1",
            organization_id: "org-1",
            option_kind: "lowest_cost",
            label: "Lowest Cost",
            requested_quantity: 10,
            published_price_usd: 700.7,
            lead_time_business_days: 12,
            comparison_summary: "Best published price.",
            source_vendor_quote_id: "result-imported-1",
            source_vendor_quote_offer_id: "offer-imported-1",
            markup_policy_version: "v1_markup_20",
            created_at: "2026-03-20T18:20:00Z",
          },
        ] satisfies PublishedQuoteOptionRecord[],
        part: workspaceItem.part
          ? {
              ...workspaceItem.part,
              vendorQuotes: [
                {
                  ...importedQuote,
                  status: "official_quote_received",
                  quote_url: null,
                  raw_payload: {
                    importSource: {
                      batch: "QB00001",
                      workbookName: "Quotes Spreadsheet.xlsx",
                    },
                  },
                },
              ],
            }
          : null,
      },
    ]);

    renderWithClient("/projects/project-1");

    expect(await screen.findByText("All parts quoted")).toHaveClass("font-mono");
    expect(screen.getByText("Every part in this project has at least one quote.")).toBeInTheDocument();
  });

  it("shows an explicit reviewing state while provider capabilities load", async () => {
    const capabilityProfiles = createDeferredPromise<VendorCapabilityProfileRecord[]>();
    api.fetchVendorCapabilityProfiles.mockReturnValueOnce(capabilityProfiles.promise);

    renderWithClient("/projects/project-1");

    expect(await screen.findByText("Reviewing")).toBeInTheDocument();
    fireEvent.click(screen.getByText("BRKT-001"));
    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    expect(within(inspector).queryByText(/Reviewing sourcing options/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Reviewing sourcing options/i)).toBeInTheDocument();

    await act(async () => {
      capabilityProfiles.resolve([createVendorCapabilityProfile()]);
      await capabilityProfiles.promise;
    });

    expect(await screen.findByText("1 provider")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Additional sourcing paths" })).toBeInTheDocument();
  });

  it("shows an explicit action when provider capability data fails", async () => {
    api.fetchVendorCapabilityProfiles.mockRejectedValueOnce(new Error("capability lookup failed"));

    renderWithClient("/projects/project-1");

    expect((await screen.findAllByText("Action needed")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText("BRKT-001"));
    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    expect(
      within(inspector).queryByRole("heading", { name: "Provider guidance is temporarily unavailable" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Provider guidance is temporarily unavailable" }),
    ).toBeInTheDocument();
  });

  it("distinguishes a current trusted Pro offer from provider recommendations", async () => {
    const workspaceItem = createWorkspaceItemFixture();
    const liveTimestamp = new Date().toISOString();
    const liveQuote = createVendorQuoteFixture({
      resultId: "live-result-1",
      offerId: "live-offer-1",
      supplier: "Xometry",
      totalPriceUsd: 100,
      leadTimeBusinessDays: 7,
    });
    liveQuote.raw_payload = {
      automationVersion: "xometry-worker-2026-08",
      requirementCapturedAt: liveTimestamp,
    };
    liveQuote.created_at = liveTimestamp;
    liveQuote.updated_at = liveTimestamp;
    liveQuote.offers = liveQuote.offers.map((offer) => ({
      ...offer,
      quote_date: liveTimestamp.slice(0, 10),
      created_at: liveTimestamp,
      updated_at: liveTimestamp,
    }));
    if (!workspaceItem.part) {
      throw new Error("Expected a part fixture.");
    }
    workspaceItem.part.vendorQuotes = [liveQuote];
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValueOnce([workspaceItem]);

    renderWithClient("/projects/project-1");

    const partNumber = await screen.findByText("BRKT-001");
    expect(await screen.findByText("1 live")).toBeInTheDocument();
    fireEvent.click(partNumber);

    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    expect(within(inspector).queryByText("Additional sourcing paths")).not.toBeInTheDocument();
    const sourcingPaths = screen.getByRole("region", { name: "Additional sourcing paths" });
    expect(within(sourcingPaths).getByText(/1 live offer shown in comparison/i)).toBeInTheDocument();
  });

  it("shows an explicit unsupported-package result in the project ledger and inspector", async () => {
    const baseRequirement = createWorkspaceItemFixture().part?.approvedRequirement;
    if (!baseRequirement) {
      throw new Error("Expected an approved requirement fixture.");
    }
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValueOnce([
      createWorkspaceItemFixture({
        approvedRequirement: {
          ...baseRequirement,
          material: "17-4 PH stainless steel",
          spec_snapshot: {
            ...((baseRequirement.spec_snapshot as Record<string, unknown> | null) ?? {}),
            process: "CNC milling",
          },
        },
      }),
    ]);

    renderWithClient("/projects/project-1");

    const partNumber = await screen.findByText("BRKT-001");
    expect((await screen.findAllByText("Action needed")).length).toBeGreaterThan(0);
    fireEvent.click(partNumber);

    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    expect(
      within(inspector).queryByRole("heading", { name: "This material is outside the launch scope" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "This material is outside the launch scope" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/currently supports machined aluminum parts/i)).toBeInTheDocument();
  });

  it.each(["queued", "failed"] as const)(
    "degrades a Pro %s request to reviewed provider guidance",
    async (status) => {
      api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValueOnce([
        buildWorkspaceItemWithQuoteStatus(status),
      ]);

      renderWithClient("/projects/project-1");

      const partNumber = await screen.findByText("BRKT-001");
      expect(await screen.findByText("1 provider")).toBeInTheDocument();
      fireEvent.click(partNumber);

      const inspector = screen.getByRole("complementary", { name: "Project inspector" });
      expect(within(inspector).queryByText("Additional sourcing paths")).not.toBeInTheDocument();
      const sourcingPaths = screen.getByRole("region", { name: "Additional sourcing paths" });
      expect(within(sourcingPaths).getByText(/No live quotes yet/)).toBeInTheDocument();
      expect(within(inspector).queryByText(/automatic collection has not produced/i)).not.toBeInTheDocument();
    },
  );

  it("lets users pin or exclude vendors at project and part scopes from the inspector", async () => {
    api.fetchJobVendorPreferenceContext.mockResolvedValueOnce({
      jobId: "job-1",
      projectId: "project-1",
      organizationId: "org-1",
      availableVendors: ["xometry", "fictiv"],
      projectVendorPreferences: {
        includedVendors: [],
        excludedVendors: [],
        updatedAt: null,
      },
      jobVendorPreferences: {
        includedVendors: [],
        excludedVendors: [],
        updatedAt: null,
      },
    });

    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByText("BRKT-001")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("BRKT-001"));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Project Xometry pin" })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Project Xometry pin" }));
    fireEvent.click(screen.getByRole("button", { name: "Part Fictiv exclude" }));

    await waitFor(() => {
      expect(api.setProjectVendorPreferences).toHaveBeenCalledWith({
        projectId: "project-1",
        includedVendors: ["xometry"],
        excludedVendors: [],
      });
      expect(api.setJobVendorPreferences).toHaveBeenCalledWith({
        jobId: "job-1",
        includedVendors: [],
        excludedVendors: ["fictiv"],
      });
    });
  });

  it("navigates to the part workspace from the inspector CTA", async () => {
    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByText("BRKT-001")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("BRKT-001"));
    fireEvent.click(screen.getByRole("button", { name: "Full workspace" }));

    await waitFor(() => {
      expect(screen.getByTestId("location-path")).toHaveTextContent("/parts/job-1");
    });
  });

  it("double-clicks a row to navigate directly to the part route", async () => {
    renderWithClient("/projects/project-1");

    const partNumberCell = await screen.findByText("BRKT-001");
    fireEvent.doubleClick(partNumberCell);

    await waitFor(() => {
      expect(screen.getByTestId("location-path")).toHaveTextContent("/parts/job-1");
    });
  });

  it("hydrates the quick preview from the project route query param", async () => {
    renderWithClient("/projects/project-1?part=job-1");

    await waitFor(() => {
      expect(screen.getAllByText("BRKT-001").length).toBeGreaterThan(0);
    });

    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    const selectedRow = screen.getAllByText("BRKT-001")[0]?.closest("tr");
    expect(selectedRow).toHaveAttribute("aria-selected", "true");
    expect(within(inspector).getByRole("heading", { name: "BRKT-001" })).toBeInTheDocument();
    expect(screen.getByTestId("location-path")).toHaveTextContent("/projects/project-1");
    expect(screen.getByTestId("location-search")).toHaveTextContent("?part=job-1");
  });

  it("preserves iOS app mode after account sign-out completes", async () => {
    renderWithClient("/projects/project-1?app=ios");

    await screen.findByText("Account Menu");
    expect(lastAccountMenuProps?.onSignedOut).toEqual(expect.any(Function));

    act(() => {
      (lastAccountMenuProps?.onSignedOut as () => void)();
    });

    expect(screen.getByTestId("location-path")).toHaveTextContent("/");
    expect(screen.getByTestId("location-search")).toHaveTextContent("?app=ios");
  });

  it("falls back to requirement metadata when the summary is missing", async () => {
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValueOnce([
      createWorkspaceItemFixture({
        summary: null,
        clientRequirement: {
          partNumber: "BRKT-001",
          description: "Machined mounting bracket",
          revision: "A",
          material: "6061-T6",
          finish: "Black anodize",
          tightestToleranceInch: 0.005,
          process: null,
          notes: null,
          quantity: 10,
          quoteQuantities: [5, 25],
          requestedByDate: "2026-04-22",
        },
      }),
    ]);
    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByText("BRKT-001")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("BRKT-001"));
    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    expect(within(inspector).getByText("5, 25")).toBeInTheDocument();
    expect(within(inspector).getByText("2026-04-22")).toBeInTheDocument();
  });

  it("hides the inspector without clearing selection and reopens it when a row is selected", async () => {
    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByText("BRKT-001")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("BRKT-001"));

    const selectedRow = screen.getAllByText("BRKT-001")[0]?.closest("tr");
    expect(selectedRow).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByRole("button", { name: "Hide inspector" }));

    expect(screen.queryByRole("complementary", { name: "Project inspector" })).not.toBeInTheDocument();
    expect(selectedRow).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByText("BRKT-001"));

    const inspector = await screen.findByRole("complementary", { name: "Project inspector" });
    expect(screen.getByRole("button", { name: "Hide inspector" })).toBeInTheDocument();
    expect(within(inspector).getByRole("heading", { name: "BRKT-001" })).toBeInTheDocument();
  });

  it("renders numeric spec snapshot tolerances when normalized tolerance is absent", async () => {
    const baselineRequirement = createWorkspaceItemFixture().part.approvedRequirement;
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValueOnce([
      createWorkspaceItemFixture({
        approvedRequirement: {
          ...baselineRequirement,
          tightest_tolerance_inch: null,
          spec_snapshot: {
            threads: "2x 1/4-20 UNC",
            tightest_tolerance: 0.0025,
          },
        },
      }),
    ]);

    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByText("BRKT-001")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("BRKT-001"));

    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    expect(within(inspector).getByText("±0.0025 in")).toBeInTheDocument();
  });

  it("prefers the approved finish over stale spec snapshot finish data", async () => {
    const baselineRequirement = createWorkspaceItemFixture().part?.approvedRequirement;

    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValueOnce([
      createWorkspaceItemFixture({
        approvedRequirement: baselineRequirement
          ? {
              ...baselineRequirement,
              finish: "Black anodize",
              spec_snapshot: {
                quoteFinish: "As machined",
              },
            }
          : null,
      }),
    ]);

    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByText("BRKT-001")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("BRKT-001"));

    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    expect(within(inspector).getByText("Black anodize")).toBeInTheDocument();
    expect(within(inspector).queryByText("As machined")).not.toBeInTheDocument();
  });

  it.each([
    {
      status: "queued" as const,
      label: "Queued",
      classes: ["border-border", "bg-accent", "text-foreground"],
    },
    {
      status: "requesting" as const,
      label: "Requesting",
      classes: ["border-border", "bg-accent", "text-foreground"],
    },
    {
      status: "received" as const,
      label: "Quoted",
      classes: ["border-emerald-700", "bg-emerald-700", "text-white"],
    },
    {
      status: "failed" as const,
      label: "Failed",
      classes: ["border-rose-700", "bg-rose-700", "text-white"],
    },
    {
      status: "canceled" as const,
      label: "Canceled",
      classes: ["border-rose-700", "bg-rose-700", "text-white"],
    },
  ])("renders the inspector quote badge for %s status with the correct color treatment", async ({
    status,
    label,
    classes,
  }) => {
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValueOnce([buildWorkspaceItemWithQuoteStatus(status)]);

    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByText("BRKT-001")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("BRKT-001"));

    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    const quoteBadge = within(inspector).getByText(label);
    expect(quoteBadge).toHaveClass(...classes);
  });

  it.each(["failed", "canceled"] as const)(
    "renders the %s project quote summary with the shared high-contrast treatment",
    async (status) => {
      api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValueOnce([
        buildWorkspaceItemWithQuoteStatus(status),
      ]);

      renderWithClient("/projects/project-1");

      const needsAttentionBadge = await screen.findByText("Needs attention: 1");
      expect(needsAttentionBadge).toHaveClass(
        "border-rose-700",
        "bg-rose-700",
        "text-white",
        "hover:bg-rose-700",
      );
    },
  );

  it("opens the inspector in a sheet on mobile row selection", async () => {
    mockUseIsMobile.mockReturnValue(true);

    renderWithClient("/projects/project-1");

    const partNumberCell = await screen.findByText("BRKT-001");
    fireEvent.click(partNumberCell);

    const inspectorSheet = await screen.findByRole("dialog");
    expect(screen.queryByRole("complementary", { name: "Project inspector" })).not.toBeInTheDocument();
    expect(within(inspectorSheet).getByRole("heading", { name: "BRKT-001" })).toBeInTheDocument();
    expect(within(inspectorSheet).getAllByText("Machined mounting bracket").length).toBeGreaterThan(0);
    expect(within(inspectorSheet).getByText("Material")).toBeInTheDocument();
    expect(within(inspectorSheet).getByText("6061-T6")).toBeInTheDocument();
    expect(within(inspectorSheet).queryByText("Additional sourcing paths")).not.toBeInTheDocument();
    expect(within(inspectorSheet).getByRole("button", { name: "Full workspace" })).toBeInTheDocument();
    fireEvent.click(within(inspectorSheet).getByRole("button", { name: "Close" }));
    const sourcingPaths = screen.getByRole("region", { name: "Additional sourcing paths" });
    fireEvent.click(within(sourcingPaths).getByText("Additional sourcing paths"));
    expect(within(sourcingPaths).getByRole("link", { name: /open rfq/i })).toHaveAttribute(
      "href",
      "https://www.xometry.com/quoting/home/",
    );
    expect(screen.getByTestId("location-path")).toHaveTextContent("/projects/project-1");
  });

  it("clears the selected row on Escape and returns the inspector to the default state", async () => {
    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByText("BRKT-001")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("BRKT-001"));
    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "No part selected" })).toBeInTheDocument();
    });

    const inspector = screen.getByRole("complementary", { name: "Project inspector" });
    const selectedRow = screen.getAllByText("BRKT-001")[0]?.closest("tr");
    expect(selectedRow).toHaveAttribute("aria-selected", "false");
    expect(within(inspector).queryByRole("heading", { name: "BRKT-001" })).not.toBeInTheDocument();
    expect(within(inspector).getByText("Properties details appear here after you select a part.")).toBeInTheDocument();
  });

  it("reveals filter controls from the toolbar affordance and applies the local project filter", async () => {
    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByRole("table")).toBeInTheDocument();
    });

    expect(screen.queryByRole("button", { name: "Published" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Filter" }));

    fireEvent.click(await screen.findByRole("button", { name: "Published" }));

    await waitFor(() => {
      expect(screen.getByText("No parts match the current search or filter.")).toBeInTheDocument();
    });

    expect(screen.getByRole("button", { name: "Filter: Published" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "All parts" }));

    await waitFor(() => {
      expect(screen.getByText("BRKT-001")).toBeInTheDocument();
    });
  });

  it("requests quotes for ready project parts", async () => {
    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /request (manual )?1 quote/i })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole("button", { name: /request (manual )?1 quote/i }));

    await waitFor(() => {
      expect(api.requestQuotes).toHaveBeenCalledWith(["job-1"]);
    });
  });

  it("keeps automatic project quotes unavailable without automatic quote access", async () => {
    mockQuoteCollectionMode.mockReturnValue({
      automaticEnabled: false,
      hasAutomaticEntitlement: false,
      isLoading: false,
      plan: "free",
      setAutomaticEnabled: vi.fn(),
    });

    renderWithClient("/projects/project-1");

    const quoteButton = await screen.findByRole("button", {
      name: "Automatic quote access required",
    });
    expect(quoteButton).toBeDisabled();

    fireEvent.click(quoteButton);
    expect(api.requestQuotes).not.toHaveBeenCalled();
  });

  it("keeps automatic project quotes disabled while entitlement access loads", async () => {
    mockQuoteCollectionMode.mockReturnValue({
      automaticEnabled: false,
      hasAutomaticEntitlement: false,
      isLoading: true,
      plan: null,
      setAutomaticEnabled: vi.fn(),
    });

    renderWithClient("/projects/project-1");

    const quoteButton = await screen.findByRole("button", {
      name: "Loading quote access…",
    });
    expect(quoteButton).toBeDisabled();

    fireEvent.click(quoteButton);
    expect(api.requestQuotes).not.toHaveBeenCalled();
  });

  it("shows a mixed-result success toast when some project quote requests are blocked by the cost ceiling", async () => {
    api.requestQuotes.mockResolvedValue([
      {
        jobId: "job-1",
        accepted: true,
        created: true,
        deduplicated: false,
        quoteRequestId: "request-1",
        quoteRunId: "run-1",
        serviceRequestLineItemId: "line-item-1",
        status: "queued",
        reasonCode: null,
        reason: null,
        requestedVendors: ["xometry", "fictiv", "protolabs"],
      },
      {
        jobId: "job-2",
        accepted: false,
        created: false,
        deduplicated: false,
        quoteRequestId: null,
        quoteRunId: null,
        serviceRequestLineItemId: null,
        status: "not_requested",
        reasonCode: "org_cost_ceiling_reached",
        reason: "Quote requests are temporarily paused for this workspace while current vendor quote requests are still in flight.",
        requestedVendors: ["xometry", "fictiv", "protolabs"],
      },
    ]);

    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /request (manual )?1 quote/i })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole("button", { name: /request (manual )?1 quote/i }));

    await waitFor(() => {
      expect(api.requestQuotes).toHaveBeenCalledWith(["job-1"]);
      expect(toastMock.success).toHaveBeenCalledWith("Queued 1 quote request and skipped 1 part.");
    });
  });

  it("blocks duplicate project row quote requests while the batch request is pending", async () => {
    const deferred = createDeferredPromise<
      Array<{
        jobId: string;
        accepted: boolean;
        created: boolean;
        deduplicated: boolean;
        quoteRequestId: string | null;
        quoteRunId: string | null;
        serviceRequestLineItemId: string | null;
        status: string;
        reasonCode: string | null;
        reason: string | null;
        requestedVendors: string[];
      }>
    >();
    void deferred.promise.catch(() => undefined);
    api.requestQuotes.mockReturnValue(deferred.promise);

    renderWithClient("/projects/project-1");

    const headerButton = await screen.findByRole("button", { name: /request (manual )?1 quote/i });

    expect(headerButton).toBeEnabled();

    fireEvent.click(headerButton);
    fireEvent.click(headerButton);

    await waitFor(() => {
      expect(api.requestQuotes).toHaveBeenCalledTimes(1);
    });

    expect(api.requestQuotes).toHaveBeenCalledWith(["job-1"]);

    await waitFor(() => {
      expect(headerButton).toBeDisabled();
    });

    deferred.reject(new Error("Request failed"));

    await waitFor(() => {
      expect(headerButton).toBeEnabled();
    });
  });

  it("renders an explicit unassigned state when no assignee profile resolves for a row", async () => {
    api.fetchProjectAssigneeProfiles.mockResolvedValue([]);

    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByRole("table")).toBeInTheDocument();
    });

    expect(screen.getByRole("columnheader", { name: "Assignee" })).toBeInTheDocument();
    expect(screen.getByText("Unassigned")).toBeInTheDocument();
  });

  it("renders real assignee initials for project rows", async () => {
    renderWithClient("/projects/project-1");

    expect(await screen.findByLabelText("Blaine Wilson assignee")).toBeInTheDocument();
    expect(screen.getByText("BW")).toBeInTheDocument();
  });

  it("renders empty assignee cells while assignee lookups are pending", async () => {
    const assigneeProfiles = createDeferredPromise<
      Array<{
        userId: string;
        email: string;
        givenName: string;
        familyName: string;
        fullName: string;
      }>
    >();
    api.fetchProjectAssigneeProfiles.mockReturnValue(assigneeProfiles.promise);

    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByRole("table")).toBeInTheDocument();
    });

    expect(screen.queryByText("Loading")).not.toBeInTheDocument();
    expect(screen.queryByText("BW")).not.toBeInTheDocument();

    assigneeProfiles.resolve([
      {
        userId: "user-1",
        email: "client@example.com",
        givenName: "Blaine",
        familyName: "Wilson",
        fullName: "Blaine Wilson",
      },
    ]);

    await waitFor(() => {
      expect(screen.getByLabelText("Blaine Wilson assignee")).toBeInTheDocument();
    });
  });

  it("renders empty assignee cells when assignee lookup fails", async () => {
    api.fetchProjectAssigneeProfiles.mockRejectedValue(new Error("lookup failed"));

    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByRole("table")).toBeInTheDocument();
    });

    expect(screen.queryByText("Unavailable")).not.toBeInTheDocument();
    expect(screen.queryByText("BW")).not.toBeInTheDocument();
  });

  it("puts the project in the shared shell with an Upload action", async () => {
    renderWithClient("/projects/project-1");

    expect(await screen.findByTestId("shell-header")).toHaveTextContent("Bracket Project");
    expect(screen.getByRole("button", { name: "Upload" })).toBeInTheDocument();
    expect(screen.queryByLabelText("/ Search")).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Search project parts" })).toBeInTheDocument();
  });

  it("opens Trash and Dissolve from the project header", async () => {
    renderWithClient("/projects/project-1");

    fireEvent.click(await screen.findByRole("button", { name: "Move to Trash" }));
    expect(await screen.findByRole("heading", { name: /Delete .* project/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(screen.getByRole("button", { name: "Dissolve project" }));
    expect(await screen.findByRole("heading", { name: "Dissolve project" })).toBeInTheDocument();
  });

  it("filters the project ledger from the in-page search box", async () => {
    renderWithClient("/projects/project-1");

    await waitFor(() => {
      expect(screen.getByText("BRKT-001")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByRole("searchbox", { name: "Search project parts" }), {
      target: { value: "no-such-part" },
    });
    expect(screen.getByText("No parts match the current search or filter.")).toBeInTheDocument();
    expect(screen.queryByText("BRKT-001")).not.toBeInTheDocument();
  });

  it("logs structured archived delete failures through the account menu callback", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    api.deleteArchivedJobs.mockRejectedValueOnce({
      message:
        "Permanent deletion is temporarily unavailable because the cleanup service could not be reached. Please try again.",
      reporting: {
        operation: "archived_delete",
        fallbackPath: "job-archive-fallback",
        failureCategory: "edge_unreachable",
        failureSummary:
          "Permanent deletion is temporarily unavailable because the cleanup service could not be reached. Please try again.",
        likelyCause: "The app could not reach the job-archive-fallback Edge Function endpoint.",
        recommendedChecks: [
          "Verify Edge Function deployment status for job-archive-fallback.",
          "Verify the Supabase function endpoint is reachable from the current environment.",
        ],
        functionName: "job-archive-fallback",
        httpStatus: null,
        hasResponseBody: false,
      },
    });

    try {
      renderWithClient("/projects/project-1");

      await waitFor(() => {
        expect(lastAccountMenuProps).not.toBeNull();
      });

      await expect(
        (lastAccountMenuProps!.onDeleteArchivedParts as (jobIds: string[]) => Promise<void>)(["job-1"]),
      ).rejects.toThrow(
        "Permanent deletion is temporarily unavailable because the cleanup service could not be reached. Please try again.",
      );

      expect(toastMock.error).toHaveBeenCalledWith(
        "Permanent deletion is temporarily unavailable because the cleanup service could not be reached. Please try again.",
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        "Archived part delete failed",
        expect.objectContaining({
          jobIds: ["job-1"],
          organizationId: "org-1",
          userId: "user-1",
          message:
            "Permanent deletion is temporarily unavailable because the cleanup service could not be reached. Please try again.",
          error: expect.objectContaining({
            message:
              "Permanent deletion is temporarily unavailable because the cleanup service could not be reached. Please try again.",
          }),
          reporting: expect.objectContaining({
            operation: "archived_delete",
            failureCategory: "edge_unreachable",
            fallbackPath: "job-archive-fallback",
            partIds: ["job-1"],
            organizationId: "org-1",
            userId: "user-1",
          }),
        }),
      );
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });


describe("native part descriptions", () => {
  it("shows the job title instead of the server's Untitled part placeholder", async () => {
    const title = "Dolly Enclosure SM One-Piece Tray r6g";
    const base = createWorkspaceItemFixture({ approvedRequirement: null, clientRequirement: null });
    // A part number makes presentation.title "BRKT-001 rev A"; the description must still be the job title.
    const summary = { ...base.summary!, partNumber: "BRKT-001", revision: "A", description: "Untitled part" };
    api.fetchJobsByProject.mockResolvedValue([createProjectJobFixture({ jobId: "job-1", title })]);
    api.fetchJobPartSummariesByJobIds.mockResolvedValue([summary]);
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([
      { ...base, job: { ...base.job, title }, summary, part: base.part ? { ...base.part, name: title } : null },
    ]);

    renderWithClient("/projects/project-1");

    const row = (await screen.findByText(title)).closest("tr");
    expect(row).not.toBeNull();
    expect(within(row!).getByText("BRKT-001")).toBeInTheDocument();
    expect(screen.queryByText(/untitled part/i)).not.toBeInTheDocument();
  });
});

describe("project rename", () => {
  function setRole(currentUserRole: "owner" | "editor" | "viewer") {
    api.fetchAccessibleProjects.mockResolvedValue([
      {
        project: { id: "project-1", name: "Bracket Project", description: "Rev C build", organization_id: "org-1" },
        partCount: 3,
        inviteCount: 0,
        currentUserRole,
      },
    ]);
  }

  beforeEach(() => {
    api.fetchProject.mockResolvedValue({ id: "project-1", name: "Bracket Project", description: "Rev C build" });
    api.updateProject.mockResolvedValue("project-1");
  });

  it.each(["owner", "editor"] as const)("offers a rename button to an %s", async (role) => {
    setRole(role);
    renderWithClient("/projects/project-1");

    expect(await screen.findByRole("button", { name: "Rename project" })).toBeInTheDocument();
  });

  it("hides the rename button from a viewer", async () => {
    setRole("viewer");
    renderWithClient("/projects/project-1");

    await screen.findByRole("heading", { name: "Bracket Project" });
    // The part count comes from the same summary as the role, so the role has loaded.
    await screen.findByText("Parts: 3");
    expect(screen.queryByRole("button", { name: "Rename project" })).not.toBeInTheDocument();
    fireEvent.doubleClick(screen.getByRole("heading", { name: "Bracket Project" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("hides the rename button while the role is still loading", async () => {
    api.fetchAccessibleProjects.mockReturnValue(new Promise(() => {}));
    renderWithClient("/projects/project-1");

    const heading = await screen.findByRole("heading", { name: "Bracket Project" });
    expect(screen.queryByRole("button", { name: "Rename project" })).not.toBeInTheDocument();
    fireEvent.doubleClick(heading);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the dialog seeded with the name and saves the trimmed name with the existing description", async () => {
    setRole("owner");
    renderWithClient("/projects/project-1");

    fireEvent.click(await screen.findByRole("button", { name: "Rename project" }));
    const dialog = await screen.findByRole("dialog");
    const input = within(dialog).getByPlaceholderText("Project name");
    expect(input).toHaveValue("Bracket Project");

    fireEvent.change(input, { target: { value: "  Dolly frame  " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith({
        projectId: "project-1",
        name: "Dolly frame",
        description: "Rev C build",
      }),
    );
  });

  it("opens on a title double-click and drops a half-typed name on cancel", async () => {
    setRole("editor");
    renderWithClient("/projects/project-1");

    fireEvent.doubleClick(await screen.findByRole("heading", { name: "Bracket Project" }));
    let dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByPlaceholderText("Project name"), { target: { value: "Half typ" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Rename project" }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByPlaceholderText("Project name")).toHaveValue("Bracket Project");
    expect(api.updateProject).not.toHaveBeenCalled();
  });
});

describe("offline quote options", () => {
  it.each(["cold open", "workspace retry"])("shows loading during %s and recovers online", async (scenario) => {
    const item = createProjectSummaryWorkspaceItem({
      jobId: "job-1", partId: "part-1", partNumber: "BRKT-001", description: "Bracket",
      totalPriceUsd: 100, leadTimeBusinessDays: 7,
    });
    item.publishedQuoteOptions = createPublishedQuoteOptionsFixture();
    item.publishedQuoteSelection = null;
    api.fetchJobsByProject.mockResolvedValue([item.job]);
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
    const client = createOfflineQuoteOptionsClient(scenario, api);
    render(buildProjectTree("/projects/project-1", client));
    const queryKey = scenario === "cold open" ? "project-jobs" : "client-quote-workspace";
    await waitFor(() => expect(client.getQueryCache().getAll().some(
      (query) => query.queryKey[0] === queryKey && query.state.status === "pending" && query.state.fetchStatus === "paused",
    )).toBe(true));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await waitFor(() => {
      expect(within(screen.getByRole("region", { name: "Project summary" })).getByRole("status"))
        .toHaveTextContent("Loading project parts…");
      expect(screen.queryByText(/No active parts in this project/)).not.toBeInTheDocument();
    });
    await expectOfflineQuoteOptionsRecovery(client, scenario, api);
  });

  it("keeps the normal prompt when there are no jobs", async () => {
    api.fetchJobsByProject.mockResolvedValue([]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(buildProjectTree("/projects/project-1", client));
    expect(await screen.findByText(/Choose a quote to continue/)).toBeInTheDocument();
    expect(screen.queryByText("Loading quote options…")).not.toBeInTheDocument();
    expect(api.fetchClientQuoteWorkspaceByJobIds).not.toHaveBeenCalled();
  });

  it("does not show loading when collaboration is unavailable and the jobs query never runs", async () => {
    api.isProjectCollaborationSchemaUnavailable.mockReturnValue(true);
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(buildProjectTree("/projects/project-1", client));
      expect(await screen.findByText(/Choose a quote to continue/)).toBeInTheDocument();
      expect(screen.queryByText("Loading quote options…")).not.toBeInTheDocument();
      expect(api.fetchJobsByProject).not.toHaveBeenCalled();
    } finally {
      api.isProjectCollaborationSchemaUnavailable.mockReturnValue(false);
    }
  });
});

});

afterEach(() => { cleanup(); onlineManager.setOnline(true); });
