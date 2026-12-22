const fileLookup = vi.hoisted(() => vi.fn(async (): Promise<import("@/features/quotes/types").JobFileRecord | null> => null));
vi.mock("@/features/quotes/api/imported-job-file-api", () => ({ fetchImportedJobFile: fileLookup }));
import type { ClientPartRequestUpdateInput } from "@/features/quotes/types";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceAccessScope } from "@/features/quotes/workspace-navigation";
import { useClientPartController } from "@/features/quotes/use-client-part-controller";
import { supabase } from "@/integrations/supabase/client";
import { deriveFanoutApprovalReference } from "@/features/quotes/provider-fanout-dispatch";
import ClientPart from "./ClientPart";
import { createQuoteDisplayCode } from "@/features/quotes/quote-intelligence-view-model";

const importedPreview = vi.hoisted(() => ({ realViewer: false, fetchAssembly: vi.fn(), fetchParts: vi.fn(), conversion: vi.fn() }));
vi.mock("@/features/quotes/api/imported-part-collection-api", () => ({ fetchImportedPartCollection: importedPreview.fetchParts }));
vi.mock("@/features/quotes/api/cad-import-assembly-api", () => ({ fetchImportedAssembly: importedPreview.fetchAssembly }));
vi.mock("@/features/native-conversion/use-native-conversion", () => ({
  useNativeConversion: (...args: unknown[]) => importedPreview.conversion(...args) ?? { data: null, isLoading: false },
}));
vi.mock("@/components/CadModelThumbnail", () => ({
  CadModelThumbnail: ({ source }: { source: { fileName: string } }) => <div data-testid="cad-model">{source.fileName}</div>,
}));

const {
  api,
  mockQuoteCollectionMode,
  mockQuantityScope,
  mockUseAppSession,
  mockUsePartDeadline,
  prefetchProjectPage,
  prefetchPartPage,
  toastMock,
  storedFile,
} = vi.hoisted(() => ({
  api: {
    archiveJob: vi.fn(),
    archiveProject: vi.fn(),
    assignJobToProject: vi.fn(),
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
    fetchVendorCapabilityProfiles: vi.fn(),
    getFoundingBetaAccess: vi.fn(),
    acceptFoundingBetaNotice: vi.fn(),
    fetchPartDetailByJobId: vi.fn(),
    fetchJobPartSummariesByJobIds: vi.fn(),
    fetchProjectJobMembershipsByJobIds: vi.fn(),
    resolveClientPartDetailRoute: vi.fn(),
    fetchSidebarPins: vi.fn(),
    isArchivedDeleteCapabilityError: vi.fn(() => false),
    isProjectCollaborationSchemaUnavailable: vi.fn(),
    pinJob: vi.fn(),
    pinProject: vi.fn(),
    reconcileJobParts: vi.fn(),
    removeJobFromProject: vi.fn(),
    cancelQuoteRequest: vi.fn(),
    getQuoteLaneEligibility: vi.fn(),
    getXometryBetaDispatchScope: vi.fn(),
    getProviderDispatchScope: vi.fn(),
    getProviderFanoutGuards: vi.fn(),
    fetchJobVendorPreferenceContext: vi.fn(),
    requestQuote: vi.fn(),
    requestXometryBetaDispatch: vi.fn(),
    requestProviderDispatch: vi.fn(),
    requestExtraction: vi.fn(),
    resetClientPartPropertyOverrides: vi.fn(),
    persistClientQuoteSelection: vi.fn(),
    setJobSelectedVendorQuoteOffer: vi.fn(),
    unarchiveJob: vi.fn(),
    unarchiveProject: vi.fn(),
    unpinJob: vi.fn(),
    unpinProject: vi.fn(),
    updateClientPartRequest: vi.fn(),
    setClientPartQuoteAsMachined: vi.fn(),
    clearClientPartRequestedByDate: vi.fn().mockResolvedValue("job-1"),
    updateProject: vi.fn(),
    uploadFilesToJob: vi.fn(),
  },
  mockQuoteCollectionMode: {
    automaticEnabled: true,
    // Mirrors useQuoteAccess: "unknown" while loading, refetching or errored.
    state: "eligible" as "eligible" | "blocked" | "unknown",
    reasonCode: null as "eligible" | "automatic_quote_disabled" | "beta_access_required" | "free_policy_unavailable" | null,
    hasAutomaticEntitlement: true,
    isLoading: false,
    plan: "pro",
    setAutomaticEnabled: vi.fn(),
    refresh: vi.fn(),
  },
  mockQuantityScope: {
    status: "single_only" as "loading" | "single_only" | "multiple_allowed" | "unavailable",
  },
  mockUseAppSession: vi.fn(),
  mockUsePartDeadline: vi.fn(),
  prefetchProjectPage: vi.fn(),
  prefetchPartPage: vi.fn(),
  toastMock: {
    error: vi.fn(),
    success: vi.fn(),
  },
  storedFile: {
    downloadStoredFileBlob: vi.fn(),
    loadStoredDrawingPreviewPages: vi.fn(),
    loadStoredPdfObjectUrl: vi.fn(),
  },
}));

let lastAccountMenuProps: Record<string, unknown> | null = null;
let lastDrawingPreviewDialogProps: Record<string, unknown> | null = null;
let lastQuoteDecisionPanelProps: Record<string, unknown> | null = null;
let lastShellProps: Record<string, unknown> | null = null;

vi.mock("@/features/quotes/api", () => api);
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
  resetClientPartPropertyOverrides: api.resetClientPartPropertyOverrides,
  updateClientPartRequest: api.updateClientPartRequest,
  setClientPartQuoteAsMachined: api.setClientPartQuoteAsMachined,
  clearClientPartRequestedByDate: api.clearClientPartRequestedByDate,
}));
vi.mock("@/features/quotes/api/projects-api", () => ({
  archiveProject: api.archiveProject,
  assignJobToProject: api.assignJobToProject,
  createProject: api.createProject,
  dissolveProject: api.dissolveProject,
  pinJob: api.pinJob,
  pinProject: api.pinProject,
  removeJobFromProject: api.removeJobFromProject,
  unarchiveProject: api.unarchiveProject,
  unpinJob: api.unpinJob,
  unpinProject: api.unpinProject,
  updateProject: api.updateProject,
}));
vi.mock("@/features/quotes/api/quote-requests-api", () => ({
  cancelQuoteRequest: api.cancelQuoteRequest,
  getQuoteLaneEligibility: api.getQuoteLaneEligibility,
  getXometryBetaDispatchScope: api.getXometryBetaDispatchScope,
  getProviderDispatchScope: api.getProviderDispatchScope,
  getProviderFanoutGuards: api.getProviderFanoutGuards,
  requestManualQuote: api.requestQuote,
  requestQuote: api.requestQuote,
  requestXometryBetaDispatch: api.requestXometryBetaDispatch,
  requestProviderDispatch: api.requestProviderDispatch,
  persistClientQuoteSelection: api.persistClientQuoteSelection,
  setJobSelectedVendorQuoteOffer: api.setJobSelectedVendorQuoteOffer,
}));
vi.mock("@/features/quotes/api/vendor-preferences-api", async () => {
  const actual = await vi.importActual<
    typeof import("@/features/quotes/api/vendor-preferences-api")
  >("@/features/quotes/api/vendor-preferences-api");
  return {
    ...actual,
    fetchJobVendorPreferenceContext: api.fetchJobVendorPreferenceContext,
  };
});
vi.mock("@/features/quotes/quote-access", () => ({
  useQuoteAccess: () => mockQuoteCollectionMode,
}));
// The server read behind the single Quantity field (OVD-997) is controlled per test.
vi.mock("@/features/quotes/quantity-scope", () => ({
  useQuantityScope: () => mockQuantityScope,
}));
// Enrollment is explicit fixture data; it must never make a real RPC from this
// page suite. Success, non-enrollment, and unavailable cases are covered below.
vi.mock("@/features/quotes/api/founding-beta-api", () => ({
  getFoundingBetaAccess: api.getFoundingBetaAccess,
  acceptFoundingBetaNotice: api.acceptFoundingBetaNotice,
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
  fetchVendorCapabilityProfiles: api.fetchVendorCapabilityProfiles,
  fetchJobPartSummariesByJobIds: api.fetchJobPartSummariesByJobIds,
  fetchPartDetailByJobId: api.fetchPartDetailByJobId,
  fetchProjectJobMembershipsByJobIds: api.fetchProjectJobMembershipsByJobIds,
  fetchSidebarPins: api.fetchSidebarPins,
  resolveClientPartDetailRoute: api.resolveClientPartDetailRoute,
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

vi.mock("@/features/quotes/use-part-deadline", () => ({
  usePartDeadline: (...args: unknown[]) => mockUsePartDeadline(...args),
}));

vi.mock("@/hooks/use-app-session", () => ({
  useAppSession: () => mockUseAppSession(),
}));

vi.mock("@/lib/stored-file", () => ({
  downloadStoredFileBlob: storedFile.downloadStoredFileBlob,
  loadStoredDrawingPreviewPages: storedFile.loadStoredDrawingPreviewPages,
  loadStoredPdfObjectUrl: storedFile.loadStoredPdfObjectUrl,
}));

vi.mock("sonner", () => ({
  toast: toastMock,
}));

vi.mock("@/components/quote-intelligence/QuoteIntelligenceShell", () => ({
  QuoteIntelligenceShell: ({
    children,
    accountSlot,
    title,
    uploadSlot,
    headerContent,
  }: {
    children?: ReactNode;
    accountSlot?: ReactNode;
    title?: string;
    uploadSlot?: ReactNode;
    headerContent?: ReactNode;
  }) => {
    lastShellProps = { title };
    return <div data-testid="client-shell">
      <p data-testid="shell-title">{title}</p>
      <div>{headerContent}</div>
      <div>{uploadSlot}</div>
      <div>{accountSlot}</div>
      <div>{children}</div>
    </div>;
  },
}));

vi.mock("@/components/chat/WorkspaceAccountMenu", () => ({
  WorkspaceAccountMenu: (props: Record<string, unknown>) => {
    lastAccountMenuProps = props;
    return <div>Account Menu</div>;
  },
}));


vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children?: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled,
  }: {
    children?: ReactNode;
    onSelect?: (event: { preventDefault: () => void }) => void;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={() => onSelect?.({ preventDefault: () => undefined })}
    >
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <div />,
  DropdownMenuShortcut: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));

vi.mock("@/components/chat/PartActionsMenu", () => ({
  PartDropdownMenuActions: () => null,
}));

vi.mock("@/components/quotes/ClientQuoteAssetPanels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/quotes/ClientQuoteAssetPanels")>()),
  ClientDrawingPreviewPanel: (props: { drawingFile?: { original_name?: string | null } | null; pdfUrl?: string | null }) =>
    props.pdfUrl ? (
      <iframe
        title={`${props.drawingFile?.original_name ?? "Drawing"} PDF preview`}
        src={props.pdfUrl}
      />
    ) : (
      <div>Drawing</div>
    ),
}));

const fixtureMode = vi.hoisted(() => ({ enabled: false }));

vi.mock("@/features/quotes/client-workspace-fixtures", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/quotes/client-workspace-fixtures")>()),
  isFixtureModeEnabled: () => fixtureMode.enabled,
}));

vi.mock("@/features/pdm-history/VersionHistoryPanel", () => ({
  VersionHistoryPanel: (props: { jobFileId: string | null }) => (
    <section data-testid="version-history" data-job-file-id={props.jobFileId ?? ""}>Version history</section>
  ),
}));

// OVD-1227: the page reads these to hide empty sections; each test sets what they return.
const secondaryReads = vi.hoisted(() => ({
  usedIn: [] as Array<{ jobId: string; configuration: string | null; instances: number | null; dropped: boolean }>,
  history: null as unknown,
}));

vi.mock("@/features/native-conversion/use-used-in", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/native-conversion/use-used-in")>()),
  useUsedIn: (jobId: string | null, enabled: boolean) => ({
    data: jobId && enabled ? secondaryReads.usedIn : undefined,
    isError: false,
  }),
}));

vi.mock("@/features/pdm-history/use-item-history", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/pdm-history/use-item-history")>()),
  useItemHistory: (jobFileId: string | null) => ({ data: jobFileId ? secondaryReads.history : undefined }),
}));

vi.mock("@/features/native-conversion/UsedInPanel", () => ({
  UsedInPanel: (props: { jobId: string; namesByJobId: ReadonlyMap<string, string> }) => (
    <section data-testid="used-in" data-job-id={props.jobId}>{[...props.namesByJobId.values()].join("|")}</section>
  ),
}));

vi.mock("@/components/quotes/DrawingPreviewDialog", () => ({
  DrawingPreviewDialog: (props: Record<string, unknown>) => {
    lastDrawingPreviewDialogProps = props;
    return null;
  },
}));

vi.mock("@/components/quotes/ClientPartRequestEditor", () => ({
  ClientPartRequestEditor: ({ onSave }: { onSave: () => void }) => (
    <button type="button" onClick={onSave}>
      Save Request
    </button>
  ),
}));

vi.mock("@/components/quotes/ClientExtractionStatusNotice", () => ({
  ClientExtractionStatusNotice: ({
    diagnostics,
  }: {
    diagnostics?: {
      lifecycle?: string;
      missingFields?: string[];
      reviewFields?: string[];
      lastFailureMessage?: string | null;
    } | null;
  }) => {
    if (!diagnostics || diagnostics.lifecycle === "succeeded") {
      return null;
    }

    if (diagnostics.lifecycle === "queued" || diagnostics.lifecycle === "extracting") {
      return <div>Drawing extraction in progress</div>;
    }

    if (diagnostics?.lifecycle === "partial") {
      return (
        <div>
          <div>Partial drawing metadata found</div>
          <div>Missing: {(diagnostics.missingFields ?? []).join(", ")}</div>
          <div>Verify: {(diagnostics.reviewFields ?? []).join(", ")}</div>
        </div>
      );
    }

    if (diagnostics?.lifecycle === "failed") {
      return (
        <div>
          <div>Drawing extraction failed</div>
          <div>{diagnostics.lastFailureMessage}</div>
        </div>
      );
    }

    return <div>Waiting for drawing metadata</div>;
  },
}));

vi.mock("@/components/quotes/ClientWorkspacePanelContent", () => ({
  ClientQuoteRequestStatusCard: ({
    actionLabel,
    actionDisabled,
    detail,
    heading,
    isBusy,
    onAction,
  }: {
    actionLabel?: string;
    actionDisabled?: boolean;
    detail?: string;
    heading?: string;
    isBusy?: boolean;
    onAction?: (() => void) | null;
  }) => (
    <div>
      {heading ? <div>{heading}</div> : null}
      {detail ? <div>{detail}</div> : null}
      {onAction ? (
        <button type="button" aria-label={(actionLabel ?? "Quote") === "Quote" ? "Quote this part" : undefined} disabled={Boolean(actionDisabled || isBusy)} onClick={() => onAction()}>
          {actionLabel ?? "Quote"}
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock("@/components/quotes/ClientQuoteDecisionPanel", () => ({
  ClientQuoteDecisionPanel: ({
    options,
    selectedOption,
    activePreset,
    deadline,
    requestedByDate,
    controls,
    headerActions,
    onSelect,
    onScopeChange,
  }: {
    requestedByDate?: string | null;
    options?: Array<{
      key?: string;
      vendorLabel?: string;
      tier?: string | null;
      totalPriceUsd?: number;
      selectionTarget?: unknown;
    }>;
    selectedOption?: {
      key?: string;
      selectionTarget?: unknown;
    } | null;
    activePreset?: string | null;
    deadline?: { date: string | null; state: string } | null;
    controls?: ReactNode | ((counts: { on_time: number; unconfirmed: number; late: number }, deadline: string | null) => ReactNode);
    headerActions?: ReactNode;
    onScopeChange?: (scope: "domestic" | "global") => void;
    onSelect?: (option: unknown) => void;
  }) => {
    lastQuoteDecisionPanelProps = {
      optionCount: options?.length ?? 0,
      totalPrices: options?.map((option) => option.totalPriceUsd) ?? [],
      firstOption: options?.[0] ?? null,
      lastOption: options?.at(-1) ?? null,
      selectedOption,
      activePreset,
      deadline,
      requestedByDate,
      onSelect,
    onScopeChange,
    };

    return (
      <div data-testid="quote-decision-panel">
        Quote decision panel
        {headerActions}
        <button onClick={() => onScopeChange?.("global")}>Show all sourcing</button>
        {/* Mirrors the real panel: the view deadline prefers the part deadline over the Need by filter. */}
        {typeof controls === "function"
          ? controls({ on_time: 1, unconfirmed: 2, late: 3 }, deadline?.date ?? requestedByDate ?? null)
          : controls}
        <button type="button" onClick={() => onSelect?.(null)}>
          Clear quote selection
        </button>
        {options?.map((quote) => (
          <div key={quote.key ?? `${quote.vendorLabel}-${quote.tier}`}>{[quote.vendorLabel, quote.tier].filter(Boolean).join(" · ")}</div>
        ))}
      </div>
    );
  },
}));

vi.mock("@/components/quotes/QuoteSelectionFunctionBar", () => ({
  QuoteSelectionFunctionBar: ({
    scope,
    requestedByDate,
    disabled,
    dueDateHelpText,
    deadlineCounts,
    viewDeadline,
    onScopeChange,
    onModeChange,
    onRequestedByDateChange,
  }: {
    scope?: "domestic" | "global";
    requestedByDate?: string | null;
    disabled?: boolean;
    dueDateHelpText?: string;
    deadlineCounts?: { on_time: number; unconfirmed: number; late: number } | null;
    viewDeadline?: string | null;
    onScopeChange?: (next: "domestic" | "global") => void;
    onModeChange?: (next: "balanced" | "cheapest" | "fastest") => void;
    onRequestedByDateChange?: (next: string | null) => void;
  }) => (
    <div data-testid="quote-selection-function-bar">
      <output data-testid="deadline-counts">{JSON.stringify({ deadlineCounts, viewDeadline })}</output>
      <label htmlFor="quote-selection-due-by">Need by date</label>
      <input
        id="quote-selection-due-by"
        aria-label="Need by date"
        value={requestedByDate ?? ""}
        disabled={disabled}
        onChange={(event) => onRequestedByDateChange?.(event.target.value || null)}
      />
      <span data-testid="need-by-help-text">{dueDateHelpText}</span>
      <button type="button" disabled={disabled} onClick={() => onRequestedByDateChange?.(null)}>
        Clear
      </button>
      <button
        type="button"
        onClick={() => onScopeChange?.(scope === "domestic" ? "global" : "domestic")}
      >
        {scope === "domestic" ? "US-only sourcing" : "All sourcing"}
      </button>
      {onModeChange ? (
        <>
          <button type="button" onClick={() => onModeChange("fastest")}>Fast</button>
          <button type="button" onClick={() => onModeChange("cheapest")}>Cheap</button>
        </>
      ) : null}
    </div>
  ),
}));

vi.mock("@/components/workspace/PartInfoPanel", () => ({
  PartInfoPanel: ({
    effectiveRequestDraft,
    onDraftChange,
    statusContent,
    onSave,
    isSaving,
    saveDisabled,
    onResetField,
  }: {
    effectiveRequestDraft?: ClientPartRequestUpdateInput | null;
    onDraftChange?: (next: Partial<ClientPartRequestUpdateInput>) => void;
    statusContent?: ReactNode;
    onSave?: () => void;
    isSaving?: boolean;
    saveDisabled?: boolean;
    onResetField?: (field: "description") => void;
  }) => {

    return (
      <div data-testid="part-info-panel">
        <div>Part information</div>
        {statusContent}
        <input
          aria-label="Description"
          value={effectiveRequestDraft?.description ?? ""}
          onChange={(event) => onDraftChange?.({ description: event.target.value })}
        />
        <input
          aria-label="Notes"
          value={effectiveRequestDraft?.notes ?? ""}
          onChange={(event) => onDraftChange?.({ notes: event.target.value })}
        />
        <input aria-label="Packaging notes" value={effectiveRequestDraft?.shipping.packagingNotes ?? ""}
          onChange={(event) => effectiveRequestDraft && onDraftChange?.({
            shipping: { ...effectiveRequestDraft.shipping, packagingNotes: event.target.value },
          })} />
        <input aria-label="Draft Need by" value={effectiveRequestDraft?.requestedByDate ?? ""} readOnly />
        <button type="button" disabled={isSaving || saveDisabled} onClick={() => onSave?.()}>
          Save Request
        </button>
        <button type="button" onClick={() => onResetField?.("description")}>
          Reset description
        </button>
      </div>
    );
  },
}));

vi.mock("@/components/quotes/PartProductDataBar", () => ({
  PartProductDataBar: () => <div data-testid="part-product-data-bar">Product data</div>,
}));

vi.mock("@/components/quotes/PartViewerRow", async (importOriginal) => {
  const { PartViewerRow } = await importOriginal<typeof import("@/components/quotes/PartViewerRow")>();
  return {
    PartViewerRow: (props: Parameters<typeof PartViewerRow>[0]) => {
      if (importedPreview.realViewer) return <PartViewerRow {...props} />;
      const { drawingFile, drawingPdfUrl } = props;
      return drawingPdfUrl ? (
        <iframe
          title={`${drawingFile?.original_name ?? "Drawing"} PDF preview`}
          src={drawingPdfUrl}
          data-testid="part-viewer-row"
        />
      ) : (
        <div data-testid="part-viewer-row" data-file={props.cadFile?.id} data-item={props.itemKey} data-bom={Boolean(props.onAssemblyBom)}>Viewer row</div>
      );
    },
  };
});

function renderWithClient(initialEntry: string) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[initialEntry]}>
          <LocationEcho />
          <Routes>
            <Route path="/parts/:jobId" element={<ClientPart />} />
            <Route path="/assemblies/:jobId" element={<ClientPart />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

// PartInfoPanel (the "Request" surface) moved from a workspace tab into the
// shell's right rail (PR-B), so it is always mounted — no tab switch.
async function renderClientPartOnTab(tab?: "Request" | "Activity") {
  const result = renderWithClient("/parts/job-1");
  if (tab === "Activity") {
    await openActivitySection();
  } else if (tab === "Request") {
    await screen.findByTestId("part-info-panel");
  }
  return result;
}

// OVD-1227: activity and comments are tabs of the panel under the viewer. Radix tabs activate on mouse down.
async function openPanelTab(name: "Activity" | "Comments" | "BOM" | "Quotes" | "Used in") {
  const tab = await screen.findByRole("tab", { name });
  fireEvent.mouseDown(tab, { button: 0 });
  await waitFor(() => expect(tab).toHaveAttribute("aria-selected", "true"));
}

/**
 * OVD-1227: while quote access loads, the page shows one workspace placeholder for up to 8 s, then each slow read
 * falls back to its own in-place state. Renders, checks the placeholder, and moves past the timeout.
 */
async function renderPastCombinedLoading(path: string) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    renderWithClient(path);
    expect(await screen.findByRole("status", { name: "Loading part workspace" })).toBeInTheDocument();
    // No in-place "checking" state stacks under the placeholder (the header keeps only its screen-reader reason).
    expect(screen.queryByText("Checking automatic quote access.", { selector: "div" })).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(8_000);
    });
    await waitFor(() => expect(screen.queryByRole("status", { name: "Loading part workspace" })).not.toBeInTheDocument());
  } finally {
    vi.useRealTimers();
  }
}

async function openActivitySection() {
  await openPanelTab("Comments");
}

async function findRequestButton(name: string | RegExp) {
  await screen.findByTestId("part-info-panel");
  return screen.findByRole("button", { name });
}

async function findRequestQuoteButton() {
  return findRequestButton(/^quote this part$/i);
}

async function clickRequestQuoteButton() {
  const requestQuoteButton = await findRequestQuoteButton();
  await waitFor(() => {
    expect(requestQuoteButton).toBeEnabled();
  });
  fireEvent.click(requestQuoteButton);
  fireEvent.click(await screen.findByRole("button", { name: "Inches" }));
  for (const checkbox of await screen.findAllByRole("checkbox")) {
    fireEvent.click(checkbox);
  }
  fireEvent.click(await screen.findByRole("button", { name: "Send quote request" }));
}

function createXometryDispatchScope() {
  return {
    organizationId: "org-1",
    jobId: "job-1",
    partId: "part-1",
    provider: "xometry" as const,
    requestedQuantity: 1,
    scopeVersion: 1,
    scopeFingerprint: "a".repeat(64),
    declaredModelUnits: "inch" as const,
    policyRevision: "founding-beta-2026-08-15",
    envelopeRevision: "xometry-controlled-beta-envelope.v1",
    scope: {
      schema: "quote-lane-scope.v1" as const,
      vendor: "xometry" as const,
      quantity: 1,
      destination: { confirmationRevision: "1", street: "123 Test Ave", city: "Tucson", region: "AZ", postalCode: "85701", country: "US", state: "confirmed" as const },
      part: {
        id: "part-1",
        cad: {
          fileId: "cad-1",
          sha256: "b".repeat(64),
          name: "BRKT-001.step",
          mimeType: "model/step",
          sizeBytes: 1024,
        },
        drawing: null,
      },
      requirements: {
        id: "requirements-1",
        capturedAt: "2026-08-15T00:00:00Z",
        description: "Bracket",
        partNumber: "BRKT-001",
        revision: "A",
        material: "6061-T6 aluminum",
        finish: "As machined",
        tightestToleranceInch: 0.005,
        requestedDeliveryDate: null,
        specification: { process: "CNC milling" },
      },
    },
  };
}

function renderPartControllerHook() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rendered = renderHook(({ jobId }) => useClientPartController(jobId, { warmNavigation: false }), {
    initialProps: { jobId: "job-1" },
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>
    ),
  });
  return { ...rendered, queryClient };
}

/** A part detail with one live Xometry offer (`offer-1`), selected by the given stored offer id. */
function createLiveOfferPartDetail(liveTimestamp: string, selectedOfferId: string | null = "offer-1") {
  const base = createPartDetail();
  return createPartDetail({
    job: { ...base.job, selected_vendor_quote_offer_id: selectedOfferId },
    summary: {
      ...createPartDetail().summary,
      selectedSupplier: null,
    },
    part: {
      ...createPartDetail().part,
      cadFile: {
        id: "cad-file-1",
        job_id: "job-1",
        organization_id: "org-1",
        file_kind: "cad",
        blob_id: "blob-1",
        storage_bucket: "job-files",
        storage_path: "org-1/job-1/bracket.step",
        normalized_name: "bracket.step",
        original_name: "bracket.step",
        mime_type: "application/step",
        size_bytes: 1024,
        content_sha256: "hash",
        matched_part_key: null,
        uploaded_by: "user-1",
        created_at: "2026-03-01T00:00:00Z",
      },
      approvedRequirement: {
        id: "requirement-1",
        part_id: "part-1",
        organization_id: "org-1",
        description: "Bracket",
        part_number: "BRKT-001",
        revision: "A",
        material: "6061-T6 aluminum",
        finish: "Black anodize",
        tightest_tolerance_inch: 0.005,
        quantity: 10,
        quote_quantities: [10],
        requested_by_date: "2026-04-15",
        applicable_vendors: ["xometry"],
        spec_snapshot: { process: "CNC milling" },
        approved_by: "user-1",
        approved_at: "2026-03-01T00:00:00Z",
        created_at: "2026-03-01T00:00:00Z",
        updated_at: "2026-03-01T00:00:00Z",
      },
      vendorQuotes: [
        {
          id: "quote-1",
          quote_run_id: "run-1",
          part_id: "part-1",
          organization_id: "org-1",
          vendor: "xometry",
          requested_quantity: 10,
          status: "official_quote_received",
          unit_price_usd: 10,
          total_price_usd: 100,
          lead_time_business_days: 7,
          quote_url: "https://www.xometry.com/quoting/home/quote-1",
          dfm_issues: [],
          notes: [],
          raw_payload: {
            automationVersion: "xometry-worker-v1",
            detectedFlow: "quote_ready",
            requirementCapturedAt: liveTimestamp,
          },
          created_at: liveTimestamp,
          updated_at: liveTimestamp,
          offers: [
            {
              id: "offer-1",
              vendor_quote_result_id: "quote-1",
              organization_id: "org-1",
              offer_key: "xometry-standard",
              supplier: "Xometry",
              lane_label: "USA / Standard",
              sourcing: "USA",
              tier: "Standard",
              quote_ref: "Q-1",
              quote_date: liveTimestamp.slice(0, 10),
              unit_price_usd: 10,
              total_price_usd: 100,
              lead_time_business_days: 7,
              ship_receive_by: "2026-03-10",
              due_date: "2026-04-15",
              process: "CNC Machining",
              material: "6061-T6",
              finish: "Black anodize",
              tightest_tolerance: "±.005\"",
              tolerance_source: "Drawing",
              thread_callouts: null,
              thread_match_notes: null,
              notes: null,
              sort_rank: 0,
              raw_payload: {},
              created_at: liveTimestamp,
              updated_at: liveTimestamp,
            },
          ],
          artifacts: [],
        },
      ],
    },
  });
}

/**
 * A saved request that carries the kinds of field a full save could rewrite
 * (Notes, quantity, Quote quantities, Need by date), optionally with Threads
 * already saved and/or thread callouts read from the drawing.
 */
function createNeedByRequestDetail(options: { savedThreads?: string; drawingThreads?: string[]; clientThreads?: string; storedDefault?: string | null } = {}) {
  const detail = createLiveOfferPartDetail(new Date().toISOString());
  return {
    ...detail,
    part: {
      ...detail.part,
      clientRequirement: options.clientThreads !== undefined || "storedDefault" in options ? {
        description: "Bracket", partNumber: null, revision: null, material: "6061", finish: null,
        tightestToleranceInch: 0.005, process: "CNC milling", notes: null, quantity: 1,
        quoteQuantities: [1], requestedByDate: "2026-04-15", threads: options.clientThreads ?? null,
        projectPartProperties: {
          defaults: { threads: options.storedDefault ?? null }, overrides: {}, createdAt: null, updatedAt: null,
        },
      } : null,
      extraction: options.drawingThreads
        ? ({ id: "extraction-1", extraction: { threads: options.drawingThreads }, warnings: [] } as never)
        : null,
      approvedRequirement: {
        ...detail.part.approvedRequirement,
        spec_snapshot: {
          process: "CNC milling",
          notes: "Deburr all edges",
          ...(options.savedThreads ? { threads: options.savedThreads } : {}),
        },
      },
    },
  };
}

const THREADED_DRAWING = ["1/4-20 UNC-2B", "M6x1.0-6H"];

/** The scope check denial a PostgREST RPC returns: a plain record, not an Error. */
function scopeDenial(message: string) {
  return { code: "P0001", details: null, hint: null, message };
}

async function findActivityCommentField() {
  if (!screen.queryByLabelText("Leave a comment")) {
    await openActivitySection();
  }
  return screen.findByLabelText("Leave a comment");
}

async function addActivityComment(comment: string) {
  const commentField = await findActivityCommentField();
  fireEvent.change(commentField, {
    target: { value: comment },
  });
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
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

function LocationEcho() {
  const location = useLocation();
  return (
    <>
      <div data-testid="location-path">{location.pathname}</div>
      <div data-testid="location-search">{location.search}</div>
    </>
  );
}

/** A manufacturing-quote part with trusted CAD and approved requirements, ready for confirmation. */
function createDispatchReadyPartDetail(applicableVendors: string[]) {
  return createPartDetail({
    job: {
      ...createPartDetail().job,
      status: "ready_to_quote",
      requested_service_kinds: ["manufacturing_quote"],
      primary_service_kind: "manufacturing_quote",
      service_notes: null,
      selected_vendor_quote_offer_id: null,
    },
    summary: {
      ...createPartDetail().summary,
      requestedServiceKinds: ["manufacturing_quote"],
      primaryServiceKind: "manufacturing_quote",
      serviceNotes: null,
      selectedSupplier: null,
      selectedPriceUsd: null,
      selectedLeadTimeBusinessDays: null,
    },
    part: {
      ...createPartDetail().part,
      cad_file_id: "cad-1",
      cadFile: {
        id: "cad-1",
        job_id: "job-1",
        organization_id: "org-1",
        file_kind: "cad",
        blob_id: "blob-1",
        storage_bucket: "job-files",
        storage_path: "cad.step",
        normalized_name: "cad.step",
        original_name: "cad.step",
        size_bytes: 123,
        mime_type: "application/step",
        content_sha256: "hash",
        matched_part_key: null,
        uploaded_by: "user-1",
        created_at: "2026-03-01T00:00:00Z",
      },
      approvedRequirement: {
        id: "requirement-1",
        part_id: "part-1",
        organization_id: "org-1",
        approved_by: "user-1",
        description: "Bracket",
        part_number: "BRKT-001",
        revision: "A",
        material: "6061-T6",
        finish: null,
        tightest_tolerance_inch: null,
        quantity: 10,
        quote_quantities: [10],
        requested_by_date: "2026-04-15",
        applicable_vendors: applicableVendors,
        spec_snapshot: {},
        approved_at: "2026-03-01T00:00:00Z",
        created_at: "2026-03-01T00:00:00Z",
        updated_at: "2026-03-01T00:00:00Z",
      },
    },
    revisionSiblings: [],
  });
}

function createPartDetail(overrides: Record<string, unknown> = {}) {
  return {
    job: {
      id: "job-1",
      organization_id: "org-1",
      project_id: null,
      created_by: "user-1",
      title: "Bracket",
      description: "Need this soon",
      status: "quoted",
      source: "client_home",
      active_pricing_policy_id: null,
      tags: [],
      requested_quote_quantities: [10],
      requested_by_date: "2026-04-15",
      archived_at: null,
      created_at: "2026-03-01T00:00:00Z",
      updated_at: "2026-03-01T00:00:00Z",
      selected_vendor_quote_offer_id: "offer-1",
    },
    files: [],
    summary: {
      jobId: "job-1",
      partNumber: "BRKT-001",
      revision: "A",
      description: "Bracket",
      quantity: 10,
      importedBatch: null,
      requestedQuoteQuantities: [10],
      requestedByDate: "2026-04-15",
      selectedSupplier: "Xometry",
      selectedPriceUsd: 100,
      selectedLeadTimeBusinessDays: 7,
    },
    packages: [],
    part: {
      id: "part-1",
      job_id: "job-1",
      organization_id: "org-1",
      name: "Bracket",
      normalized_key: "bracket",
      cad_file_id: null,
      drawing_file_id: null,
      quantity: 10,
      created_at: "2026-03-01T00:00:00Z",
      updated_at: "2026-03-01T00:00:00Z",
      cadFile: null,
      drawingFile: null,
      extraction: null,
      approvedRequirement: null,
      clientRequirement: null,
      clientExtraction: null,
      vendorQuotes: [],
    },
    projectIds: [],
    drawingPreview: { pageCount: 0, thumbnail: null, pages: [] },
    latestQuoteRequest: null,
    latestQuoteRun: null,
    revisionSiblings: [
      {
        jobId: "job-2",
        revision: "B",
        title: "BRKT-001 rev B",
      },
    ],
    ...overrides,
  };
}

function mockPartWithCadFile(overrides: Record<string, unknown> = {}) {
  const cadFile = {
    id: "cad-file-1",
    job_id: "job-1",
    organization_id: "org-1",
    file_kind: "cad" as const,
    blob_id: "blob-1",
    storage_bucket: "job-files",
    storage_path: "org-1/job-1/bracket.step",
    normalized_name: "bracket.step",
    original_name: "bracket.step",
    mime_type: "application/step",
    size_bytes: 1024,
    content_sha256: "hash",
    matched_part_key: null,
    uploaded_by: "user-1",
    created_at: "2026-03-01T00:00:00Z",
    ...overrides,
  };
  const baseDetail = createPartDetail();
  api.fetchPartDetailByJobId.mockResolvedValue(
    createPartDetail({
      files: [cadFile],
      part: { ...baseDetail.part, cad_file_id: cadFile.id, cadFile },
    }),
  );
  return cadFile;
}

describe("ClientPart", () => {
  beforeEach(() => {
    // The legacy Review order handoff is off by default (OVD-1011); these cases keep covering it.
    vi.stubEnv("VITE_ENABLE_ORDER_REVIEW", "1");
    const localStorageState = new Map<string, string>();
    lastAccountMenuProps = null;
    lastDrawingPreviewDialogProps = null;
    lastQuoteDecisionPanelProps = null;
    lastShellProps = null;
    vi.resetAllMocks();
    importedPreview.realViewer = false;
    importedPreview.fetchAssembly.mockResolvedValue(null);
    importedPreview.fetchParts.mockResolvedValue([]);
    fileLookup.mockResolvedValue(null);
    mockQuoteCollectionMode.automaticEnabled = true;
    mockQuoteCollectionMode.state = "eligible";
    mockQuoteCollectionMode.reasonCode = null;
    mockQuoteCollectionMode.isLoading = false;
    mockQuoteCollectionMode.hasAutomaticEntitlement = true;
    mockQuoteCollectionMode.plan = "pro";
    mockQuantityScope.status = "single_only";
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      writable: true,
      value: {
        getItem: vi.fn((key: string) => localStorageState.get(key) ?? null),
        setItem: vi.fn((key: string, value: string) => {
          localStorageState.set(key, value);
        }),
        removeItem: vi.fn((key: string) => {
          localStorageState.delete(key);
        }),
        clear: vi.fn(() => {
          localStorageState.clear();
        }),
      },
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      writable: true,
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });

    mockUseAppSession.mockReturnValue({
      user: { id: "user-1", email: "client@example.com" },
      isVerifiedAuth: true,
      activeMembership: { organizationId: "org-1", role: "client" },
      signOut: vi.fn(),
    });

    api.isProjectCollaborationSchemaUnavailable.mockReturnValue(false);
    api.getFoundingBetaAccess.mockRejectedValue(new Error("Synthetic beta-access lookup unavailable"));
    api.acceptFoundingBetaNotice.mockRejectedValue(new Error("Unexpected notice acceptance in ClientPart fixture"));
    storedFile.downloadStoredFileBlob.mockResolvedValue(new Blob(["download"]));
    storedFile.loadStoredDrawingPreviewPages.mockResolvedValue([]);
    storedFile.loadStoredPdfObjectUrl.mockResolvedValue("blob:part-drawing-pdf");
    api.fetchClientActivityEventsByJobIds.mockResolvedValue([]);
    api.fetchVendorCapabilityProfiles.mockResolvedValue([]);
    api.fetchAccessibleProjects.mockResolvedValue([]);
    api.fetchAccessibleJobs.mockResolvedValue([
      {
        id: "job-1",
        organization_id: "org-1",
        project_id: null,
        created_by: "user-1",
        title: "Bracket",
        description: null,
        status: "ready_to_quote",
        source: "client_home",
        active_pricing_policy_id: null,
        tags: [],
        requested_quote_quantities: [10],
        requested_by_date: "2026-04-15",
        archived_at: null,
        created_at: "2026-03-01T00:00:00Z",
        updated_at: "2026-03-01T00:00:00Z",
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
        selectedSupplier: "Xometry",
        selectedPriceUsd: 100,
        selectedLeadTimeBusinessDays: 7,
      },
    ]);
    api.fetchProjectJobMembershipsByJobIds.mockResolvedValue([]);
    api.fetchSidebarPins.mockResolvedValue({ projectIds: [], jobIds: [] });
    api.fetchArchivedProjects.mockResolvedValue([]);
    api.fetchArchivedJobs.mockResolvedValue([]);
    api.updateClientPartRequest.mockResolvedValue(undefined);
    api.resetClientPartPropertyOverrides.mockResolvedValue(undefined);
    api.resolveClientPartDetailRoute.mockResolvedValue({
      routeId: "job-1",
      jobId: "job-1",
      source: "job",
    });
    api.fetchPartDetailByJobId.mockResolvedValue(createPartDetail());
    api.requestQuote.mockResolvedValue({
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
    });
    api.getXometryBetaDispatchScope.mockResolvedValue(createXometryDispatchScope());
    api.requestXometryBetaDispatch.mockResolvedValue({
      accepted: true,
      created: true,
      deduplicated: false,
      permitId: "permit-1",
      quoteRequestId: "request-1",
      quoteRunId: "run-1",
      scopeFingerprint: "a".repeat(64),
      status: "queued",
    });
    api.fetchJobVendorPreferenceContext.mockResolvedValue({
      availableVendors: ["xometry"],
      projectVendorPreferences: { includedVendors: [], excludedVendors: [] },
      jobVendorPreferences: { includedVendors: ["xometry"], excludedVendors: [] },
    });
    api.getQuoteLaneEligibility.mockResolvedValue([
      {
        vendor: "xometry",
        partId: "part-1",
        requestedQuantity: 10,
        state: "requestable",
        currentOfferId: null,
        validUntil: null,
        retryAt: null,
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

  it.each(["desktop", "tablet", "phone"])("keeps part type choices reachable on %s", async (layout) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: layout === "desktop" || (layout === "tablet" && query.includes("640px")),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    renderWithClient("/parts/job-1");
    const group = await screen.findByRole("group", { name: "Part type" });
    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    if (layout === "desktop") {
      expect(breadcrumb).toContainElement(group);
    } else {
      expect(breadcrumb).not.toContainElement(group);
      expect(screen.getByRole("tabpanel", { name: "Overview" })).toContainElement(group);
    }
    expect(within(group).getByRole("button", { name: "Custom" })).toHaveAttribute("aria-pressed", "true");
    expect(within(group).getByRole("button", { name: "COTS" })).toBeEnabled();
    expect(within(group).getByRole("button", { name: "Reference" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "More part actions" })).toBeEnabled();
  });

  it.each([
    { jobSelection: null, purchased: true, quoteDisabled: false },
    { jobSelection: "custom", purchased: true, quoteDisabled: false },
    { jobSelection: "cots", purchased: false, quoteDisabled: true },
  ])("bases job quoting on $jobSelection while the focused item purchased flag is $purchased", async ({ jobSelection, purchased, quoteDisabled }) => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    const detail = createPartDetail();
    api.fetchPartDetailByJobId.mockResolvedValue({
      ...detail,
      job: { ...detail.job, custom_or_cots_override: jobSelection },
    });
    importedPreview.fetchAssembly.mockResolvedValue({
      name: "Synthetic assembly", configurationName: null, status: "succeeded",
      lines: [{ key: "synthetic-item", itemId: "synthetic-item", name: "Synthetic part", partNumber: null, configuration: null, quantity: 1, purchased }],
      warnings: [], placements: 1,
    });
    renderWithClient("/assemblies/job-1?item=synthetic-item");
    const sourcingControls = await screen.findAllByRole("group", { name: "Part type" });
    for (const sourcing of sourcingControls) {
      expect(within(sourcing).getByRole("button", { name: purchased ? "COTS" : "Custom" })).toHaveAttribute("aria-pressed", "true");
    }
    // An assembly page hides Quote while the job's quote gate is closed instead of showing a disabled button.
    if (quoteDisabled) expect(screen.queryByRole("button", { name: "Quote" })).not.toBeInTheDocument();
    else expect(screen.getByRole("button", { name: "Quote" })).toBeEnabled();
    const blocker = "This part is marked COTS and is not sent for fabrication quotes.";
    if (quoteDisabled) expect(screen.getAllByText(blocker).length).toBeGreaterThan(0);
    else expect(screen.queryByText(blocker)).not.toBeInTheDocument();
  });

  it("opens a focused imported part with its own viewer and a link to its assembly", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    const root = mockPartWithCadFile({ original_name: "assembly.step" });
    const child = { ...root, id: "child-file", original_name: "child.step" };
    importedPreview.fetchAssembly.mockResolvedValue({ name: "Assembly", jobFileId: root.id, lines: [], warnings: [], placements: 1, status: "succeeded" });
    importedPreview.fetchParts.mockResolvedValue([{ jobId: "job-1", rootKind: "assembly", parts: [{ itemId: "child", name: "Child part", partNumber: "P-123", jobFileId: child.id, preview: null }] }]);
    fileLookup.mockResolvedValue(child);
    renderWithClient("/assemblies/job-1?item=child&app=ios");
    expect(await screen.findByRole("heading", { level: 1, name: /Child part.*P-123/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("part-viewer-row")).toHaveAttribute("data-file", child.id));
    expect(screen.getByTestId("part-viewer-row")).toHaveAttribute("data-item", "job-1:child");
    expect(screen.getByTestId("part-viewer-row")).toHaveAttribute("data-bom", "false");
    expect(screen.getByRole("link", { name: "Part of Assembly" })).toHaveAttribute("href", "/assemblies/job-1?app=ios");
    expect(lastShellProps?.title).toContain("Child part");
    expect(within(screen.getByRole("region", { name: "Imported part detail" })).getByRole("heading", { level: 2, name: "Child part" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Quote" })).not.toBeInTheDocument();
  });

  it("does not offer the assembly drawing in the child viewer", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    importedPreview.realViewer = true;
    const root = mockPartWithCadFile({ original_name: "assembly.step" });
    const child = { ...root, id: "child-file", original_name: "child.step" };
    const drawing = { ...root, id: "drawing-file", file_kind: "drawing" as const, original_name: "assembly.pdf", mime_type: "application/pdf" };
    const detail = createPartDetail();
    api.fetchPartDetailByJobId.mockResolvedValue({ ...detail, files: [root, drawing], part: { ...detail.part, cad_file_id: root.id, cadFile: root, drawingFile: drawing } });
    importedPreview.fetchAssembly.mockResolvedValue({ name: "Assembly", jobFileId: root.id, lines: [], warnings: [], placements: 1, status: "succeeded" });
    importedPreview.fetchParts.mockResolvedValue([{ jobId: "job-1", parts: [{ itemId: "child", name: "Child part", jobFileId: child.id }] }]);
    fileLookup.mockResolvedValue(child);
    renderWithClient("/assemblies/job-1?item=child");
    await screen.findByRole("heading", { level: 1, name: "Child part" });
    expect(await screen.findByTestId("cad-model")).toHaveTextContent("child.step");
    expect(screen.getByRole("tab", { name: "Drawing" })).toBeDisabled();
    expect(screen.queryByTitle("assembly.pdf PDF preview")).not.toBeInTheDocument();
  });

  it.each(["desktop", "phone"])("hides assembly actions from the focused part menu on %s", async (layout) => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    if (layout === "phone") vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const root = mockPartWithCadFile();
    const child = { ...root, id: "child-file", original_name: "child.step" };
    importedPreview.fetchAssembly.mockResolvedValue({ name: "Assembly", jobFileId: root.id, lines: [], warnings: [], placements: 1, status: "succeeded" });
    importedPreview.fetchParts.mockResolvedValue([{ jobId: "job-1", parts: [{ itemId: "child", name: "Child part", jobFileId: child.id }] }]);
    fileLookup.mockResolvedValue(child);
    renderWithClient("/assemblies/job-1?item=child");
    await screen.findByRole("heading", { level: 1, name: "Child part" });
    fireEvent.click(screen.getByRole("button", { name: "More part actions" }));
    expect(screen.getByRole("menuitem", { name: "Copy link" })).toBeInTheDocument();
    for (const name of [/download cad file/i, /upload part files/i, /manage projects/i, /favorite/i, /subscribe/i, /version history/i, /rename/i]) {
      expect(screen.queryByRole("menuitem", { name })).not.toBeInTheDocument();
    }
    expect(screen.getByRole("menuitem", { name: "Delete part" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Download CAD file" })).not.toBeInTheDocument();
  });

  it("waits for the selected part and file before showing its viewer and title", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    const root = mockPartWithCadFile({ original_name: "assembly.step" });
    const child = { ...root, id: "child-file", original_name: "child.step" };
    let resolveParts!: (value: unknown) => void;
    let resolveFile!: (value: typeof child) => void;
    importedPreview.fetchAssembly.mockResolvedValue({ name: "Assembly", jobFileId: root.id, lines: [], warnings: [], placements: 1, status: "succeeded" });
    importedPreview.fetchParts.mockReturnValue(new Promise((resolve) => { resolveParts = resolve; }));
    fileLookup.mockReturnValue(new Promise((resolve) => { resolveFile = resolve; }));
    renderWithClient("/assemblies/job-1?item=child");
    await waitFor(() => expect(importedPreview.fetchParts).toHaveBeenCalled());
    expect(screen.getByText("Loading imported part…")).toHaveAttribute("role", "status");
    fireEvent.click(screen.getByRole("button", { name: "More part actions" }));
    expect(screen.getByRole("menuitem", { name: "Delete part" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "More part actions" }));
    expect(screen.queryByTestId("part-viewer-row")).not.toBeInTheDocument();
    expect(lastShellProps?.title).toBe("Assemblies / BRKT-001 rev A");
    await act(async () => resolveParts([{ jobId: "job-1", parts: [{ itemId: "child", name: "Child part", jobFileId: child.id }] }]));
    await waitFor(() => expect(fileLookup).toHaveBeenCalledWith(child.id));
    expect(screen.queryByTestId("part-viewer-row")).not.toBeInTheDocument();
    expect(lastShellProps?.title).toBe("Assemblies / BRKT-001 rev A");
    await act(async () => resolveFile(child));
    await waitFor(() => expect(screen.getByTestId("part-viewer-row")).toHaveAttribute("data-file", child.id));
    expect(lastShellProps?.title).toContain("Child part");
  });

  it("falls back to the assembly when the part lookup fails", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    const root = mockPartWithCadFile({ original_name: "assembly.step" });
    importedPreview.fetchAssembly.mockResolvedValue({ name: "Assembly", jobFileId: root.id, lines: [], warnings: [], placements: 0, status: "succeeded" });
    importedPreview.fetchParts.mockRejectedValue(new Error("Read unavailable"));
    renderWithClient("/assemblies/job-1?item=child");
    await screen.findByText(/This imported part could not be loaded/);
    expect(screen.getByTestId("part-viewer-row")).toHaveAttribute("data-file", root.id);
    expect(screen.getByTestId("part-viewer-row")).toHaveAttribute("data-bom", "true");
  });

  it("ignores item on a part when importing is disabled", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "0");
    const root = mockPartWithCadFile({ original_name: "part.step" });
    renderWithClient("/parts/job-1?item=child");
    await waitFor(() => expect(screen.getByTestId("part-viewer-row")).toHaveAttribute("data-file", root.id));
    expect(importedPreview.fetchParts).not.toHaveBeenCalled();
    expect(screen.queryByText("Loading imported part…")).not.toBeInTheDocument();
  });

  it("uses the child thumbnail when its file cannot be resolved", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    const root = mockPartWithCadFile({ original_name: "assembly.step" });
    importedPreview.fetchAssembly.mockResolvedValue({ name: "Assembly", jobFileId: root.id, lines: [], warnings: [], placements: 1, status: "succeeded" });
    importedPreview.fetchParts.mockResolvedValue([{ jobId: "job-1", rootKind: "assembly", parts: [{ itemId: "child", name: "Child part", partNumber: null, jobFileId: "missing", preview: { id: "thumbnail", storage_bucket: "previews", storage_path: "child.png", mime_type: "image/png" } }] }]);
    renderWithClient("/assemblies/job-1?item=child");
    await screen.findByRole("heading", { level: 1, name: "Child part" });
    await waitFor(() => expect(storedFile.downloadStoredFileBlob).toHaveBeenCalledWith(expect.objectContaining({ storage_path: "child.png" })));
    expect(screen.queryByTestId("part-viewer-row")).not.toBeInTheDocument();
  });

  it("keeps the assembly viewer when the selected item is missing", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    const root = mockPartWithCadFile({ original_name: "assembly.step" });
    importedPreview.fetchAssembly.mockResolvedValue({ name: "Assembly", jobFileId: root.id, lines: [], warnings: [], placements: 0, status: "succeeded" });
    renderWithClient("/assemblies/job-1?item=missing");
    expect(await screen.findByText(/This imported part could not be loaded/)).toBeInTheDocument();
    expect(screen.getByTestId("part-viewer-row")).toHaveAttribute("data-file", root.id);
    expect(screen.getByTestId("part-viewer-row")).toHaveAttribute("data-bom", "true");
  });

  it("keeps the assembly viewer and title without an item", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    const root = mockPartWithCadFile({ original_name: "assembly.step" });
    importedPreview.fetchAssembly.mockResolvedValue({ name: "Assembly", jobFileId: root.id, lines: [], warnings: [], placements: 0, status: "succeeded" });
    renderWithClient("/assemblies/job-1");
    await waitFor(() => expect(screen.getByTestId("part-viewer-row")).toHaveAttribute("data-file", root.id));
    expect(screen.getByTestId("part-viewer-row")).toHaveAttribute("data-bom", "true");
    expect(lastShellProps?.title).toBe("Assemblies / BRKT-001 rev A");
    expect(importedPreview.fetchParts).not.toHaveBeenCalled();
  });

  it.each([false, true])("previews the imported root with a reused file outside the current job: %s", async (reused) => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    importedPreview.realViewer = true;
    const zip = mockPartWithCadFile({ original_name: "package.zip" });
    const root = { ...zip, id: "synthetic-root-file", original_name: "assembly.sldasm" };
    const step = { ...zip, id: "synthetic-root-step", original_name: "assembly-derived.step" };
    const detail = createPartDetail();
    api.fetchPartDetailByJobId.mockResolvedValue({ ...detail, files: reused ? [zip] : [zip, root, step] });
    fileLookup.mockResolvedValue(root);
    importedPreview.fetchAssembly.mockResolvedValue({ name: "Synthetic assembly", jobFileId: root.id, lines: [], warnings: [], placements: 0, status: "succeeded" });
    importedPreview.conversion.mockImplementation((id: string) => ({
      data: id === root.id ? { conversion: { status: "succeeded" }, derivedFile: step } : null, isLoading: false,
    }));
    renderWithClient("/assemblies/job-1");
    expect(await screen.findByTestId("cad-model")).toHaveTextContent("assembly-derived.step");
    expect(screen.getByRole("button", { name: "Open 3D viewer" })).toBeVisible();
    expect(screen.queryByText(/Interactive preview currently supports/)).not.toBeInTheDocument();
    expect(importedPreview.conversion).toHaveBeenCalledWith(root.id, true);
    // The download action still uses the job's official CAD.
    expect(screen.getByTitle("Download package.zip")).toBeInTheDocument();
    if (reused) expect(fileLookup).toHaveBeenCalledWith(root.id);
    else expect(fileLookup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Download package.zip"));
    await waitFor(() => expect(storedFile.downloadStoredFileBlob).toHaveBeenCalledWith(zip));
  });

  it("gives an imported assembly its own page: BOM first, a summary rail, no part request form or Quote (OVD-1227)", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    mockPartWithCadFile({ original_name: "package.zip" });
    const line = (name: string, quantity: number, purchased: boolean) => ({
      key: name, itemId: name, name, partNumber: null, configuration: null, quantity, purchased,
    });
    importedPreview.fetchAssembly.mockResolvedValue({
      name: "Synthetic assembly",
      jobFileId: null,
      configurationName: "Default",
      status: "succeeded",
      lines: [line("Plate", 1, false), line("Bracket", 2, false), line("Screw", 8, true)],
      warnings: [],
      placements: 11,
    });
    mockQuoteCollectionMode.automaticEnabled = false;
    mockQuoteCollectionMode.state = "blocked";
    mockQuoteCollectionMode.isLoading = false;

    renderWithClient("/assemblies/job-1");

    const rail = await screen.findByRole("complementary", { name: "Assembly details" });
    expect(await screen.findByRole("tab", { name: "BOM" })).toHaveAttribute("aria-selected", "true");
    const summary = within(rail).getByRole("region", { name: "Assembly summary" });
    expect(summary).toHaveTextContent("Synthetic assembly");
    expect(summary).toHaveTextContent("2 parts · 3 pcs");
    expect(summary).toHaveTextContent("1 parts · 8 pcs");
    expect(screen.queryByTestId("part-info-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("used-in")).not.toBeInTheDocument();
    // The quote gate is closed, so the assembly is not offered a (disabled) Quote of its own.
    expect(screen.queryByRole("button", { name: "Quote" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Quotes" })).not.toBeInTheDocument();

    const next = within(rail).getByRole("region", { name: "Next step" });
    expect(next).toHaveTextContent("Review the 2 made parts before quoting.");
    fireEvent.click(within(next).getByRole("button", { name: "Review parts" }));
    const panel = await screen.findByRole("complementary", { name: "Part panel" });
    expect(panel).toHaveTextContent("Plate");
    fireEvent.keyDown(panel, { key: "Escape" });
    fireEvent.click(within(next).getByRole("button", { name: "Review parts" }));
    expect(await screen.findByRole("complementary", { name: "Part panel" })).toHaveTextContent("Bracket");
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Comments" }), { button: 0 });
    expect(screen.getByRole("tab", { name: "BOM" })).toHaveAttribute("aria-selected", "false");
    fireEvent.click(within(next).getByRole("button", { name: "Review parts" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "BOM" })).toHaveAttribute("aria-selected", "true"));
  });

  it("always pairs Needs specification review with a working Review specification step (OVD-1227)", async () => {
    const detail = createPartDetail();
    api.fetchPartDetailByJobId.mockResolvedValue({ ...detail, job: { ...detail.job, status: "needs_spec_review" } });

    renderWithClient("/parts/job-1");

    const rail = await screen.findByRole("complementary", { name: "Part details" });
    const next = within(rail).getByRole("region", { name: "Next step" });
    const review = within(next).getByRole("button", { name: "Review specification" });
    await screen.findByTestId("part-info-panel");
    fireEvent.click(review);
    await waitFor(() => expect(document.activeElement?.closest("#part-request-details")).not.toBeNull());
  });

  it.each(["flag off", "no import", "unreadable root", "import read failure"])("keeps the uploaded STEP preview with %s", async (scenario) => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", scenario === "flag off" ? "0" : "1");
    importedPreview.realViewer = true;
    mockPartWithCadFile();
    if (scenario !== "no import") importedPreview.fetchAssembly.mockResolvedValue({
      name: "Synthetic assembly", jobFileId: "unreadable-file", lines: [], warnings: [], placements: 0,
    });
    if (scenario === "import read failure") importedPreview.fetchAssembly.mockRejectedValue(new Error("Read unavailable"));
    renderWithClient("/assemblies/job-1");
    expect(await screen.findByTestId("cad-model")).toHaveTextContent("bracket.step");
    if (scenario === "flag off") expect(importedPreview.fetchAssembly).not.toHaveBeenCalled();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(["eligible", "not_enrolled", "unavailable"] as const)(
    "uses explicit upload enrollment fixture state: %s", async (state) => {
      if (state !== "unavailable") {
        api.getFoundingBetaAccess.mockResolvedValue({ state, policyRevision: "founding-beta-2026-08-15",
          termsPath: "/legal/beta-terms", privacyPath: "/legal/privacy" });
      }
      renderWithClient("/parts/job-1");
      const upload = await screen.findByRole("button", { name: "Upload part files" });
      await waitFor(() => expect(api.getFoundingBetaAccess).toHaveBeenCalledWith("org-1"));
      const input = screen.getByLabelText("Attach files to part");
      const click = vi.spyOn(input, "click").mockImplementation(() => {});
      fireEvent.click(upload);
      if (state === "eligible") {
        await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
        expect(toastMock.error).not.toHaveBeenCalled();
      } else {
        await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
        expect(click).not.toHaveBeenCalled();
      }
      expect(api.uploadFilesToJob).not.toHaveBeenCalled();
      expect(api.acceptFoundingBetaNotice).not.toHaveBeenCalled();
    },
  );

  it("uses revision siblings from the main part detail aggregate", async () => {
    renderWithClient("/parts/job-1");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "More part actions" })).toBeInTheDocument();
    });

    expect(screen.getByText("Quote decision panel")).toBeInTheDocument();
    expect(screen.getByTestId("quote-selection-function-bar")).toBeInTheDocument();
    await screen.findByTestId("part-info-panel");
    expect(screen.getByTestId("part-info-panel")).toHaveTextContent("Part information");
    expect(screen.getByRole("region", { name: "Revision navigation" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /previous revision/i })).not.toBeInTheDocument();
    expect(screen.queryByText("This part could not be loaded.")).not.toBeInTheDocument();
    expect(api.fetchPartDetailByJobId).toHaveBeenCalledTimes(1);
  });

  it("renders the part page under /assemblies/:jobId with an Assemblies title", async () => {
    renderWithClient("/assemblies/job-1");

    await screen.findByText("Quote decision panel");
    expect(lastShellProps?.title).toBe("Assemblies / BRKT-001 rev A");
    expect(screen.getByTestId("location-path")).toHaveTextContent("/assemblies/job-1");
  });

  it("keeps a canonical redirect under /assemblies", async () => {
    api.resolveClientPartDetailRoute.mockResolvedValue({ routeId: "part-1", jobId: "job-1", source: "part" });
    renderWithClient("/assemblies/part-1");

    await waitFor(() => expect(screen.getByTestId("location-path")).toHaveTextContent("/assemblies/job-1"));
  });

  it("shows no Review order handoff in the default build (OVD-1011)", async () => {
    vi.stubEnv("VITE_ENABLE_ORDER_REVIEW", "");
    renderWithClient("/parts/job-1");

    await screen.findByText("Quote decision panel");
    expect(screen.queryByRole("button", { name: /review order/i })).not.toBeInTheDocument();
    expect(document.getElementById("review-order-disabled-reason")).toBeNull();
  });

  it("still says how to see a saved selection hidden by the sourcing filter without the handoff (OVD-1011)", async () => {
    vi.stubEnv("VITE_ENABLE_ORDER_REVIEW", "");
    const detail = createLiveOfferPartDetail(new Date().toISOString(), "offer-1");
    Object.assign(detail.part!.vendorQuotes[0].offers[0], { geographic_origin: "unknown" });
    api.fetchPartDetailByJobId.mockResolvedValue(detail);
    renderWithClient("/parts/job-1");

    expect(await screen.findByText("Switch to All sourcing to see your selected quote")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /review order/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "US-only sourcing" }));
    await waitFor(() => expect(screen.queryByText("Switch to All sourcing to see your selected quote")).not.toBeInTheDocument());
  });

  it("keeps the part evidence and quote comparison in one ordered workspace", async () => {
    renderWithClient("/parts/job-1");

    await screen.findByText("Quote decision panel");
    expect(screen.queryByRole("tab", { name: "Quote" })).not.toBeInTheDocument();
    expect(screen.getByText("Quote decision panel")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review order" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download CAD file" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload part files" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Share part" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More part actions" })).toBeInTheDocument();
    expect(lastShellProps?.uploadSlot).toBeUndefined();
    expect(screen.queryByRole("tab", { name: "Files" })).not.toBeInTheDocument();
    // PartInfoPanel renders once in the primary workspace.
    expect(screen.queryByRole("tab", { name: "Request" })).not.toBeInTheDocument();
    expect(screen.getByTestId("part-viewer-row")).toBeInTheDocument();
    expect(screen.getByTestId("part-product-data-bar")).toBeInTheDocument();
    expect(screen.getByTestId("part-info-panel")).toBeInTheDocument();
    expect(screen.queryByLabelText("Leave a comment")).not.toBeInTheDocument();

    const viewer = screen.getByTestId("part-viewer-row");
    const productData = screen.getByTestId("part-product-data-bar");
    const partInformation = screen.getByTestId("part-info-panel");
    const quoteDecision = screen.getByTestId("quote-decision-panel");
    expect(viewer.compareDocumentPosition(productData) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(productData.compareDocumentPosition(partInformation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(partInformation.compareDocumentPosition(quoteDecision) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await openActivitySection();
    await screen.findByLabelText("Leave a comment");
  });

  it("downloads the CAD file from the Part header", async () => {
    const cadFile = mockPartWithCadFile();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn(() => "blob:cad-download"),
    });

    renderWithClient("/parts/job-1");
    fireEvent.click(await screen.findByRole("button", { name: "Download CAD file" }));

    await waitFor(() => {
      expect(storedFile.downloadStoredFileBlob).toHaveBeenCalledWith(cadFile);
      expect(click).toHaveBeenCalledTimes(1);
    });
    click.mockRestore();
  });

  it("shows version history for the part's CAD file (#1067 was only mounted in an unused inspector)", async () => {
    mockPartWithCadFile({
      id: "cad-file-asm",
      storage_path: "org-1/job-1/dolly-configs-r3.sldasm",
      normalized_name: "dolly-configs-r3",
      original_name: "Dolly Configs r3.SLDASM",
      mime_type: "application/octet-stream",
    });

    secondaryReads.history = { item: { id: "item-1", kind: "assembly" }, versions: [] };

    try {
      renderWithClient("/parts/job-1");
      await openPanelTab("Activity");

      expect(await screen.findByTestId("version-history")).toHaveAttribute("data-job-file-id", "cad-file-asm");
    } finally {
      secondaryReads.history = null;
    }
  });

  it("hides an empty Used in and an empty Activity tab instead of rendering them empty (OVD-1227)", async () => {
    renderWithClient("/parts/job-1");

    await screen.findByRole("tab", { name: "Comments" });
    expect(screen.queryByRole("tab", { name: "Used in" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("used-in")).not.toBeInTheDocument();
  });

  it("does not mount Supabase-backed version history in fixture mode", async () => {
    mockPartWithCadFile();
    fixtureMode.enabled = true;

    try {
      renderWithClient("/parts/job-1");

      await screen.findByRole("button", { name: "Download CAD file" });
      expect(screen.queryByTestId("version-history")).not.toBeInTheDocument();
    } finally {
      fixtureMode.enabled = false;
    }
  });

  it("mounts Used in for this job, naming assemblies only from the viewer's accessible jobs", async () => {
    secondaryReads.usedIn = [{ jobId: "job-1", configuration: "Default", instances: 2, dropped: false }];

    try {
      renderWithClient("/parts/job-1");
      await openPanelTab("Used in");

      const usedIn = await screen.findByTestId("used-in");
      expect(usedIn).toHaveAttribute("data-job-id", "job-1");
      expect(usedIn).toHaveTextContent("BRKT-001");
    } finally {
      secondaryReads.usedIn = [];
    }
  });

  it("does not mount the Supabase-backed Used in panel in fixture mode", async () => {
    fixtureMode.enabled = true;

    try {
      renderWithClient("/parts/job-1");

      await screen.findByTestId("part-viewer-row");
      expect(screen.queryByTestId("used-in")).not.toBeInTheDocument();
    } finally {
      fixtureMode.enabled = false;
    }
  });

  it("links the quote detail once the part has a quote request", async () => {
    api.fetchPartDetailByJobId.mockResolvedValue(createPartDetail({
      latestQuoteRequest: {
        id: "request-1",
        job_id: "job-1",
        status: "received",
        requested_vendors: ["xometry"],
        created_at: "2026-03-02T00:00:00Z",
        updated_at: "2026-03-02T00:00:00Z",
      },
    }));

    renderWithClient("/parts/job-1");

    const code = createQuoteDisplayCode("job-1");
    expect(await screen.findByRole("link", { name: `Quote ${code}` })).toHaveAttribute("href", `/quotes/${code}`);
  });

  it("shows no quote detail link before the part has a quote", async () => {
    renderWithClient("/parts/job-1");

    await screen.findByTestId("part-viewer-row");
    expect(screen.queryByRole("link", { name: /^Quote [A-Z0-9]{6}$/ })).not.toBeInTheDocument();
  });

  it("shares the Part URL with a copy-link fallback", async () => {
    renderWithClient("/parts/job-1");

    fireEvent.click(await screen.findByRole("button", { name: "Share part" }));

    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith("http://localhost:3000/parts/job-1");
      expect(toastMock.success).toHaveBeenCalledWith("Part link copied.");
    });
  });

  it("puts provider-only sourcing guidance before an empty quote comparison", async () => {
    const cadFile = {
      id: "cad-file-1",
      job_id: "job-1",
      organization_id: "org-1",
      file_kind: "cad" as const,
      blob_id: "blob-1",
      storage_bucket: "job-files",
      storage_path: "org-1/job-1/bracket.step",
      normalized_name: "bracket.step",
      original_name: "bracket.step",
      mime_type: "application/step",
      size_bytes: 1024,
      content_sha256: "hash",
      matched_part_key: null,
      uploaded_by: "user-1",
      created_at: "2026-03-01T00:00:00Z",
    };
    const baseDetail = createPartDetail();

    api.fetchVendorCapabilityProfiles.mockResolvedValue([
      {
        vendor_name: "xometry",
        process_types: ["cnc_milling"],
        materials: ["aluminum"],
        tolerance_min_mm: 0.005,
        tolerance_max_mm: 0.2,
        max_part_size_mm: 1000,
        min_quantity: 1,
        max_quantity: null,
        geographic_region: "US",
        certifications: ["ISO9001"],
        quality_score: 80,
        lead_time_reliability: 80,
        cost_competitiveness: 70,
        domestic_us: true,
        updated_at: "2026-07-30T00:00:00.000Z",
      },
    ]);
    api.fetchPartDetailByJobId.mockResolvedValue(
      createPartDetail({
        files: [cadFile],
        part: {
          ...baseDetail.part,
          cadFile,
          approvedRequirement: {
            id: "requirement-1",
            part_id: "part-1",
            organization_id: "org-1",
            description: "Bracket",
            part_number: "BRKT-001",
            revision: "A",
            material: "6061-T6 aluminum",
            finish: "Black anodize",
            tightest_tolerance_inch: 0.005,
            quantity: 10,
            quote_quantities: [10],
            requested_by_date: "2026-04-15",
            applicable_vendors: ["xometry"],
            spec_snapshot: { process: "CNC milling" },
            approved_by: "user-1",
            approved_at: "2026-03-01T00:00:00Z",
            created_at: "2026-03-01T00:00:00Z",
            updated_at: "2026-03-01T00:00:00Z",
          },
          vendorQuotes: [],
        },
      }),
    );

    renderWithClient("/parts/job-1");

    const recommendations = await screen.findByRole("region", {
      name: "Additional sourcing paths",
    });
    const quoteDecision = screen.getByTestId("quote-decision-panel");
    expect(
      quoteDecision.compareDocumentPosition(recommendations) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(lastQuoteDecisionPanelProps).toMatchObject({ optionCount: 0 });
  });

  it("uses neutral quote status for received quotes without automatic access", async () => {
    mockQuoteCollectionMode.automaticEnabled = false;
    api.fetchPartDetailByJobId.mockResolvedValue(createPartDetail({
      latestQuoteRun: {
        id: "run-1", quote_request_id: null, job_id: "job-1", organization_id: "org-1",
        initiated_by: "user-1", status: "published", requested_auto_publish: false,
        created_at: "2026-03-01T00:00:00Z", updated_at: "2026-03-01T00:00:00Z",
      },
    }));
    renderWithClient("/parts/job-1");
    expect(await screen.findByText("Quote status")).toBeInTheDocument();
    expect(screen.queryByText("Automatic quote access")).not.toBeInTheDocument();
    expect(screen.getByText(/received/i)).toBeInTheDocument();
  });

  it("shows organization denial without exposing the manual quote path", async () => {
    mockQuoteCollectionMode.automaticEnabled = false;
    mockQuoteCollectionMode.hasAutomaticEntitlement = false;
    mockQuoteCollectionMode.plan = "free";

    renderWithClient("/parts/job-1");

    expect(await screen.findByText("Automatic quote access")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Automatic quote collection is not enabled for this organization.", { selector: "div" },
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /request manual quote/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Quote" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Quote" })).toHaveAccessibleDescription(/not enabled/);
    expect(screen.getAllByText(/Automatic quote collection is not enabled for this organization/, { selector: "div" })).toHaveLength(1);
    expect(api.requestQuote).not.toHaveBeenCalled();
  });

  it("explains when automatic quote access could not be verified", async () => {
    mockQuoteCollectionMode.automaticEnabled = false;
    mockQuoteCollectionMode.state = "unknown";
    mockQuoteCollectionMode.isLoading = false;

    renderWithClient("/parts/job-1");

    await screen.findByText("Automatic quote access");
    const message = "Quote is unavailable: automatic quote access could not be verified. Reload the page to try again.";
    expect(screen.getByText(message, { selector: "div" })).toBeInTheDocument();
    const quoteButton = screen.getByRole("button", { name: "Quote" });
    expect(quoteButton).toBeDisabled();
    expect(quoteButton).toHaveAttribute("aria-describedby", "quote-disabled-reason");
    expect(quoteButton).toHaveAccessibleDescription(message);
    expect(quoteButton).toHaveAttribute("title", message);
    expect(screen.queryByText(/automatic quote collection is not enabled/i)).not.toBeInTheDocument();
    expect(api.requestQuote).not.toHaveBeenCalled();
  });

  it("guides an unverified user to verify their email across access surfaces", async () => {
    mockQuoteCollectionMode.automaticEnabled = false;
    mockQuoteCollectionMode.state = "unknown";
    mockUseAppSession.mockReturnValue({
      user: { id: "user-1", email: "client@example.com" }, isVerifiedAuth: false,
      activeMembership: { organizationId: "org-1", role: "client" }, signOut: vi.fn(),
    });
    renderWithClient("/parts/job-1");
    const message = "Verify your email to request a quote.";
    expect(await screen.findByText(message, { selector: "div" })).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Quote" });
    expect(button).toHaveAttribute("title", message);
    expect(button).toHaveAccessibleDescription(message);
  });

  it.each(["beta_access_required", "free_policy_unavailable"] as const)("uses neutral request wording for %s", async (reasonCode) => {
    mockQuoteCollectionMode.automaticEnabled = false;
    mockQuoteCollectionMode.state = "blocked";
    mockQuoteCollectionMode.reasonCode = reasonCode;
    renderWithClient("/parts/job-1");
    const message = "Automatic quote collection is currently unavailable for this request.";
    expect(await screen.findByText(message, { selector: "div" })).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Quote" });
    expect(button).toHaveAttribute("title", message);
    expect(button).toHaveAccessibleDescription(message);
    expect(screen.queryByText(/not enabled for this organization/i)).not.toBeInTheDocument();
  });

  it("says access is being checked, not unverifiable, while the access lookup is loading", async () => {
    mockQuoteCollectionMode.automaticEnabled = false;
    mockQuoteCollectionMode.state = "unknown";
    mockQuoteCollectionMode.isLoading = true;

    await renderPastCombinedLoading("/parts/job-1");

    await screen.findByText("Automatic quote access");
    expect(screen.getByText("Checking automatic quote access.", { selector: "div" })).toBeInTheDocument();
    // The new-part access notice (founding beta) shares the rail; only the quote access copy is under test.
    expect(screen.queryByText(/quote access could not be verified/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/automatic quote collection is not enabled/i)).not.toBeInTheDocument();
    const quoteButton = screen.getByRole("button", { name: "Quote" });
    expect(quoteButton).toBeDisabled();
    expect(quoteButton).toHaveAccessibleDescription("Checking automatic quote access.");
  });

  it("renders PartInfoPanel in the right rail and omits the old workspace badge cluster", async () => {
    await renderClientPartOnTab("Request");
    expect(screen.getByTestId("part-info-panel")).toBeInTheDocument();

    expect(screen.queryByText("Standalone part")).not.toBeInTheDocument();
    expect(screen.queryByText("CAD missing")).not.toBeInTheDocument();
    expect(screen.queryByText("Drawing missing")).not.toBeInTheDocument();
  });

  it("renders real vendor quote options instead of the empty comparison state", async () => {
    const liveTimestamp = new Date().toISOString();
    api.fetchVendorCapabilityProfiles.mockReturnValue(new Promise(() => undefined));
    api.fetchPartDetailByJobId.mockResolvedValue(
      createLiveOfferPartDetail(liveTimestamp),
    );

    renderWithClient("/parts/job-1");

    await waitFor(() => {
      expect(screen.getByText("Xometry · Standard")).toBeInTheDocument();
    });

    expect(screen.getByText("Quote decision panel")).toBeInTheDocument();
    expect(lastQuoteDecisionPanelProps).toMatchObject({
      optionCount: 1,
      totalPrices: [100],
    });
  });

  describe("Need by display filter inside the controlled envelope (OVD-981)", () => {
    it("re-ranks the options by the view date without writing the request", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(createLiveOfferPartDetail(new Date().toISOString()));
      const { result, queryClient } = renderPartControllerHook();
      await waitFor(() => expect(result.current.rankedQuoteOptions.length).toBeGreaterThan(0));

      // The saved 2026-04-15 date is met by the fixture's offer (ships 2026-03-10).
      expect(result.current.quoteViewRequestedByDate).toBe("2026-04-15");
      expect(result.current.rankedQuoteOptions.every((option) => option.dueDateEligible)).toBe(true);

      act(() => result.current.handleNeedByFilterChange("2000-01-01"));
      expect(result.current.quoteViewRequestedByDate).toBe("2000-01-01");
      expect(result.current.requestSummaryRequestedByDate).toBe("2026-04-15");
      expect(result.current.rankedQuoteOptions.some((option) => option.dueDateEligible)).toBe(false);

      act(() => result.current.handleNeedByFilterChange(null));
      expect(result.current.quoteViewRequestedByDate).toBeNull();
      expect(result.current.rankedQuoteOptions.every((option) => option.dueDateEligible)).toBe(true);
      expect(api.updateClientPartRequest).not.toHaveBeenCalled();
      queryClient.clear();
    });

    it("drops the view date when the part changes", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(createLiveOfferPartDetail(new Date().toISOString()));
      const { result, rerender, queryClient } = renderPartControllerHook();
      await waitFor(() => expect(result.current.rankedQuoteOptions.length).toBeGreaterThan(0));

      act(() => result.current.handleNeedByFilterChange("2000-01-01"));
      expect(result.current.quoteViewRequestedByDate).toBe("2000-01-01");

      rerender({ jobId: "job-2" });
      await waitFor(() => expect(result.current.quoteViewRequestedByDate).toBe("2026-04-15"));
      queryClient.clear();
    });

    it("ranks published quote options by the view date, not the saved one (OVD-991)", async () => {
      const detail = createLiveOfferPartDetail(new Date().toISOString());
      api.fetchPartDetailByJobId.mockResolvedValue({
        ...detail,
        publishedQuoteOptions: [
          {
            id: "published-option-1",
            package_id: "published-package-1",
            organization_id: "org-1",
            option_kind: "lowest_cost",
            label: "Lowest Cost",
            requested_quantity: 10,
            published_price_usd: 125,
            lead_time_business_days: 8,
            comparison_summary: "Best published price.",
            source_vendor_quote_id: "quote-1",
            source_vendor_quote_offer_id: "offer-1",
            markup_policy_version: "v1_markup_20",
            created_at: "2026-03-02T00:00:00Z",
          },
        ],
      });
      const { result, queryClient } = renderPartControllerHook();
      await waitFor(() => expect(result.current.rankedQuoteOptions.length).toBeGreaterThan(0));

      // Published pricing replaces the live offers, and the saved 2026-04-15 date is met.
      expect(result.current.rankedQuoteOptions.map((option) => option.key)).toEqual(["published:published-option-1"]);
      expect(result.current.rankedQuoteOptions.every((option) => option.dueDateEligible)).toBe(true);

      act(() => result.current.handleNeedByFilterChange("2000-01-01"));
      expect(result.current.rankedQuoteOptions.map((option) => option.key)).toEqual(["published:published-option-1"]);
      expect(result.current.rankedQuoteOptions.some((option) => option.dueDateEligible)).toBe(false);

      act(() => result.current.handleNeedByFilterChange(null));
      expect(result.current.rankedQuoteOptions.every((option) => option.dueDateEligible)).toBe(true);
      expect(api.updateClientPartRequest).not.toHaveBeenCalled();
      queryClient.clear();
    });

    it.each([
      ["while access is loading or refetching", { state: "unknown", isLoading: true }],
      ["when access could not be verified", { state: "unknown", isLoading: false }],

      ["when access is eligible", { state: "eligible", isLoading: false }],
    ] as const)("stays view only %s (OVD-991)", async (_label, access) => {
      mockQuoteCollectionMode.automaticEnabled = access.state === "eligible" && !access.isLoading;
      mockQuoteCollectionMode.state = access.state;
      mockQuoteCollectionMode.isLoading = access.isLoading;
      api.fetchPartDetailByJobId.mockResolvedValue(createLiveOfferPartDetail(new Date().toISOString()));
      const { result, queryClient } = renderPartControllerHook();
      await waitFor(() => expect(result.current.rankedQuoteOptions.length).toBeGreaterThan(0));

      expect(result.current.needByFilterIsViewOnly).toBe(true);
      act(() => result.current.handleNeedByFilterChange("2000-01-01"));
      expect(result.current.quoteViewRequestedByDate).toBe("2000-01-01");
      expect(result.current.requestSummaryRequestedByDate).toBe("2026-04-15");
      expect(api.updateClientPartRequest).not.toHaveBeenCalled();
      queryClient.clear();
    });

    it("persists the filter only when access is blocked and settled (OVD-991)", async () => {
      mockQuoteCollectionMode.automaticEnabled = false;
      mockQuoteCollectionMode.state = "blocked";
      mockQuoteCollectionMode.isLoading = false;
      api.fetchPartDetailByJobId.mockResolvedValue(createLiveOfferPartDetail(new Date().toISOString()));
      const { result, queryClient } = renderPartControllerHook();
      await waitFor(() => expect(result.current.rankedQuoteOptions.length).toBeGreaterThan(0));

      expect(result.current.needByFilterIsViewOnly).toBe(false);
      act(() => result.current.handleNeedByFilterChange("2000-01-01"));
      await waitFor(() =>
        expect(api.updateClientPartRequest).toHaveBeenCalledWith(
          expect.objectContaining({ jobId: "job-1", requestedByDate: "2000-01-01" }),
        ),
      );
      queryClient.clear();
    });

    it("discards an old view date after persisting a date while access is blocked (OVD-995)", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(createLiveOfferPartDetail(new Date().toISOString()));
      const { result, rerender, queryClient } = renderPartControllerHook();
      await waitFor(() => expect(result.current.rankedQuoteOptions.length).toBeGreaterThan(0));
      act(() => result.current.handleNeedByFilterChange("2000-01-01"));
      mockQuoteCollectionMode.state = "blocked";
      mockQuoteCollectionMode.automaticEnabled = false;
      rerender({ jobId: "job-1" });
      act(() => result.current.handleNeedByFilterChange("2030-02-02"));
      await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledWith(expect.objectContaining({ requestedByDate: "2030-02-02" })));
      mockQuoteCollectionMode.state = "unknown";
      mockQuoteCollectionMode.isLoading = true;
      rerender({ jobId: "job-1" });
      expect(result.current.quoteViewRequestedByDate).toBe("2030-02-02");
      queryClient.clear();
    });

    it("turns view only again when blocked access is refetched after a dispatch (OVD-991)", async () => {
      mockQuoteCollectionMode.automaticEnabled = false;
      mockQuoteCollectionMode.state = "blocked";
      api.fetchPartDetailByJobId.mockResolvedValue(createLiveOfferPartDetail(new Date().toISOString()));
      const { result, rerender, queryClient } = renderPartControllerHook();
      await waitFor(() => expect(result.current.rankedQuoteOptions.length).toBeGreaterThan(0));
      expect(result.current.needByFilterIsViewOnly).toBe(false);

      // The access check restarts: the hook reports "unknown" and loading until it settles.
      mockQuoteCollectionMode.state = "unknown";
      mockQuoteCollectionMode.isLoading = true;
      rerender({ jobId: "job-1" });
      expect(result.current.needByFilterIsViewOnly).toBe(true);
      act(() => result.current.handleNeedByFilterChange("2000-01-01"));
      expect(result.current.quoteViewRequestedByDate).toBe("2000-01-01");
      expect(api.updateClientPartRequest).not.toHaveBeenCalled();
      queryClient.clear();
    });
  });

  describe("single Quantity field (OVD-997)", () => {
    /** A saved request at the given quantities; a saved [1] is the case where a changed Qty used to be discarded. */
    function createSavedQuantitiesDetail(quantities: number[]) {
      const detail = createPartDetail();
      const [quantity] = quantities;
      return {
        ...detail,
        job: { ...detail.job, requested_quote_quantities: quantities },
        summary: { ...detail.summary, quantity, requestedQuoteQuantities: quantities },
        part: {
          ...detail.part,
          quantity,
          approvedRequirement: { ...detail.part.approvedRequirement, quantity, quote_quantities: quantities },
        },
      };
    }
    const createSavedQuantityOneDetail = () => createSavedQuantitiesDetail([1]);

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("is off by default: the controller offers no single Quantity state and saves the typed list as before", async () => {
      const { result } = renderPartControllerHook();
      await waitFor(() => expect(result.current.effectiveRequestDraft?.quantity).toBe(10));
      expect(result.current.singleQuantity).toBeUndefined();

      act(() => {
        result.current.setQuoteQuantityInput("10/25");
      });
      act(() => {
        result.current.handleSaveRequest();
      });

      await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledTimes(1));
      expect(api.updateClientPartRequest.mock.calls[0]?.[0]).toMatchObject({
        quantity: 10,
        requestedQuoteQuantities: [10, 25],
      });
    });

    it("approves the request details exactly as shown, including unsaved edits", async () => {
      const { result } = renderPartControllerHook();
      await waitFor(() => expect(result.current.effectiveRequestDraft?.quantity).toBe(10));
      act(() => result.current.handleDraftChange({ quantity: 7 }));
      await waitFor(() => expect(result.current.effectiveRequestDraft?.quantity).toBe(7));
      await act(async () => {
        await result.current.handleApplyQuoteRequestFix("save_request_details");
      });
      expect(api.updateClientPartRequest).toHaveBeenCalledTimes(1);
      expect(api.updateClientPartRequest.mock.calls[0]?.[0]).toMatchObject({ quantity: 7 });
    });

    it.each([
      ["1,000/2,000", [1000, 2000]], ["0,500/10", [500, 10]], ["10,25,50", [10, 25, 50]],
    ])("saves valid Quote quantities %j without truncation", async (text, quantities) => {
      const { result } = renderPartControllerHook();
      await waitFor(() => expect(result.current.effectiveRequestDraft?.quantity).toBe(10));
      act(() => result.current.setQuoteQuantityInput(text as string));
      act(() => result.current.handleSaveRequest());
      await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledTimes(1));
      expect(api.updateClientPartRequest.mock.calls[0]?.[0]).toMatchObject({
        requestedQuoteQuantities: quantities,
      });
    });

    it.each([
      "12.5", "250,500", "100,250,500", "1,000", "1,250 2,500", "1,250, 2,500",
      "2,500 7,500", "100,250 500", "1,500,25/50", "1,500, 2,500 / 5,000",
      "1,500,25", "25,1,500", "10,25,1,500", "2,500,10", "12,500,5", "10,25,500",
      "1000,250", "1234,567", "1,500,250", "1,500", "1,500, 25", "1,500 ,25",
      "10 1,250,", "10,25,500/50", "1234,567/50", "10/12.5", "12.5/25", "1,0", "x 40",
    ])("rejects Quote quantities %j without a save or success toast", async (text) => {
      const { result } = renderPartControllerHook();
      await waitFor(() => expect(result.current.effectiveRequestDraft?.quantity).toBe(10));
      act(() => result.current.setQuoteQuantityInput(text));
      await act(async () => result.current.handleSaveRequest());
      expect(api.updateClientPartRequest).not.toHaveBeenCalled();
      expect(toastMock.error).toHaveBeenCalled();
      expect(toastMock.success).not.toHaveBeenCalled();
    });

    it("saves [5] when only Quantity changed from a saved [1], for a participant the server scoped", async () => {
      vi.stubEnv("VITE_CONTROLLED_BETA_SINGLE_QUANTITY", "1");
      mockQuantityScope.status = "multiple_allowed";
      api.fetchPartDetailByJobId.mockResolvedValue(createSavedQuantityOneDetail());
      const { result } = renderPartControllerHook();
      await waitFor(() => expect(result.current.effectiveRequestDraft?.requestedQuoteQuantities).toEqual([1]));
      expect(result.current.singleQuantity).toEqual({ allowAboveOne: true, loading: false, unavailable: false });

      act(() => {
        result.current.handleDraftChange({ quantity: 5 });
      });
      act(() => {
        result.current.handleSaveRequest();
      });

      await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledTimes(1));
      expect(api.updateClientPartRequest.mock.calls[0]?.[0]).toMatchObject({
        jobId: "job-1",
        quantity: 5,
        requestedQuoteQuantities: [5],
      });
    });

    it("saves exactly one quantity even when several were saved, ignoring the hidden Quote quantities text", async () => {
      vi.stubEnv("VITE_CONTROLLED_BETA_SINGLE_QUANTITY", "1");
      mockQuantityScope.status = "multiple_allowed";
      const { result } = renderPartControllerHook();
      await waitFor(() => expect(result.current.effectiveRequestDraft?.quantity).toBe(10));
      act(() => {
        result.current.setQuoteQuantityInput("10/25/50");
      });

      act(() => {
        result.current.handleSaveRequest();
      });

      await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledTimes(1));
      expect(api.updateClientPartRequest.mock.calls[0]?.[0]).toMatchObject({
        quantity: 10,
        requestedQuoteQuantities: [10],
      });
    });

    it("fixes the saved quantity at 1 when the server did not scope a larger quantity", async () => {
      vi.stubEnv("VITE_CONTROLLED_BETA_SINGLE_QUANTITY", "1");
      mockQuantityScope.status = "single_only";
      const { result } = renderPartControllerHook();
      await waitFor(() => expect(result.current.effectiveRequestDraft?.quantity).toBe(10));
      expect(result.current.singleQuantity).toEqual({ allowAboveOne: false, loading: false, unavailable: false });

      act(() => {
        result.current.handleSaveRequest();
      });

      await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledTimes(1));
      expect(api.updateClientPartRequest.mock.calls[0]?.[0]).toMatchObject({
        quantity: 1,
        requestedQuoteQuantities: [1],
      });
    });

    it("keeps the saved quantities when the scope read is unavailable, instead of writing 1", async () => {
      vi.stubEnv("VITE_CONTROLLED_BETA_SINGLE_QUANTITY", "1");
      mockQuantityScope.status = "unavailable";
      api.fetchPartDetailByJobId.mockResolvedValue(createSavedQuantitiesDetail([25, 50]));
      const { result } = renderPartControllerHook();
      await waitFor(() => expect(result.current.effectiveRequestDraft?.requestedQuoteQuantities).toEqual([25, 50]));
      expect(result.current.singleQuantity).toEqual({ allowAboveOne: false, loading: false, unavailable: true });

      act(() => {
        result.current.handleSaveRequest();
      });

      await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledTimes(1));
      expect(api.updateClientPartRequest.mock.calls[0]?.[0]).toMatchObject({
        jobId: "job-1",
        quantity: 25,
        requestedQuoteQuantities: [25, 50],
      });
    });

    it("does not save while the server answer is pending, and never saves an unusable quantity", async () => {
      vi.stubEnv("VITE_CONTROLLED_BETA_SINGLE_QUANTITY", "1");
      mockQuantityScope.status = "loading";
      const { result, rerender } = renderPartControllerHook();
      await waitFor(() => expect(result.current.effectiveRequestDraft?.quantity).toBe(10));
      expect(result.current.singleQuantity).toEqual({ allowAboveOne: false, loading: true, unavailable: false });
      act(() => {
        result.current.handleSaveRequest();
      });

      mockQuantityScope.status = "multiple_allowed";
      rerender({ jobId: "job-1" });
      act(() => {
        result.current.handleDraftChange({ quantity: 0 });
      });
      act(() => {
        result.current.handleSaveRequest();
      });

      expect(api.updateClientPartRequest).not.toHaveBeenCalled();
    });
  });

  describe("published package selection precedence", () => {
    function publishedDetail() {
      const detail = createLiveOfferPartDetail(new Date().toISOString(), "offer-1");
      return {
        ...detail,
        publishedQuoteOptions: [{
          id: "option-A", package_id: "package-1", organization_id: "org-1",
          option_kind: "lowest_cost", label: "Lowest cost", requested_quantity: 10,
          published_price_usd: 402.5, lead_time_business_days: 7,
          source_vendor_quote_id: "quote-1", source_vendor_quote_offer_id: "offer-1",
          comparison_summary: null, markup_policy_version: "v1",
          created_at: new Date().toISOString(),
        }],
        publishedQuoteSelection: null,
      };
    }

    it("ignores the pre-publication pointer in the part controller", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(publishedDetail());
      const { result, queryClient } = renderPartControllerHook();
      await waitFor(() => expect(result.current.rankedQuoteOptions).toHaveLength(1));
      expect(result.current.selectedQuoteOption).toBeNull();
      expect(result.current.previousQuoteSelectionUnavailable).toBe(false);
      queryClient.clear();
    });

    it("disables Review order until a package choice is persisted", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(publishedDetail());
      renderWithClient("/parts/job-1");
      const button = await screen.findByRole("button", { name: "Review order" });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription("Choose a package option to continue");
      // OVD-1227: Review order is the header's primary action; its reason stays visible beside the comparison.
      const reason = screen.getByText("Choose a package option to continue");
      expect(reason).toBeVisible();
      expect(reason).toHaveAttribute("id", button.getAttribute("aria-describedby"));
      expect(lastQuoteDecisionPanelProps?.selectedOption).toBeNull();
      api.persistClientQuoteSelection.mockReturnValue(new Promise(() => {}));
      await act(async () => {
        const onSelect = lastQuoteDecisionPanelProps?.onSelect as (option: unknown) => void;
        onSelect(lastQuoteDecisionPanelProps?.firstOption);
      });
      expect(button).toBeDisabled();
    });
  });

  describe("when the stored quote selection is gone", () => {
    const missingSelectionDetail = () => createLiveOfferPartDetail(new Date().toISOString(), "offer-gone");

    it("selects no substitute at the controller level while options still exist", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(missingSelectionDetail());
      const { result, queryClient } = renderPartControllerHook();

      await waitFor(() => expect(result.current.rankedQuoteOptions.length).toBeGreaterThan(0));
      expect(result.current.rankedQuoteOptions.some((option) => option.eligible)).toBe(true);
      expect(result.current.selectedQuoteOption).toBeNull();
      expect(result.current.previousQuoteSelectionUnavailable).toBe(true);
      queryClient.clear();
    });

    it("invalidates the cached project comparison after replacing a missing choice in Parts", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(missingSelectionDetail());
      api.persistClientQuoteSelection.mockResolvedValueOnce("job-1");
      const { result, queryClient } = renderPartControllerHook();
      await waitFor(() => expect(result.current.rankedQuoteOptions.length).toBeGreaterThan(0));
      const key = ["client-quote-workspace", "buyer-scope", ["job-1", "job-2"]];
      queryClient.setQueryData(key, []);
      act(() => result.current.handleSelectQuoteOption(result.current.rankedQuoteOptions[0]));
      await waitFor(() => expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true));
      queryClient.clear();
    });

    it("never persists a selection when a preset or the sourcing toggle is applied", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(missingSelectionDetail());
      const { result, queryClient } = renderPartControllerHook();
      await waitFor(() => expect(result.current.rankedQuoteOptions.length).toBeGreaterThan(0));

      act(() => result.current.handlePresetSelection("cheapest_global"));
      act(() => result.current.handlePresetSelection("balanced_domestic"));

      expect(result.current.activePreset).toBe("balanced_domestic");
      expect(result.current.selectedQuoteOption).toBeNull();
      // TanStack Query runs mutationFn asynchronously, so let it flush before asserting nothing was persisted.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await waitFor(() => expect(result.current.activePreset).toBe("balanced_domestic"));
      expect(api.persistClientQuoteSelection).not.toHaveBeenCalled();
      expect(api.setJobSelectedVendorQuoteOffer).not.toHaveBeenCalled();
      queryClient.clear();
    });

    async function findReviewOrderButton(selectedOfferId: string) {
      api.fetchPartDetailByJobId.mockResolvedValue(createLiveOfferPartDetail(new Date().toISOString(), selectedOfferId));
      renderWithClient("/parts/job-1");
      await screen.findByText("Xometry · Standard");
      return screen.getByRole("button", { name: "Review order" });
    }

    it("keeps the Review order button disabled with an accessible reason until a quote is chosen", async () => {
      const button = await findReviewOrderButton("offer-gone");
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription("Choose a quote to continue");
    });

    it("passes an expired confirmed deadline to the panel as expired with its recorded date", async () => {
      mockUsePartDeadline.mockReturnValue({
        partId: "part-1",
        revision: null,
        recordedDate: "2026-01-15",
        activeDate: null,
        state: "expired",
      });
      await findReviewOrderButton("offer-1");
      expect(lastQuoteDecisionPanelProps?.deadline).toEqual({ date: "2026-01-15", state: "expired" });
      // The Need by input stays bound to the customer's filter, not the panel's view deadline.
      expect(screen.getByLabelText("Need by date")).toHaveValue("2026-04-15");
    });

    it("keeps a confirmed quote when a slower property reset read finishes last", async () => {
      const stamp = new Date().toISOString();
      const before = createLiveOfferPartDetail(stamp, null);
      const saved = createLiveOfferPartDetail(stamp, "offer-1");
      const resetRead = createDeferredPromise<typeof before>();
      let held = false;
      api.fetchPartDetailByJobId.mockResolvedValue(before);
      const { queryClient } = renderWithClient("/parts/job-1");
      await screen.findByText("Xometry · Standard");
      fireEvent.click(screen.getByRole("button", { name: "US-only sourcing" }));
      const review = screen.getByRole("button", { name: "Review order" });
      expect(review).toBeDisabled();
      api.resetClientPartPropertyOverrides.mockImplementationOnce(async () => {
        api.fetchPartDetailByJobId.mockImplementation(async () => {
          if (queryClient.isFetching({ queryKey: ["part-detail"] }) > 0) return before;
          held = true;
          return resetRead.promise;
        });
      });
      fireEvent.click(screen.getByRole("button", { name: "Reset description" }));
      await waitFor(() => expect(held).toBe(true));
      api.persistClientQuoteSelection.mockImplementationOnce(async () => {
        api.fetchPartDetailByJobId.mockResolvedValue(saved);
        return "job-1";
      });
      await act(async () => {
        const select = lastQuoteDecisionPanelProps?.onSelect as (option: unknown) => void;
        select(lastQuoteDecisionPanelProps?.firstOption);
      });
      await waitFor(() => expect(review).toBeEnabled());
      expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(1);
      await act(async () => resetRead.resolve(before));
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(review).toBeEnabled();
      expect(lastQuoteDecisionPanelProps?.selectedOption).toMatchObject({ persistedOfferId: "offer-1" });
    });

    it("holds review until the new selection has finished saving", async () => {
      const button = await findReviewOrderButton("offer-1");
      fireEvent.click(screen.getByRole("button", { name: "US-only sourcing" }));
      await waitFor(() => expect(button).toBeEnabled());
      let finish!: () => void;
      api.persistClientQuoteSelection.mockReturnValueOnce(new Promise<string>((resolve) => {
        finish = () => resolve("job-1");
      }));
      await act(async () => {
        const onSelect = lastQuoteDecisionPanelProps?.onSelect as (option: unknown) => void;
        onSelect(lastQuoteDecisionPanelProps?.firstOption);
      });
      await waitFor(() => expect(button).toHaveAccessibleDescription("Saving quote selection…"));
      expect(button).toBeDisabled();
      await act(async () => finish());
      await waitFor(() => expect(button).toBeEnabled());
    });

    it("rolls the selection back and keeps the error state when persisting a selection fails", async () => {
      const button = await findReviewOrderButton("offer-1");
      fireEvent.click(screen.getByRole("button", { name: "US-only sourcing" }));
      await waitFor(() => expect(button).toBeEnabled());
      const persistedKey = (lastQuoteDecisionPanelProps?.selectedOption as { key: string }).key;
      api.setJobSelectedVendorQuoteOffer.mockRejectedValue(new Error("boom"));
      api.persistClientQuoteSelection.mockRejectedValue(new Error("boom"));

      await act(async () => {
        (lastQuoteDecisionPanelProps?.onSelect as (option: unknown) => void)(null);
      });

      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("boom"));
      await waitFor(() => {
        expect((lastQuoteDecisionPanelProps?.selectedOption as { key: string } | null)?.key).toBe(persistedKey);
      });
      expect(screen.getByRole("button", { name: "Review order" })).toBeEnabled();
    });

    it("rolls back an optimistic selection to the persisted one when the persist mutation rejects", async () => {
      const button = await findReviewOrderButton("offer-gone");
      expect(button).toBeDisabled();
      api.persistClientQuoteSelection.mockRejectedValue(new Error("persist failed"));

      await act(async () => {
        const onSelect = lastQuoteDecisionPanelProps?.onSelect as (option: unknown) => void;
        onSelect(lastQuoteDecisionPanelProps?.firstOption);
      });

      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("persist failed"));
      await waitFor(() => expect(screen.getByRole("button", { name: "Review order" })).toBeDisabled());
      expect(lastQuoteDecisionPanelProps?.selectedOption).toBeNull();
    });

    it("wires the panel scope action while preserving every fetched option", async () => {
      const detail = createLiveOfferPartDetail(new Date().toISOString(), "offer-1");
      const quote = detail.part!.vendorQuotes[0];
      quote.offers = ["domestic", "foreign", "unknown"].map((origin, index) => ({
        ...quote.offers[0], id: `offer-${index + 1}`, offer_key: `origin-${origin}`, geographic_origin: origin,
      }));
      api.fetchPartDetailByJobId.mockResolvedValue(detail);
      renderWithClient("/parts/job-1");
      await screen.findByTestId("quote-decision-panel");
      expect(screen.getByRole("button", { name: "US-only sourcing" })).toBeInTheDocument();
      const count = lastQuoteDecisionPanelProps?.optionCount;
      expect(count).toBe(3);
      fireEvent.click(screen.getByRole("button", { name: "Show all sourcing" }));
      await waitFor(() => expect(lastQuoteDecisionPanelProps?.activePreset).toBe("balanced_global"));
      expect(lastQuoteDecisionPanelProps?.optionCount).toBe(count);
    });

    it("passes panel deadline counts and its effective date to the function bar", async () => {
      mockUsePartDeadline.mockReturnValue({ partId: "part-1", revision: null, recordedDate: "2026-01-15", activeDate: null, state: "expired" });
      await findReviewOrderButton("offer-1");
      expect(JSON.parse(screen.getByTestId("deadline-counts").textContent!)).toEqual({
        deadlineCounts: { on_time: 1, unconfirmed: 2, late: 3 }, viewDeadline: "2026-01-15",
      });
    });

    it("disables review for an unknown-origin saved selection until All sourcing is shown", async () => {
      const detail = createLiveOfferPartDetail(new Date().toISOString(), "offer-1");
      const offer = detail.part!.vendorQuotes[0].offers[0];
      // Geographic origin, not the supplier sourcing label, controls scope eligibility.
      Object.assign(offer, { geographic_origin: "unknown" });
      api.fetchPartDetailByJobId.mockResolvedValue(detail);
      renderWithClient("/parts/job-1");
      const button = await screen.findByRole("button", { name: "Review order" });
      expect(screen.getByRole("button", { name: "US-only sourcing" })).toBeInTheDocument();
      expect(lastQuoteDecisionPanelProps?.firstOption).toMatchObject({ geographicOrigin: "unknown" });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription("Switch to All sourcing to see your selected quote");
      expect(button).toHaveAttribute("title", "Switch to All sourcing to see your selected quote");
      fireEvent.click(screen.getByRole("button", { name: "US-only sourcing" }));
      await waitFor(() => expect(button).toBeEnabled());
      expect(button).not.toHaveAttribute("aria-describedby");
    });

    it("enables the Review order button when the stored selection is still current", async () => {
      const button = await findReviewOrderButton("offer-1");
      fireEvent.click(screen.getByRole("button", { name: "US-only sourcing" }));
      await waitFor(() => expect(button).toBeEnabled());
      expect(button).not.toHaveAttribute("aria-describedby");
    });
  });

  it.each([
    "confirmed", "missing", "previous receipt", "wrong package", "wrong option",
  ])("shows imported quotes without live labels and verifies the published receipt (%s)", async (scenario) => {
    const importedDetail =
      createPartDetail({
        summary: {
          ...createPartDetail().summary,
          selectedSupplier: null,
        },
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
            source_vendor_quote_id: "quote-imported-1",
            source_vendor_quote_offer_id: "offer-imported-1",
            markup_policy_version: "v1_markup_20",
            created_at: "2026-03-20T18:20:00Z",
          },
          {
            id: "published-option-imported-2",
            package_id: "published-package-imported-1",
            organization_id: "org-1",
            option_kind: "fastest_delivery",
            label: "Fastest Delivery",
            requested_quantity: 10,
            published_price_usd: 800.8,
            lead_time_business_days: 8,
            comparison_summary: "Fastest published option.",
            source_vendor_quote_id: "quote-imported-1",
            source_vendor_quote_offer_id: "offer-imported-1",
            markup_policy_version: "v1_markup_20",
            created_at: "2026-03-20T18:20:00Z",
          },
        ],
        part: {
          ...createPartDetail().part,
          vendorQuotes: [
            {
              id: "quote-imported-1",
              quote_run_id: "run-imported-1",
              part_id: "part-1",
              organization_id: "org-1",
              vendor: "fastdms",
              requested_quantity: 10,
              status: "official_quote_received",
              unit_price_usd: 58.392,
              total_price_usd: 583.92,
              lead_time_business_days: 12,
              quote_url: null,
              dfm_issues: [],
              notes: ["Imported from Quotes Spreadsheet.xlsx batch QB00001."],
              raw_payload: {
                importSource: {
                  batch: "QB00001",
                  workbookName: "Quotes Spreadsheet.xlsx",
                },
              },
              created_at: "2026-03-20T18:14:11Z",
              updated_at: "2026-03-20T18:14:11Z",
              offers: [
                {
                  id: "offer-imported-1",
                  vendor_quote_result_id: "quote-imported-1",
                  organization_id: "org-1",
                  offer_key: "fastdms-standard",
                  supplier: "FastDMS",
                  lane_label: "Standard",
                  sourcing: "USA",
                  geographic_origin: "domestic",
                  tier: "Standard",
                  quote_ref: "QB00001-1",
                  quote_date: "2026-03-02",
                  unit_price_usd: 58.392,
                  total_price_usd: 583.92,
                  lead_time_business_days: 12,
                  ship_receive_by: null,
                  due_date: null,
                  process: "CNC milling",
                  material: "6061-T6 aluminum",
                  finish: "Black anodize",
                  tightest_tolerance: "±.005\"",
                  tolerance_source: "Drawing",
                  thread_callouts: null,
                  thread_match_notes: null,
                  notes: null,
                  sort_rank: 0,
                  raw_payload: {},
                  created_at: "2026-03-20T18:14:11Z",
                  updated_at: "2026-03-20T18:14:11Z",
                },
              ],
              artifacts: [],
            },
          ],
        },
      });
    api.fetchPartDetailByJobId.mockResolvedValue(importedDetail);
    const receipt = {
      id: "selection-imported", organization_id: "org-1", selected_by: "user-1",
      package_id: "published-package-imported-1", option_id: "published-option-imported-2",
      note: null, created_at: "2026-03-20T18:25:00Z",
    };
    const confirmed = { ...importedDetail, publishedQuoteSelection: receipt };
    api.persistClientQuoteSelection.mockImplementationOnce(async () => {
      api.fetchPartDetailByJobId.mockResolvedValue({
        ...importedDetail,
        publishedQuoteSelection: scenario === "missing" ? null : {
          ...receipt,
          ...(scenario === "previous receipt" && { id: "older" }),
          ...(scenario === "wrong package" && { package_id: "other" }),
          ...(scenario === "wrong option" && { option_id: "published-option-imported-1" }),
        },
      });
      return receipt.id;
    });

    renderWithClient("/parts/job-1");

    await waitFor(() => {
      expect(screen.getAllByText("FastDMS · Standard")).toHaveLength(2);
    });

    expect(lastQuoteDecisionPanelProps).toMatchObject({
      optionCount: 2,
      totalPrices: [700.7, 800.8],
    });
    fireEvent.click(screen.getByRole("button", { name: "US-only sourcing" }));
    await waitFor(() => {
      expect(lastQuoteDecisionPanelProps?.activePreset).toBe("balanced_global");
    });
    // The sourcing toggle only filters and reorders; it must not persist a hidden winner.
    expect(api.persistClientQuoteSelection).not.toHaveBeenCalled();
    expect(api.setJobSelectedVendorQuoteOffer).not.toHaveBeenCalled();
    const readsBeforeSave = api.fetchPartDetailByJobId.mock.calls.length;
    await act(async () => {
      const onSelect = lastQuoteDecisionPanelProps?.onSelect as
        | ((option: unknown) => void)
        | undefined;
      onSelect?.(lastQuoteDecisionPanelProps?.lastOption);
    });
    await waitFor(() => {
      expect(api.persistClientQuoteSelection).toHaveBeenCalledWith({
        jobId: "job-1",
        target: {
          kind: "published_quote_option",
          packageId: "published-package-imported-1",
          optionId: "published-option-imported-2",
        },
      });
    });
    await waitFor(() => expect(api.fetchPartDetailByJobId.mock.calls.length).toBeGreaterThan(readsBeforeSave));
    if (scenario === "confirmed") {
      await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Selected quote updated."));
    } else {
      const refresh = await screen.findByRole("button", { name: "Refresh to verify the saved quote." });
      expect(toastMock.success).not.toHaveBeenCalledWith("Selected quote updated.");
      expect(lastQuoteDecisionPanelProps?.selectedOption).toBeNull();
      api.fetchPartDetailByJobId.mockResolvedValue(confirmed);
      fireEvent.click(refresh);
      await waitFor(() => expect(refresh).not.toBeInTheDocument());
      expect(api.persistClientQuoteSelection).toHaveBeenCalledTimes(1);
    }
    await waitFor(() => expect(lastQuoteDecisionPanelProps?.selectedOption).toMatchObject({
      key: "published:published-option-imported-2",
      selectionTarget: {
        kind: "published_quote_option",
        optionId: "published-option-imported-2",
      },
    }));
    expect(lastQuoteDecisionPanelProps?.activePreset).toBe("balanced_global");
    expect(api.setJobSelectedVendorQuoteOffer).not.toHaveBeenCalledWith(
      "job-1",
      "offer-imported-1",
    );

    // OVD-571: table order is Cheapest/Fastest on the comparison table; no preset button auto-selects a winner.
    expect(screen.queryByRole("button", { name: "Cheap" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Balanced" })).not.toBeInTheDocument();
    expect(screen.queryByText("Live offers available")).not.toBeInTheDocument();
  });

  it("fails closed when clearing a package-scoped published selection", async () => {
    api.fetchPartDetailByJobId.mockResolvedValueOnce(
      createPartDetail({
        publishedQuoteSelection: {
          id: "selection-published-1",
          package_id: "published-package-1",
          option_id: "published-option-1",
          organization_id: "org-1",
          selected_by: "user-1",
          note: null,
          created_at: "2026-03-20T18:25:00Z",
        },
      }),
    );

    renderWithClient("/parts/job-1");

    fireEvent.click(await screen.findByRole("button", { name: "Clear quote selection" }));

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        "Published quote selections cannot be cleared. Select another quote to replace it.",
      );
    });
    expect(api.persistClientQuoteSelection).not.toHaveBeenCalled();
    expect(api.setJobSelectedVendorQuoteOffer).not.toHaveBeenCalledWith("job-1", null);
  });

  it("canonicalizes legacy part-id routes onto the owning job route", async () => {
    api.resolveClientPartDetailRoute.mockResolvedValueOnce({
      routeId: "part-1",
      jobId: "job-1",
      source: "part",
    });

    const { queryClient } = renderWithClient("/parts/part-1");

    await waitFor(() => {
      expect(screen.getByTestId("location-path")).toHaveTextContent("/parts/job-1");
    });

    expect(api.fetchPartDetailByJobId).toHaveBeenCalledWith("job-1");
    const accessScope = createWorkspaceAccessScope({
      userId: "user-1",
      organizationId: "org-1",
      role: "client",
    });
    expect(
      queryClient.getQueryState(["part-detail", "part-1", accessScope]),
    ).toBeUndefined();
    expect(
      queryClient.getQueryData(["part-detail", "job-1", accessScope]),
    ).toEqual(createPartDetail());
  });

  it("uses the global client shell without project-tree prefetch", async () => {
    api.isProjectCollaborationSchemaUnavailable.mockReturnValue(true);

    renderWithClient("/parts/job-1");

    await waitFor(() => {
      expect(screen.getByTestId("client-shell")).toBeInTheDocument();
    });

    expect(prefetchProjectPage).not.toHaveBeenCalled();
  });

  it("invalidates shared and part-specific queries when saving request details", async () => {
    const { queryClient } = await renderClientPartOnTab("Request");
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    expect(screen.getByRole("button", { name: "Save Request" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save Request" }));

    await waitFor(() => {
      expect(api.updateClientPartRequest).toHaveBeenCalled();
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["client-jobs"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["client-part-summaries"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["part-detail"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["part-detail", "job-1"] });
  });

  it("keeps membership refetches ordered while request details are saved", async () => {
    const deferredMemberships = createDeferredPromise<Array<{ job_id: string; project_id: string }>>();
    let accessibleJobsFetchCount = 0;
    let projectMembershipFetchCount = 0;

    api.fetchAccessibleProjects.mockResolvedValue([
      {
        project: {
          id: "project-1",
          organization_id: "org-1",
          name: "Bracket Project",
          created_at: "2026-03-01T00:00:00Z",
          updated_at: "2026-03-05T00:00:00Z",
        },
        partCount: 1,
        inviteCount: 0,
        currentUserRole: "owner",
      },
    ]);
    api.fetchAccessibleJobs.mockImplementation(async () => {
      accessibleJobsFetchCount += 1;

      if (accessibleJobsFetchCount === 1) {
        return [
          {
            id: "job-1",
            organization_id: "org-1",
            project_id: null,
            created_by: "user-1",
            title: "Bracket",
            description: null,
            status: "ready_to_quote",
            source: "client_home",
            active_pricing_policy_id: null,
            selected_vendor_quote_offer_id: null,
            tags: [],
            requested_service_kinds: ["manufacturing_quote"],
            primary_service_kind: "manufacturing_quote",
            service_notes: null,
            requested_quote_quantities: [10],
            requested_by_date: "2026-04-15",
            archived_at: null,
            created_at: "2026-03-01T00:00:00Z",
            updated_at: "2026-03-01T00:00:00Z",
          },
        ];
      }

      return [
        {
          id: "job-1",
          organization_id: "org-1",
          project_id: null,
          created_by: "user-1",
          title: "Bracket",
          description: null,
          status: "ready_to_quote",
          source: "client_home",
          active_pricing_policy_id: null,
          selected_vendor_quote_offer_id: null,
          tags: [],
          requested_service_kinds: ["manufacturing_quote"],
          primary_service_kind: "manufacturing_quote",
          service_notes: null,
          requested_quote_quantities: [10],
          requested_by_date: "2026-04-15",
          archived_at: null,
          created_at: "2026-03-01T00:00:00Z",
          updated_at: "2026-03-01T00:00:00Z",
        },
        {
          id: "job-2",
          organization_id: "org-1",
          project_id: null,
          created_by: "user-1",
          title: "Plate",
          description: null,
          status: "ready_to_quote",
          source: "client_home",
          active_pricing_policy_id: null,
          selected_vendor_quote_offer_id: null,
          tags: [],
          requested_service_kinds: ["manufacturing_quote"],
          primary_service_kind: "manufacturing_quote",
          service_notes: null,
          requested_quote_quantities: [5],
          requested_by_date: "2026-04-15",
          archived_at: null,
          created_at: "2026-03-02T00:00:00Z",
          updated_at: "2026-03-02T00:00:00Z",
        },
      ];
    });
    api.fetchProjectJobMembershipsByJobIds.mockImplementation(async (jobIds: string[]) => {
      projectMembershipFetchCount += 1;

      if (projectMembershipFetchCount === 1) {
        return [{ job_id: "job-1", project_id: "project-1" }];
      }

      expect(jobIds).toEqual(["job-1", "job-2"]);
      return deferredMemberships.promise;
    });

    const { queryClient } = await renderClientPartOnTab("Request");

    fireEvent.click(screen.getByRole("button", { name: "Save Request" }));

    await waitFor(() => {
      expect(api.updateClientPartRequest).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(api.fetchProjectJobMembershipsByJobIds).toHaveBeenCalledWith(["job-1", "job-2"]);
    });

    const pendingMembershipQuery = queryClient
      .getQueryCache()
      .findAll({ queryKey: ["client-project-job-memberships"] })
      .find((query) => {
        const jobIds = query.queryKey.at(-1);
        return Array.isArray(jobIds) && jobIds.includes("job-2");
      });
    expect(pendingMembershipQuery?.state.fetchStatus).toBe("fetching");

    const resolvedMemberships = [
      { job_id: "job-1", project_id: "project-1" },
      { job_id: "job-2", project_id: "project-1" },
    ];
    deferredMemberships.resolve(resolvedMemberships);

    await waitFor(() => {
      expect(queryClient.getQueryData(pendingMembershipQuery!.queryKey)).toEqual(resolvedMemberships);
    });
  });

  it("confirms through the generic Fictiv RPCs when the deployment targets Fictiv (OVD-673)", async () => {
    vi.stubEnv("VITE_LIVE_DISPATCH_PROVIDER", "fictiv");
    try {
      const xometryScope = createXometryDispatchScope();
      api.getProviderDispatchScope.mockResolvedValue({
        ...xometryScope,
        provider: "fictiv",
        envelopeRevision: "fictiv-quote-envelope.v1",
        scope: { ...xometryScope.scope, vendor: "fictiv" },
      });
      api.requestProviderDispatch.mockResolvedValue({
        accepted: true,
        created: true,
        deduplicated: false,
        permitId: "permit-1",
        quoteRequestId: "request-1",
        quoteRunId: "run-1",
        scopeFingerprint: "a".repeat(64),
        status: "queued",
      });
      api.fetchPartDetailByJobId.mockResolvedValue(createDispatchReadyPartDetail(["fictiv"]));

      renderWithClient("/parts/job-1");

      fireEvent.click(await findRequestQuoteButton());
      fireEvent.click(await screen.findByRole("button", { name: "Inches" }));
      const confirm = await screen.findByRole("button", { name: "Send quote request" });
      for (const checkbox of await screen.findAllByRole("checkbox")) fireEvent.click(checkbox);
      fireEvent.click(confirm);

      await waitFor(() => {
        expect(api.requestProviderDispatch).toHaveBeenCalledWith({
          jobId: "job-1",
          provider: "fictiv",
          declaredModelUnits: "inch",
          expectedScopeFingerprint: "a".repeat(64),
          noticeRevision: "founding-beta-2026-08-15",
          expectedEnvelopeRevision: "fictiv-quote-envelope.v1",
          approvalReference: expect.any(String),
        });
      });
      expect(api.getProviderDispatchScope).toHaveBeenCalledWith("job-1", "fictiv", "inch");
      expect(api.getXometryBetaDispatchScope).not.toHaveBeenCalled();
      expect(api.requestXometryBetaDispatch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  /**
   * The server's Xometry provider set rule (OVD-762 draft): without a fan out
   * marker Xometry must be the only enabled provider; with one, the marker
   * must name Xometry and another provider, all of them enabled. The blanket
   * successful scope mock used to hide this rule from the fan out tests.
   */
  function xometryProviderSetRefusal(enabledVendors: string[], marker: readonly string[] | null | undefined) {
    if (!marker) {
      return enabledVendors.length === 1 && enabledVendors[0] === "xometry"
        ? null
        : "xometry_beta_exact_provider_set_required";
    }
    if (!marker.includes("xometry") || marker.length < 2 || new Set(marker).size !== marker.length) {
      return "xometry_beta_fanout_marker_invalid";
    }
    return marker.every((vendor) => enabledVendors.includes(vendor)) ? null : "xometry_beta_exact_provider_set_required";
  }

  function mockFanoutVendors(vendors: string[]) {
    api.fetchJobVendorPreferenceContext.mockResolvedValue({
      availableVendors: vendors,
      projectVendorPreferences: { includedVendors: [], excludedVendors: [] },
      jobVendorPreferences: { includedVendors: vendors, excludedVendors: [] },
    });
    api.getXometryBetaDispatchScope.mockImplementation(
      async (_jobId: string, _units: string, marker?: readonly string[] | null) => {
        const refusal = xometryProviderSetRefusal(vendors, marker);
        if (refusal) throw { message: refusal, code: "P0001" };
        return createXometryDispatchScope();
      },
    );
  }

  /** Accepts a Xometry request only when it passes the same server rule. */
  function mockXometryRequestServerRule(vendors: string[]) {
    api.requestXometryBetaDispatch.mockImplementation(
      async (input: { fanout?: { vendors: readonly string[] } | null }) => {
        const refusal = xometryProviderSetRefusal(vendors, input.fanout?.vendors);
        if (refusal) throw { message: refusal, code: "P0001" };
        return {
          accepted: true,
          created: true,
          deduplicated: false,
          permitId: "permit-xometry",
          quoteRequestId: "request-xometry",
          quoteRunId: "run-xometry",
          scopeFingerprint: "a".repeat(64),
          status: "queued",
        };
      },
    );
  }

  async function confirmXometryDialog() {
    fireEvent.click(await findRequestQuoteButton());
    fireEvent.click(await screen.findByRole("button", { name: "Inches" }));
    const confirm = await screen.findByRole("button", { name: "Send quote request" });
    for (const checkbox of await screen.findAllByRole("checkbox")) fireEvent.click(checkbox);
    fireEvent.click(confirm);
  }

  it("keeps the single provider flow when the fan out flag is off", async () => {
    mockFanoutVendors(["xometry"]);
    mockXometryRequestServerRule(["xometry"]);
    api.fetchPartDetailByJobId.mockResolvedValue(createDispatchReadyPartDetail(["xometry"]));

    renderWithClient("/parts/job-1");
    await confirmXometryDialog();

    await waitFor(() => expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(1));
    expect(api.getXometryBetaDispatchScope).toHaveBeenCalledWith("job-1", "inch", null);
    expect(api.requestXometryBetaDispatch.mock.calls[0][0].fanout).toBeNull();
    expect(screen.queryByText("Providers for this request")).not.toBeInTheDocument();
    expect(api.getProviderFanoutGuards).not.toHaveBeenCalled();
    expect(api.getProviderDispatchScope).not.toHaveBeenCalled();
    expect(api.requestProviderDispatch).not.toHaveBeenCalled();
  });

  it("with the flag off asks for the exact Xometry scope, which the server refuses beside other providers", async () => {
    mockFanoutVendors(["xometry", "fictiv", "sendcutsend"]);
    api.fetchPartDetailByJobId.mockResolvedValue(createDispatchReadyPartDetail(["xometry", "fictiv", "sendcutsend"]));

    renderWithClient("/parts/job-1");
    fireEvent.click(await findRequestQuoteButton());
    fireEvent.click(await screen.findByRole("button", { name: "Inches" }));

    await waitFor(() => expect(api.getXometryBetaDispatchScope).toHaveBeenCalledWith("job-1", "inch", null));
    await expect(api.getXometryBetaDispatchScope.mock.results[0].value).rejects.toMatchObject({
      message: "xometry_beta_exact_provider_set_required",
    });
    expect(api.requestXometryBetaDispatch).not.toHaveBeenCalled();
    expect(api.getProviderFanoutGuards).not.toHaveBeenCalled();
    expect(api.requestProviderDispatch).not.toHaveBeenCalled();
  });

  it("fans one confirmation out to every applicable provider when the flag is on", async () => {
    vi.stubEnv("VITE_MULTI_PROVIDER_FANOUT", "true");
    try {
      mockFanoutVendors(["xometry", "fictiv", "protolabs", "sendcutsend", "rapiddirect", "geomiq"]);
      api.getProviderFanoutGuards.mockResolvedValue({
        killSwitchedProviders: ["protolabs"],
        exportDeclaration: "not_clean",
        providersAtDailyCap: [],
        quoteRequestBudget: null,
      });
      const xometryScope = createXometryDispatchScope();
      api.getProviderDispatchScope.mockResolvedValue({
        ...xometryScope,
        provider: "fictiv",
        envelopeRevision: "fictiv-quote-envelope.v1",
        scope: { ...xometryScope.scope, vendor: "fictiv" },
      });
      api.requestXometryBetaDispatch.mockRejectedValue({ message: "xometry_beta_rollout_disabled", code: "P0001" });
      api.requestProviderDispatch.mockResolvedValue({
        accepted: true,
        created: true,
        deduplicated: false,
        permitId: "permit-2",
        quoteRequestId: "request-2",
        quoteRunId: "run-2",
        scopeFingerprint: "a".repeat(64),
        status: "queued",
      });
      api.fetchPartDetailByJobId.mockResolvedValue(
        createDispatchReadyPartDetail(["xometry", "fictiv", "protolabs", "sendcutsend", "rapiddirect", "geomiq"]),
      );

      renderWithClient("/parts/job-1");
      fireEvent.click(await findRequestQuoteButton());
      fireEvent.click(await screen.findByRole("button", { name: "Inches" }));

      const sent = await screen.findByRole("list", { name: "Providers sent" });
      expect(within(sent).getByText("Xometry")).toBeInTheDocument();
      expect(within(sent).getByText("Fictiv")).toBeInTheDocument();
      const skipped = screen.getByRole("list", { name: "Providers skipped" });
      expect(within(skipped).getByText("Protolabs").parentElement).toHaveTextContent("Switched off");
      expect(within(skipped).getByText("SendCutSend").parentElement).toHaveTextContent("process");
      expect(within(skipped).getByText("RapidDirect").parentElement).toHaveTextContent("export declaration");
      expect(within(skipped).getByText("Geomiq").parentElement).toHaveTextContent("Not offered");
      expect(
        screen.getByRole("checkbox", {
          name: "I can share these files with these suppliers, they aren't export-controlled, and this is a quote request only.",
        }),
      ).toBeInTheDocument();

      for (const checkbox of await screen.findAllByRole("checkbox")) fireEvent.click(checkbox);
      fireEvent.click(screen.getByRole("button", { name: "Send quote request" }));

      // Xometry is denied for a reason other than a changed package, so Fictiv
      // is still sent with its own scope and a reference derived from the
      // customer's confirmation.
      await waitFor(() => {
        expect(api.requestProviderDispatch).toHaveBeenCalledWith({
          jobId: "job-1",
          provider: "fictiv",
          declaredModelUnits: "inch",
          expectedScopeFingerprint: "a".repeat(64),
          noticeRevision: "founding-beta-2026-08-15",
          expectedEnvelopeRevision: "fictiv-quote-envelope.v1",
          approvalReference: expect.any(String),
        });
      });
      const confirmationReference = api.requestXometryBetaDispatch.mock.calls[0][0].approvalReference;
      expect(api.requestProviderDispatch.mock.calls[0][0].approvalReference).toBe(
        await deriveFanoutApprovalReference(confirmationReference, "fictiv"),
      );
      // The Xometry primary reads and requests its scope with the fan out
      // marker; the request names exactly the providers this confirmation reaches.
      expect(api.getXometryBetaDispatchScope).toHaveBeenCalledWith("job-1", "inch", [
        "fictiv",
        "geomiq",
        "protolabs",
        "rapiddirect",
        "sendcutsend",
        "xometry",
      ]);
      expect(api.requestXometryBetaDispatch.mock.calls[0][0].fanout).toEqual({
        confirmationReference,
        vendors: ["fictiv", "xometry"],
      });
      expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(1);
      expect(api.getProviderDispatchScope).toHaveBeenCalledTimes(1);
      await waitFor(() => {
        expect(sent.querySelector('[data-provider="fictiv"]')).toHaveAttribute("data-status", "queued");
      });
      expect(sent.querySelector('[data-provider="xometry"]')).toHaveAttribute("data-status", "denied");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("lets Xometry join as an extra when Fictiv is the primary", async () => {
    vi.stubEnv("VITE_MULTI_PROVIDER_FANOUT", "true");
    vi.stubEnv("VITE_LIVE_DISPATCH_PROVIDER", "fictiv");
    try {
      mockFanoutVendors(["xometry", "fictiv"]);
      mockXometryRequestServerRule(["xometry", "fictiv"]);
      api.getProviderFanoutGuards.mockResolvedValue({
        killSwitchedProviders: [],
        exportDeclaration: "clean",
        providersAtDailyCap: [],
        quoteRequestBudget: null,
      });
      const xometryScope = createXometryDispatchScope();
      api.getProviderDispatchScope.mockResolvedValue({
        ...xometryScope,
        provider: "fictiv",
        envelopeRevision: "fictiv-quote-envelope.v1",
        scope: { ...xometryScope.scope, vendor: "fictiv" },
      });
      api.requestProviderDispatch.mockResolvedValue({
        accepted: true,
        created: true,
        deduplicated: false,
        permitId: "permit-fictiv",
        quoteRequestId: "request-fictiv",
        quoteRunId: "run-fictiv",
        scopeFingerprint: "a".repeat(64),
        status: "queued",
      });
      api.fetchPartDetailByJobId.mockResolvedValue(createDispatchReadyPartDetail(["xometry", "fictiv"]));

      renderWithClient("/parts/job-1");
      fireEvent.click(await findRequestQuoteButton());
      fireEvent.click(await screen.findByRole("button", { name: "Inches" }));
      const sent = await screen.findByRole("list", { name: "Providers sent" });
      for (const checkbox of await screen.findAllByRole("checkbox")) fireEvent.click(checkbox);
      fireEvent.click(screen.getByRole("button", { name: "Send quote request" }));

      await waitFor(() => expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(1));
      const confirmationReference = api.requestProviderDispatch.mock.calls[0][0].approvalReference;
      expect(api.getXometryBetaDispatchScope).toHaveBeenCalledWith("job-1", "inch", ["fictiv", "xometry"]);
      expect(api.requestXometryBetaDispatch).toHaveBeenCalledWith({
        jobId: "job-1",
        declaredModelUnits: "inch",
        expectedScopeFingerprint: "a".repeat(64),
        policyRevision: "founding-beta-2026-08-15",
        approvalReference: await deriveFanoutApprovalReference(confirmationReference, "xometry"),
        fanout: { confirmationReference, vendors: ["fictiv", "xometry"] },
      });
      await waitFor(() => {
        expect(sent.querySelector('[data-provider="xometry"]')).toHaveAttribute("data-status", "queued");
      });
      expect(sent.querySelector('[data-provider="fictiv"]')).toHaveAttribute("data-status", "queued");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses locally when the plan leaves Xometry alone beside another enabled provider", async () => {
    vi.stubEnv("VITE_MULTI_PROVIDER_FANOUT", "true");
    try {
      mockFanoutVendors(["xometry", "fictiv"]);
      mockXometryRequestServerRule(["xometry", "fictiv"]);
      api.getProviderFanoutGuards.mockResolvedValue({
        killSwitchedProviders: ["fictiv"],
        exportDeclaration: "clean",
        providersAtDailyCap: [],
        quoteRequestBudget: null,
      });
      api.fetchPartDetailByJobId.mockResolvedValue(createDispatchReadyPartDetail(["xometry", "fictiv"]));

      renderWithClient("/parts/job-1");
      await confirmXometryDialog();

      await waitFor(() => {
        expect(toastMock.error).toHaveBeenCalledWith(
          "Xometry can take this request only together with another provider right now.",
        );
      });
      expect(api.requestXometryBetaDispatch).not.toHaveBeenCalled();
      expect(api.requestProviderDispatch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("replays an uncertain Xometry fan out request with its original marker after fan out turns off", async () => {
    vi.stubEnv("VITE_MULTI_PROVIDER_FANOUT", "true");
    try {
      mockFanoutVendors(["xometry", "fictiv"]);
      api.getProviderFanoutGuards.mockResolvedValue({
        killSwitchedProviders: [],
        exportDeclaration: "clean",
        providersAtDailyCap: [],
        quoteRequestBudget: null,
      });
      const xometryScope = createXometryDispatchScope();
      api.getProviderDispatchScope.mockResolvedValue({
        ...xometryScope,
        provider: "fictiv",
        envelopeRevision: "fictiv-quote-envelope.v1",
        scope: { ...xometryScope.scope, vendor: "fictiv" },
      });
      api.requestXometryBetaDispatch.mockRejectedValueOnce(new Error("Request failed"));
      api.fetchPartDetailByJobId.mockResolvedValue(createDispatchReadyPartDetail(["xometry", "fictiv"]));

      const { queryClient } = renderWithClient("/parts/job-1");
      await confirmXometryDialog();

      expect(await screen.findByText(/could not confirm whether the request was queued/i)).toBeInTheDocument();
      const attemptedInput = { ...api.requestXometryBetaDispatch.mock.calls[0][0] };
      expect(attemptedInput.fanout).toEqual({
        confirmationReference: attemptedInput.approvalReference,
        vendors: ["fictiv", "xometry"],
      });

      // Automatic collection turns off, which also turns fan out off.
      mockQuoteCollectionMode.automaticEnabled = false;
      mockQuoteCollectionMode.state = "unknown";
      await act(async () => { await queryClient.invalidateQueries({ queryKey: ["job-vendor-preferences"] }); });
      fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
      fireEvent.click(await screen.findByRole("button", { name: "Check previous quote request" }));
      expect(screen.getByRole("dialog")).not.toHaveTextContent(/quote requests aren't turned on for your organization/i);
      mockXometryRequestServerRule(["xometry", "fictiv"]);
      await waitFor(() => expect(screen.getByRole("button", { name: "Send quote request" })).toBeEnabled());
      fireEvent.click(screen.getByRole("button", { name: "Send quote request" }));

      await waitFor(() => expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(2));
      expect(api.requestXometryBetaDispatch.mock.calls[1][0]).toEqual(attemptedInput);
      expect(await screen.findByText("Quote request queued")).toBeInTheDocument();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sends no extra provider when the primary is refused because the package changed", async () => {
    vi.stubEnv("VITE_MULTI_PROVIDER_FANOUT", "true");
    try {
      mockFanoutVendors(["xometry", "fictiv"]);
      api.getProviderFanoutGuards.mockResolvedValue({
        killSwitchedProviders: [],
        exportDeclaration: "clean",
        providersAtDailyCap: [],
        quoteRequestBudget: null,
      });
      // A second tab edited the requirement after this dialog loaded it.
      api.requestXometryBetaDispatch.mockRejectedValue({ message: "xometry_beta_scope_changed", code: "P0001" });
      api.fetchPartDetailByJobId.mockResolvedValue(createDispatchReadyPartDetail(["xometry", "fictiv"]));

      renderWithClient("/parts/job-1");
      fireEvent.click(await findRequestQuoteButton());
      fireEvent.click(await screen.findByRole("button", { name: "Inches" }));
      const sent = await screen.findByRole("list", { name: "Providers sent" });
      for (const checkbox of await screen.findAllByRole("checkbox")) fireEvent.click(checkbox);
      fireEvent.click(screen.getByRole("button", { name: "Send quote request" }));

      await waitFor(() => {
        expect(sent.querySelector('[data-provider="fictiv"]')).toHaveAttribute("data-status", "denied");
      });
      expect(sent.querySelector('[data-provider="fictiv"]')).toHaveTextContent("changed after you reviewed it");
      expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(1);
      expect(api.getProviderDispatchScope).not.toHaveBeenCalled();
      expect(api.requestProviderDispatch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shows which extras the per user quote request limit would refuse", async () => {
    vi.stubEnv("VITE_MULTI_PROVIDER_FANOUT", "true");
    try {
      mockFanoutVendors(["xometry", "fictiv", "protolabs"]);
      api.getProviderFanoutGuards.mockResolvedValue({
        killSwitchedProviders: [],
        exportDeclaration: "clean",
        providersAtDailyCap: [],
        quoteRequestBudget: {
          userWindowMinutes: 60,
          userMaxRequestsPerWindow: 5,
          userRequestsRemaining: 2,
          orgPendingCostCeilingUsd: 500,
          costPerLaneUsd: 75,
          orgPendingCostHeadroomUsd: 500,
        },
      });
      api.fetchPartDetailByJobId.mockResolvedValue(createDispatchReadyPartDetail(["xometry", "fictiv", "protolabs"]));

      renderWithClient("/parts/job-1");
      fireEvent.click(await findRequestQuoteButton());
      fireEvent.click(await screen.findByRole("button", { name: "Inches" }));

      const sent = await screen.findByRole("list", { name: "Providers sent" });
      expect(within(sent).getByText("Xometry")).toBeInTheDocument();
      expect(within(sent).getByText("Fictiv")).toBeInTheDocument();
      const skipped = screen.getByRole("list", { name: "Providers skipped" });
      expect(within(skipped).getByText("Protolabs").parentElement).toHaveTextContent(
        "You can send 5 quote requests every 60 minutes",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("lets an eligible Free customer confirm their own request without changing commercial status", async () => {
    mockQuoteCollectionMode.plan = "free";
    mockQuoteCollectionMode.hasAutomaticEntitlement = false;
    api.fetchPartDetailByJobId.mockResolvedValue(createDispatchReadyPartDetail(["xometry"]));

    renderWithClient("/parts/job-1");

    const requestButton = await findRequestQuoteButton();
    fireEvent.click(requestButton);
    fireEvent.click(await screen.findByRole("button", { name: "Inches" }));
    expect(api.requestXometryBetaDispatch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send quote request" })).toBeDisabled();
    for (const checkbox of await screen.findAllByRole("checkbox")) fireEvent.click(checkbox);
    expect(api.requestXometryBetaDispatch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send quote request" }));
    expect(mockQuoteCollectionMode.plan).toBe("free");
    expect(mockQuoteCollectionMode.hasAutomaticEntitlement).toBe(false);

    await waitFor(() => {
      expect(api.requestXometryBetaDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          jobId: "job-1",
          declaredModelUnits: "inch",
          expectedScopeFingerprint: "a".repeat(64),
          policyRevision: "founding-beta-2026-08-15",
        }),
      );
      expect(api.requestQuote).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["xometry_beta_scope_changed", "The request was refused. Check this part's quote requests before trying again."],
    ["free_allowance_unavailable", "The request was refused. Check this part's quote requests before trying again."],
    ["xometry_beta_job_busy", "This part is being updated in another session. Try again in a moment."],
  ])("fails closed and refreshes scope when dispatch is denied: %s", async (reason, expectedToast) => {
    api.requestXometryBetaDispatch.mockRejectedValue(new Error(reason));
    mockQuoteCollectionMode.refresh.mockImplementation(async () => {
      mockQuoteCollectionMode.automaticEnabled = false;
    });

    api.fetchPartDetailByJobId.mockResolvedValue(createDispatchReadyPartDetail(["xometry"]));

    renderWithClient("/parts/job-1");

    await clickRequestQuoteButton();

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(expectedToast);
    });
    await screen.findByText(/request was refused/i);
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^quote this part$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check previous quote request" })).not.toBeInTheDocument();
    expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(1);
    expect(api.requestQuote).not.toHaveBeenCalled();
  });

  it.each(["stable", "blocked_after", "blocked_during", "scope_changed", "actor_changed", "actor_changed_after", "unverified_after"])("preserves only same-actor uncertain replay through close and reopen: %s", async (scenario) => {
    const deferred = createDeferredPromise<{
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
    }>();
    void deferred.promise.catch(() => undefined);

    api.fetchPartDetailByJobId.mockResolvedValue(createDispatchReadyPartDetail(["xometry"]));
    api.requestXometryBetaDispatch.mockReturnValue(deferred.promise);

    const { queryClient } = renderWithClient("/parts/job-1");

    const button = await findRequestQuoteButton();

    expect(button).toBeEnabled();

    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("button", { name: "Inches" }));
    for (const checkbox of await screen.findAllByRole("checkbox")) {
      fireEvent.click(checkbox);
    }
    const sendButton = await screen.findByRole("button", { name: "Send quote request" });
    fireEvent.click(sendButton);
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(sendButton).toBeDisabled();
    });
    expect(screen.queryByText("Check previous quote request")).not.toBeInTheDocument();

    if (scenario === "blocked_during" || scenario === "actor_changed") {
      mockQuoteCollectionMode.automaticEnabled = false;
      if (scenario === "actor_changed") {
        const previous = mockUseAppSession.mock.results[mockUseAppSession.mock.results.length - 1].value;
        mockUseAppSession.mockReturnValue({ ...previous, user: { ...previous.user, id: "user-2" } });
      }
      await act(async () => { await queryClient.invalidateQueries({ queryKey: ["job-vendor-preferences"] }); });
    }
    await act(async () => { deferred.reject(new Error("Request failed")); });
    if (scenario === "actor_changed") {
      await waitFor(() => expect(screen.getByRole("button", { name: "Send quote request" })).toBeDisabled());
      expect(screen.queryByText(/could not confirm whether the request was queued/i)).not.toBeInTheDocument();
      expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
      expect(screen.queryByRole("button", { name: "Check previous quote request" })).not.toBeInTheDocument();
      return;
    }

    expect(await screen.findByText(/could not confirm whether the request was queued/i)).toBeInTheDocument();
    expect(screen.queryByText(/queued for worker processing/i)).not.toBeInTheDocument();
    expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(1);
    const attemptedInput = { ...api.requestXometryBetaDispatch.mock.calls[0][0] };
    const approval = attemptedInput.approvalReference;
    if (scenario === "actor_changed_after" || scenario === "unverified_after") {
      const previous = mockUseAppSession.mock.results[mockUseAppSession.mock.results.length - 1].value;
      mockUseAppSession.mockReturnValue({
        ...previous,
        ...(scenario === "actor_changed_after"
          ? { user: { ...previous.user, id: "user-2" } }
          : { isVerifiedAuth: false }),
      });
      await act(async () => { await queryClient.invalidateQueries({ queryKey: ["job-vendor-preferences"] }); });
      fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
      expect(screen.queryByRole("button", { name: "Check previous quote request" })).not.toBeInTheDocument();
      expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(1);
      return;
    }
    if (scenario === "blocked_after" || scenario === "scope_changed") {
      api.getXometryBetaDispatchScope.mockResolvedValue({
        ...createXometryDispatchScope(),
        scopeFingerprint: "d".repeat(64),
        policyRevision: "founding-beta-new-policy",
      });
      mockQuoteCollectionMode.refresh.mockImplementation(async () => {
        if (scenario === "blocked_after") mockQuoteCollectionMode.automaticEnabled = false;
      });
      const previousScopeChecks = api.getXometryBetaDispatchScope.mock.calls.length;
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await waitFor(() => expect(api.getXometryBetaDispatchScope.mock.calls.length).toBeGreaterThan(previousScopeChecks));
    }
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    if (!mockQuoteCollectionMode.automaticEnabled) {
      expect(screen.queryByRole("button", { name: /^quote this part$/i })).not.toBeInTheDocument();
    }
    fireEvent.click(await screen.findByRole("button", { name: "Check previous quote request" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    // OVD-1163: the fingerprint is no longer shown; the replay below proves the
    // reopened dialog still holds the original scope ("a"), never the refreshed one ("d").
    expect(attemptedInput.expectedScopeFingerprint).toBe("a".repeat(64));
    expect(screen.getByRole("dialog").textContent).not.toContain("a".repeat(64));
    expect(screen.getByRole("button", { name: "Inches" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Millimeters" })).toBeDisabled();
    for (const checkbox of screen.getAllByRole("checkbox")) {
      expect(checkbox).toBeChecked();
      expect(checkbox).toBeDisabled();
    }
    expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(1);
    api.requestXometryBetaDispatch.mockResolvedValue({ accepted: true, created: false, deduplicated: true, status: "queued" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send quote request" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send quote request" }));
    await waitFor(() => expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(2));
    expect(api.requestXometryBetaDispatch.mock.calls[1][0].approvalReference).toBe(approval);
    expect(api.requestXometryBetaDispatch.mock.calls[1][0]).toEqual(attemptedInput);
    expect(api.requestXometryBetaDispatch.mock.calls[1][0].expectedScopeFingerprint).not.toBe("d".repeat(64));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send quote request" })).toBeDisabled());
    expect(await screen.findByText("Quote request queued")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    expect(screen.queryByRole("button", { name: "Check previous quote request" })).not.toBeInTheDocument();
    expect(api.requestQuote).not.toHaveBeenCalled();
  });

  it("does not offer recovery for a blocked confirmation that was never submitted", async () => {
    const { queryClient } = renderWithClient("/parts/job-1?quote=request");
    await screen.findByTestId("part-info-panel");
    fireEvent.click(await screen.findByRole("button", { name: "Inches" }));
    for (const checkbox of await screen.findAllByRole("checkbox")) fireEvent.click(checkbox);
    expect(screen.getByRole("button", { name: "Send quote request" })).toBeEnabled();
    mockQuoteCollectionMode.automaticEnabled = false;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ["job-vendor-preferences"] }); });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send quote request" })).toBeDisabled());
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    expect(screen.queryByRole("button", { name: "Check previous quote request" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^quote this part$/i })).not.toBeInTheDocument();
    expect(api.requestXometryBetaDispatch).not.toHaveBeenCalled();
    expect(api.requestQuote).not.toHaveBeenCalled();
  });

  it.each(["approvalReference", "declaredModelUnits", "policyRevision", "scopeFingerprint"] as const)(
    "does not use uncertain recovery to admit a changed %s while access is blocked",
    async (changedField) => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { result, rerender } = renderHook(
        () => useClientPartController("job-1", { warmNavigation: false }),
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={queryClient}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>
          ),
        },
      );
      await waitFor(() => expect(result.current.partDetail?.job.id).toBe("job-1"));
      const originalInput = {
        approvalReference: "original-approval",
        declaredModelUnits: "inch" as const,
        policyRevision: "founding-beta-2026-08-15",
        scopeFingerprint: "a".repeat(64),
      };
      api.requestXometryBetaDispatch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      await act(async () => {
        expect(await result.current.handleRequestQuote(originalInput)).toMatchObject({ status: "unknown" });
      });
      expect(result.current.canRecoverQuoteRequest).toBe(true);
      mockQuoteCollectionMode.automaticEnabled = false;
      rerender();
      const changedInput = {
        ...originalInput,
        ...{
          approvalReference: { approvalReference: "fresh-approval" },
          declaredModelUnits: { declaredModelUnits: "millimeter" as const },
          policyRevision: { policyRevision: "new-policy" },
          scopeFingerprint: { scopeFingerprint: "d".repeat(64) },
        }[changedField],
      };
      await act(async () => {
        expect(await result.current.handleRequestQuote(changedInput)).toMatchObject({ status: "denied" });
      });
      expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(1);
      expect(api.requestQuote).not.toHaveBeenCalled();
      queryClient.clear();
    },
  );

  it("keeps uncertain recovery when the exact replay is refused as busy, but not for a fresh approval", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(
      () => useClientPartController("job-1", { warmNavigation: false }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={queryClient}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>
        ),
      },
    );
    await waitFor(() => expect(result.current.partDetail?.job.id).toBe("job-1"));
    const originalInput = {
      approvalReference: "original-approval",
      declaredModelUnits: "inch" as const,
      policyRevision: "founding-beta-2026-08-15",
      scopeFingerprint: "a".repeat(64),
    };
    api.requestXometryBetaDispatch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => {
      expect(await result.current.handleRequestQuote(originalInput)).toMatchObject({ status: "unknown" });
    });
    expect(result.current.canRecoverQuoteRequest).toBe(true);

    api.requestXometryBetaDispatch.mockRejectedValueOnce(new Error("xometry_beta_job_busy"));
    await act(async () => {
      expect(await result.current.handleRequestQuote({ ...originalInput })).toMatchObject({
        status: "unknown",
        diagnosticCode: "explicit_server_denial",
      });
    });
    expect(result.current.canRecoverQuoteRequest).toBe(true);
    await waitFor(() => {
      expect(toastMock.error).toHaveBeenLastCalledWith("This part is being updated in another session. Try again in a moment.");
    });
    for (const [message] of toastMock.error.mock.calls) {
      expect(String(message)).not.toMatch(/nothing was queued|not queued/i);
    }

    api.requestXometryBetaDispatch.mockRejectedValueOnce(new Error("xometry_beta_job_busy"));
    await act(async () => {
      expect(
        await result.current.handleRequestQuote({ ...originalInput, approvalReference: "fresh-approval" }),
      ).toMatchObject({ status: "denied" });
    });
    expect(result.current.canRecoverQuoteRequest).toBe(false);
    expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(3);
    expect(api.requestXometryBetaDispatch.mock.calls[1][0]).toMatchObject({ approvalReference: "original-approval" });
    expect(api.requestQuote).not.toHaveBeenCalled();
    queryClient.clear();
  });

  it.each(["organization", "job"] as const)(
    "removes uncertain recovery and denies the old approval after the %s changes",
    async (changedIdentity) => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { result, rerender } = renderHook(
        ({ jobId }) => useClientPartController(jobId, { warmNavigation: false }),
        {
          initialProps: { jobId: "job-1" },
          wrapper: ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={queryClient}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>
          ),
        },
      );
      await waitFor(() => expect(result.current.partDetail?.job.id).toBe("job-1"));
      const originalInput = {
        approvalReference: "original-approval",
        declaredModelUnits: "inch" as const,
        policyRevision: "founding-beta-2026-08-15",
        scopeFingerprint: "a".repeat(64),
      };
      api.requestXometryBetaDispatch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      await act(async () => {
        expect(await result.current.handleRequestQuote(originalInput)).toMatchObject({ status: "unknown" });
      });
      expect(result.current.canRecoverQuoteRequest).toBe(true);

      mockQuoteCollectionMode.automaticEnabled = false;
      const jobId = changedIdentity === "job" ? "job-2" : "job-1";
      const organizationId = changedIdentity === "organization" ? "org-2" : "org-1";
      const previous = mockUseAppSession.mock.results[mockUseAppSession.mock.results.length - 1].value;
      mockUseAppSession.mockReturnValue({
        ...previous,
        activeMembership: { ...previous.activeMembership, organizationId },
      });
      api.resolveClientPartDetailRoute.mockResolvedValue({ routeId: jobId, jobId, source: "job" });
      const detail = createPartDetail();
      api.fetchPartDetailByJobId.mockResolvedValue(createPartDetail({
        job: { ...detail.job, id: jobId, organization_id: organizationId },
        part: { ...detail.part, job_id: jobId, organization_id: organizationId },
        summary: { ...detail.summary, jobId },
      }));
      rerender({ jobId });
      await waitFor(() => expect(result.current.quoteConfirmationIdentity).toBe(`user-1:${organizationId}:${jobId}`));
      expect(result.current.canRecoverQuoteRequest).toBe(false);

      await act(async () => {
        expect(await result.current.handleRequestQuote(originalInput)).toMatchObject({ status: "denied" });
      });
      expect(result.current.canRecoverQuoteRequest).toBe(false);
      expect(api.requestXometryBetaDispatch).toHaveBeenCalledTimes(1);
      expect(api.requestXometryBetaDispatch.mock.calls[0][0]).toMatchObject({ jobId: "job-1", approvalReference: "original-approval" });
      expect(api.requestQuote).not.toHaveBeenCalled();
      queryClient.clear();
    },
  );

  it("confirms and cancels an in-flight quote request from the status card", async () => {
    api.fetchPartDetailByJobId.mockResolvedValue(
      createPartDetail({
        job: {
          ...createPartDetail().job,
          status: "quoting",
          requested_service_kinds: ["manufacturing_quote"],
          primary_service_kind: "manufacturing_quote",
          service_notes: null,
          selected_vendor_quote_offer_id: null,
        },
        latestQuoteRequest: {
          id: "request-1",
          organization_id: "org-1",
          job_id: "job-1",
          requested_by: "user-1",
          requested_vendors: ["xometry"],
          status: "queued",
          failure_reason: null,
          received_at: null,
          failed_at: null,
          canceled_at: null,
          created_at: "2026-03-01T00:00:00Z",
          updated_at: "2026-03-01T00:00:00Z",
        },
        latestQuoteRun: {
          id: "run-1",
          quote_request_id: "request-1",
          job_id: "job-1",
          organization_id: "org-1",
          initiated_by: "user-1",
          status: "running",
          requested_auto_publish: false,
          created_at: "2026-03-01T00:00:00Z",
          updated_at: "2026-03-01T00:00:00Z",
        },
      }),
    );

    renderWithClient("/parts/job-1");

    fireEvent.click(await findRequestButton("Cancel request"));
    expect(await screen.findByText("Cancel quote request?")).toBeInTheDocument();
    expect(
      await screen.findByText(
        "This stops the current vendor quote request for this package. You can request a new quote again after canceling.",
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: "Cancel request" })[0]!);

    await waitFor(() => {
      expect(api.cancelQuoteRequest).toHaveBeenCalledWith("request-1");
    });
  });

  it("saves a due date from the inline function bar once access is known to be blocked", async () => {
    mockQuoteCollectionMode.automaticEnabled = false;
    mockQuoteCollectionMode.state = "blocked";
    renderWithClient("/parts/job-1");

    await waitFor(() => {
      expect(screen.getByTestId("quote-selection-function-bar")).toBeInTheDocument();
    });
    expect(screen.getByTestId("need-by-help-text")).toHaveTextContent("requested delivery date");
    expect(screen.getByTestId("need-by-help-text")).not.toHaveTextContent("view only");

    fireEvent.change(screen.getByLabelText("Need by date"), { target: { value: "2026-04-22" } });

    await waitFor(() => {
      expect(api.updateClientPartRequest).toHaveBeenCalledWith(
        expect.objectContaining({ jobId: "job-1", requestedByDate: "2026-04-22" }),
      );
    });
    expect(screen.queryByRole("button", { name: "Remove Need by from request" })).toBeNull();
  });

  it("keeps the Need by display filter out of the request while the controlled envelope applies (OVD-981)", async () => {
    renderWithClient("/parts/job-1");

    await waitFor(() => {
      expect(screen.getByTestId("quote-selection-function-bar")).toBeInTheDocument();
    });
    expect(screen.getByLabelText("Need by date")).toHaveValue("2026-04-15");

    fireEvent.change(screen.getByLabelText("Need by date"), { target: { value: "2026-04-22" } });

    await waitFor(() => expect(screen.getByLabelText("Need by date")).toHaveValue("2026-04-22"));
    expect(lastQuoteDecisionPanelProps).toMatchObject({ requestedByDate: "2026-04-22" });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(screen.getByLabelText("Need by date")).toHaveValue(""));
    expect(api.updateClientPartRequest).not.toHaveBeenCalled();
  });

  it("removes saved Need by through only the narrow RPC and preserves unsaved edits (OVD-994)", async () => {
    api.fetchPartDetailByJobId.mockResolvedValue(createNeedByRequestDetail({ drawingThreads: THREADED_DRAWING }));
    renderWithClient("/parts/job-1");
    fireEvent.change(await screen.findByLabelText("Notes"), { target: { value: "Unsaved note" } });
    fireEvent.click(await screen.findByRole("button", { name: "Remove Need by from request" }));
    await waitFor(() => expect(api.clearClientPartRequestedByDate).toHaveBeenCalledWith("job-1"));
    expect(api.updateClientPartRequest).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Notes")).toHaveValue("Unsaved note");
  });

  it("retains Clear threads through Remove refetch and Save (delta OVD-994)", async () => {
    const initial = createNeedByRequestDetail({ savedThreads: "M6x1", drawingThreads: THREADED_DRAWING });
    api.fetchPartDetailByJobId.mockResolvedValue(initial);
    api.clearClientPartRequestedByDate.mockImplementation(async () => {
      api.fetchPartDetailByJobId.mockResolvedValue({
        ...initial,
        job: { ...initial.job, requested_by_date: null },
        part: { ...initial.part, approvedRequirement: {
          ...initial.part.approvedRequirement, requested_by_date: null,
        } },
      });
    });
    const { result } = renderPartControllerHook();
    await waitFor(() => expect(result.current.effectiveRequestDraft?.threads).toBe("M6x1"));
    // The editor's Clear threads action emits this exact patch.
    act(() => result.current.handleDraftChange({ threads: "", clearThreads: true }));
    act(() => result.current.clearNeedByMutation.mutate());
    await waitFor(() => expect(result.current.effectiveRequestDraft?.requestedByDate).toBeNull());
    await waitFor(() => expect(result.current.clearNeedByMutation.isSuccess).toBe(true));
    act(() => result.current.handleSaveRequest());
    await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledWith(
      expect.objectContaining({ threads: "", clearThreads: true }),
    ));
  });

  it.each(["save", "rename"] as const)("resyncs normalized values after %s despite an earlier save failure (delta OVD-994)", async (operation) => {
    const initial = createNeedByRequestDetail();
    api.fetchPartDetailByJobId.mockResolvedValue(initial);
    const { result } = renderPartControllerHook();
    await waitFor(() => expect(result.current.effectiveRequestDraft?.notes).toBe("Deburr all edges"));
    act(() => result.current.clearNeedByMutation.mutate());
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Need by date removed."));
    const earlier = createDeferredPromise<void>();
    const later = createDeferredPromise<void>();
    api.updateClientPartRequest.mockImplementationOnce(() => earlier.promise).mockImplementationOnce(async () => {
      await later.promise;
      api.fetchPartDetailByJobId.mockResolvedValue({
        ...initial,
        part: { ...initial.part, approvedRequirement: {
          ...initial.part.approvedRequirement,
          spec_snapshot: { process: "CNC milling", notes: "Server normalized" },
        } },
      });
    });
    act(() => result.current.handleSaveRequestPatch({ process: "CNC milling" }));
    await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledTimes(1));
    act(() => result.current.handleDraftChange({ notes: "Local unnormalized" }));
    let rename: Promise<void> | undefined;
    act(() => {
      if (operation === "save") result.current.handleSaveRequest();
      else rename = result.current.handleRenamePart("job-1", "Renamed");
    });
    await act(async () => { earlier.reject(new Error("Earlier patch failed")); });
    await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledTimes(2));
    await act(async () => { later.resolve(); await rename; });
    await waitFor(() => expect(result.current.effectiveRequestDraft?.notes).toBe("Server normalized"));
  });

  it.each(["Notes", "Packaging notes"])("preserves unsaved %s through Remove and server refetch (QA OVD-994)", async (label) => {
    const initial = createNeedByRequestDetail();
    const cleared = {
      ...initial,
      job: { ...initial.job, requested_by_date: null },
      summary: { ...initial.summary, requestedByDate: null },
      part: { ...initial.part, approvedRequirement: {
        ...initial.part.approvedRequirement,
        requested_by_date: null,
        spec_snapshot: { process: "CNC milling", notes: "Deburr all edges", requestedByDate: null },
      } },
    };
    api.fetchPartDetailByJobId.mockResolvedValue(initial);
    api.clearClientPartRequestedByDate.mockImplementation(async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(cleared);
    });
    renderWithClient("/parts/job-1");
    fireEvent.change(await screen.findByLabelText(label), { target: { value: "QA unsaved text" } });
    fireEvent.click(await screen.findByRole("button", { name: "Remove Need by from request" }));
    await waitFor(() => expect(screen.getByLabelText("Draft Need by")).toHaveValue(""));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove Need by from request" })).toBeNull());
    expect(screen.getByLabelText(label)).toHaveValue("QA unsaved text");
    expect(api.updateClientPartRequest).not.toHaveBeenCalled();

    api.updateClientPartRequest.mockImplementation(async () => {
      api.fetchPartDetailByJobId.mockResolvedValue({
        ...cleared,
        part: { ...cleared.part, approvedRequirement: {
          ...cleared.part.approvedRequirement,
          spec_snapshot: { process: "CNC milling", notes: "Saved normalized note", requestedByDate: null },
        } },
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Request" }));
    await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByLabelText("Notes")).toHaveValue("Saved normalized note"));
    expect(screen.getByLabelText("Packaging notes")).toHaveValue("");
  });

  it("keeps the saved Need by notice on the request's date while the filter shows another (OVD-991)", async () => {
    renderWithClient("/parts/job-1");

    const notice = await screen.findByRole("region", { name: "Need by date on the request" });
    expect(notice).toHaveTextContent("Apr 15, 2026");

    fireEvent.change(screen.getByLabelText("Need by date"), { target: { value: "2026-04-22" } });
    await waitFor(() => expect(screen.getByLabelText("Need by date")).toHaveValue("2026-04-22"));
    expect(screen.getByRole("region", { name: "Need by date on the request" })).toHaveTextContent("Apr 15, 2026");
    expect(screen.getByRole("region", { name: "Need by date on the request" })).not.toHaveTextContent("Apr 22, 2026");

    // Clearing the filter shows every option but the saved date still blocks dispatch.
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(screen.getByLabelText("Need by date")).toHaveValue(""));
    expect(screen.getByRole("region", { name: "Need by date on the request" })).toHaveTextContent("Apr 15, 2026");
    expect(api.updateClientPartRequest).not.toHaveBeenCalled();
  });

  it("says in the filter tooltip that it changes the view only when no Need by date is saved (OVD-991)", async () => {
    const base = createPartDetail();
    api.fetchPartDetailByJobId.mockResolvedValue(
      createPartDetail({
        job: { ...base.job, requested_by_date: null },
        summary: { ...base.summary, requestedByDate: null },
      }),
    );
    renderWithClient("/parts/job-1");

    const helpText = await screen.findByTestId("need-by-help-text");
    expect(helpText).toHaveTextContent("in this view only");
    expect(helpText).toHaveTextContent("not saved to the request");
    expect(helpText).not.toHaveTextContent("requested delivery date");
    expect(screen.queryByRole("button", { name: "Remove Need by from request" })).toBeNull();
  });

  describe.each([
    ["is loading or refetching", { state: "unknown", isLoading: true }],
    ["could not be verified", { state: "unknown", isLoading: false }],

  ] as const)("while quote access %s (OVD-991)", (_label, access) => {
    beforeEach(() => {
      mockQuoteCollectionMode.automaticEnabled = false;
      mockQuoteCollectionMode.state = access.state;
      mockQuoteCollectionMode.isLoading = access.isLoading;
    });

    it("keeps the filter view only and never writes the request", async () => {
      if (access.isLoading) {
        await renderPastCombinedLoading("/parts/job-1");
      } else {
        renderWithClient("/parts/job-1");
      }

      await screen.findByTestId("quote-selection-function-bar");
      fireEvent.change(screen.getByLabelText("Need by date"), { target: { value: "2026-04-22" } });
      await waitFor(() => expect(screen.getByLabelText("Need by date")).toHaveValue("2026-04-22"));
      fireEvent.click(screen.getByRole("button", { name: "Clear" }));
      await waitFor(() => expect(screen.getByLabelText("Need by date")).toHaveValue(""));

      expect(api.updateClientPartRequest).not.toHaveBeenCalled();
      expect(screen.getByTestId("need-by-help-text")).toHaveTextContent("in this view only");
    });

    it("shows the saved notice only after access loading settles", async () => {
      if (access.isLoading) {
        await renderPastCombinedLoading("/parts/job-1");
      } else {
        renderWithClient("/parts/job-1");
      }
      await screen.findByTestId("quote-selection-function-bar");
      if (access.isLoading) {
        expect(screen.queryByRole("region", { name: "Need by date on the request" })).not.toBeInTheDocument();
        return;
      }

      expect(await screen.findByRole("region", { name: "Need by date on the request" })).toHaveTextContent(
        "Apr 15, 2026",
      );
      expect(screen.getByRole("button", { name: "Remove Need by from request" })).toBeInTheDocument();
    });
  });

  it("disables the Need by controls while a request save is pending (OVD-991)", async () => {
    const pendingSave = createDeferredPromise<void>();
    api.clearClientPartRequestedByDate.mockReturnValue(pendingSave.promise);
    renderWithClient("/parts/job-1");

    const remove = await screen.findByRole("button", { name: "Remove Need by from request" });
    expect(remove).toBeEnabled();
    expect(screen.getByLabelText("Need by date")).toBeEnabled();
    expect(screen.getByRole("button", { name: "Clear" })).toBeEnabled();

    fireEvent.click(remove);

    await waitFor(() => expect(screen.getByRole("button", { name: "Remove Need by from request" })).toBeDisabled());
    expect(screen.getByLabelText("Need by date")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();

    await act(async () => {
      pendingSave.resolve();
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove Need by from request" })).toBeEnabled());
    expect(screen.getByLabelText("Need by date")).toBeEnabled();
    expect(screen.getByLabelText("Need by date")).toHaveFocus();
  });

  it("does not claim Remove saves drawing callouts as Threads (OVD-994)", async () => {
    api.fetchPartDetailByJobId.mockResolvedValue(createNeedByRequestDetail({ drawingThreads: THREADED_DRAWING }));
    renderWithClient("/parts/job-1");
    const notice = await screen.findByRole("region", { name: "Need by date on the request" });
    expect(notice).toHaveTextContent("changes only the saved Need by date");
    expect(notice).not.toHaveTextContent(/thread callouts/i);
  });

  it.each([
    ["the drawing has no thread callouts", createNeedByRequestDetail()],
    ["only stored defaults have Threads, but Remove sends none", createNeedByRequestDetail({ storedDefault: "M8" })],
    ["clientRequirement already has Threads", createNeedByRequestDetail({ clientThreads: "M8", drawingThreads: THREADED_DRAWING })],
    [
      "Threads are already saved on the request",
      createNeedByRequestDetail({ savedThreads: "1/4-20 UNC-2B", drawingThreads: THREADED_DRAWING }),
    ],
  ])("does not warn about Threads when %s (OVD-991)", async (_label, detail) => {
    api.fetchPartDetailByJobId.mockResolvedValue(detail);
    renderWithClient("/parts/job-1");

    const notice = await screen.findByRole("region", { name: "Need by date on the request" });
    expect(notice).not.toHaveTextContent(/thread callouts/i);
  });

  // OVD-1163: fixable denials are fixed from the popup, which then checks again on its own.
  describe("one-click fixes in the quote popup (OVD-1163)", () => {
    const drawingFinish = "ANODIZE, BLACK, MIL-A-8625F, TYPE II CLASS 2";

    function finishedPartDetail(specSnapshot: Record<string, unknown> = {}) {
      const detail = createDispatchReadyPartDetail(["xometry"]);
      return {
        ...detail,
        part: {
          ...detail.part,
          approvedRequirement: {
            ...detail.part.approvedRequirement!,
            material: "6061 Alloy",
            finish: drawingFinish,
            spec_snapshot: specSnapshot,
          },
        },
      };
    }

    async function openDenied(denial: string) {
      api.getXometryBetaDispatchScope
        .mockReset()
        .mockRejectedValueOnce(scopeDenial(denial))
        .mockResolvedValue(createXometryDispatchScope());
      renderWithClient("/parts/job-1");
      fireEvent.click(await findRequestQuoteButton());
      fireEvent.click(await screen.findByRole("button", { name: "Inches" }));
      return screen.findByRole("alert");
    }

    it("sets the material to 6061-T6 aluminum, then checks again and asks for consent", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(finishedPartDetail());
      const alert = await openDenied("xometry_beta_6061_t6_required");
      expect(alert).toHaveTextContent("We can quote 6061-T6 aluminum only right now.");

      fireEvent.click(within(alert).getByRole("button", { name: "Use 6061-T6 aluminum" }));

      await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledTimes(1));
      expect(api.updateClientPartRequest).toHaveBeenCalledWith(
        expect.objectContaining({ jobId: "job-1", material: "6061-T6 aluminum", finish: drawingFinish }),
      );
      await waitFor(() => expect(api.getXometryBetaDispatchScope).toHaveBeenCalledTimes(2));
      expect(await screen.findByRole("checkbox", {
        name: "I can share these files, they aren't export-controlled, and this is a quote request only.",
      })).not.toBeChecked();
      expect(api.setClientPartQuoteAsMachined).not.toHaveBeenCalled();
      expect(api.requestXometryBetaDispatch).not.toHaveBeenCalled();
    });

    it("quotes a finished part as machined without changing its drawing finish, then checks again", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(finishedPartDetail());
      api.setClientPartQuoteAsMachined.mockResolvedValue(undefined);
      const alert = await openDenied("xometry_beta_as_machined_required");
      expect(alert).toHaveTextContent("Finishes can't be quoted yet.");

      fireEvent.click(within(alert).getByRole("button", { name: "Quote as machined (price won't include the finish)" }));

      await waitFor(() => expect(api.setClientPartQuoteAsMachined).toHaveBeenCalledExactlyOnceWith("job-1", true));
      await waitFor(() => expect(api.getXometryBetaDispatchScope).toHaveBeenCalledTimes(2));
      // The drawing finish is never written: no request update at all.
      expect(api.updateClientPartRequest).not.toHaveBeenCalled();
      expect(await screen.findByRole("checkbox", {
        name: "I can share these files, they aren't export-controlled, and this is a quote request only.",
      })).toBeInTheDocument();
      expect(api.requestXometryBetaDispatch).not.toHaveBeenCalled();
    });

    it("keeps the refusal and does not check again when the as-machined choice fails", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(finishedPartDetail());
      api.setClientPartQuoteAsMachined.mockRejectedValue(scopeDenial("You do not have permission to edit job job-1."));
      const alert = await openDenied("xometry_beta_as_machined_required");

      fireEvent.click(within(alert).getByRole("button", { name: "Quote as machined (price won't include the finish)" }));

      expect(await screen.findByText("That change didn't save. Try again.")).toBeInTheDocument();
      expect(api.getXometryBetaDispatchScope).toHaveBeenCalledTimes(1);
      expect(api.updateClientPartRequest).not.toHaveBeenCalled();
    });

    it("offers no fix for a tolerance refusal", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(finishedPartDetail());
      const alert = await openDenied("xometry_beta_standard_tolerance_required");

      expect(alert).toHaveTextContent("Enter this part's tightest tolerance.");
      expect(within(alert).getAllByRole("button").map((button) => button.textContent)).toEqual(["Check again"]);
    });

    // The label follows what each quote was priced for, never the current choice alone.
    function quotedDetail(offerFinishes: string[], specSnapshot: Record<string, unknown> = {}) {
      const detail = createLiveOfferPartDetail(new Date().toISOString());
      const quote = detail.part!.vendorQuotes[0];
      quote.offers = offerFinishes.map((finish, index) => ({
        ...quote.offers[0], id: `offer-${index + 1}`, offer_key: `xometry-${index + 1}`, finish,
      }));
      detail.part!.approvedRequirement = {
        ...detail.part!.approvedRequirement!, finish: drawingFinish,
        spec_snapshot: { ...(detail.part!.approvedRequirement!.spec_snapshot as object), ...specSnapshot },
      };
      return detail;
    }

    it("labels quotes priced as machined as excluding the finish", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(quotedDetail(["As machined"], { quoteAsMachined: { finish: drawingFinish } }));
      renderWithClient("/parts/job-1");

      const note = await screen.findByRole("note");
      expect(note).toHaveTextContent(`Quoted as machined. Prices don't include the finish (${drawingFinish}).`);
      expect(within(screen.getByRole("region", { name: "Quote information" })).getByRole("note")).toBe(note);
    });

    it("says only some quotes are as machined when older quotes include the finish", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(quotedDetail([drawingFinish, "As machined"], { quoteAsMachined: { finish: drawingFinish } }));
      renderWithClient("/parts/job-1");

      expect(await screen.findByRole("note")).toHaveTextContent(
        `Some quotes are as machined. Their prices don't include the finish (${drawingFinish}).`,
      );
    });

    it("never labels quotes priced with the finish, even after the as-machined choice", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(quotedDetail([drawingFinish], { quoteAsMachined: { finish: drawingFinish } }));
      renderWithClient("/parts/job-1");

      await screen.findByTestId("part-info-panel");
      expect(screen.queryByText(/as machined/i)).not.toBeInTheDocument();
    });

    it("keeps the label on as-machined quotes after the choice is withdrawn", async () => {
      api.fetchPartDetailByJobId.mockResolvedValue(quotedDetail(["As machined"]));
      renderWithClient("/parts/job-1");

      expect(await screen.findByRole("note")).toHaveTextContent("Quoted as machined.");
    });
  });

  describe("scope denial copy in the confirmation dialog (OVD-991)", () => {
    async function openDeniedScope(denial: string, drawingThreads: string[] | undefined, savedThreads?: string) {
      const detail = createDispatchReadyPartDetail(["fictiv"]);
      api.fetchPartDetailByJobId.mockResolvedValue({
        ...detail,
        part: {
          ...detail.part,
          approvedRequirement: {
            ...detail.part.approvedRequirement,
            spec_snapshot: { ...(detail.part.approvedRequirement?.spec_snapshot as object), ...(savedThreads ? { threads: savedThreads } : {}) },
          },
          extraction: drawingThreads
            ? ({ id: "extraction-1", extraction: { threads: drawingThreads }, warnings: [] } as never)
            : null,
        },
      });
      api.getProviderDispatchScope.mockRejectedValue(scopeDenial(denial));

      renderWithClient("/parts/job-1");
      fireEvent.click(await findRequestQuoteButton());
      fireEvent.click(await screen.findByRole("button", { name: "Inches" }));
      return screen.findByRole("alert");
    }

    it.each([
      ["with thread callouts on the drawing", THREADED_DRAWING, true],
      ["without thread callouts", undefined, false],
    ])("names the denied fields and the way out, without naming Fictiv, for a saved Need by date %s", async (_label, drawingThreads, hasNote) => {
      vi.stubEnv("VITE_LIVE_DISPATCH_PROVIDER", "fictiv");
      try {
        const alert = await openDeniedScope("provider_dispatch_special_requirements_not_supported", drawingThreads);

        expect(alert).toHaveTextContent("We can't quote a Need by date, Threads, Notes");
        expect(alert).not.toHaveTextContent(/package|scope|dispatch|controlled|beta|Fictiv/i);
        // The page cannot see every server-checked field (packaging notes are not in the client
        // part metadata), so it names the full list (QA FAIL on #1029 at d268b149).
        expect(alert).toHaveTextContent("an inspection level other than Standard");
        expect(alert).toHaveTextContent("packaging");
        expect(alert).toHaveTextContent("If this part needs any of them, it can't be quoted here yet.");
        expect(alert).toHaveTextContent("Remove them only if the part does not need them, then check again.");
        expect(alert).not.toHaveTextContent("Xometry");
        expect(alert.textContent?.includes("Thread callouts read from the drawing are saved as Threads")).toBe(hasNote);
        expect(alert.textContent?.includes("You can clear Threads in the request editor if the part does not need them, then check again.")).toBe(hasNote);
        expect(alert).not.toHaveTextContent("cannot be cleared");
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("keeps the drawing denial note when Threads are already saved (OVD-995)", async () => {
      vi.stubEnv("VITE_LIVE_DISPATCH_PROVIDER", "fictiv");
      try {
        const alert = await openDeniedScope("provider_dispatch_special_requirements_not_supported", THREADED_DRAWING, "M8");
        expect(alert).toHaveTextContent("Thread callouts read from the drawing are saved as Threads");
        expect(alert).toHaveTextContent("You can clear Threads in the request editor if the part does not need them, then check again.");
        expect(alert).not.toHaveTextContent("cannot be cleared");
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("tells a Fictiv customer to remove extra Quote quantities, not to set Qty to 1", async () => {
      vi.stubEnv("VITE_LIVE_DISPATCH_PROVIDER", "fictiv");
      try {
        const alert = await openDeniedScope("provider_dispatch_exact_scope_required", undefined);

        expect(alert).toHaveTextContent("We quote one part at one quantity from its approved files.");
        expect(alert).toHaveTextContent("supplier applies to this part");
        expect(alert).toHaveTextContent("one part and one Quote quantity");
        expect(alert).toHaveTextContent("contact support");
        expect(alert).not.toHaveTextContent("Qty");
        expect(alert).not.toHaveTextContent("Xometry");
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  it("adds browser-local comments in the activity section", async () => {
    renderWithClient("/parts/job-1");

    await addActivityComment("Need vendor follow-up before approving.");

    await waitFor(() => {
      expect(window.localStorage.setItem).toHaveBeenCalledWith(
        "client-part-comments:user-1:job-1",
        expect.stringContaining("Need vendor follow-up before approving."),
      );
    });
  });

  it("keeps browser-local comments isolated to the active user", async () => {
    const firstRender = renderWithClient("/parts/job-1");

    await addActivityComment("Private follow-up for user one.");

    await waitFor(() => {
      expect(window.localStorage.setItem).toHaveBeenCalledWith(
        "client-part-comments:user-1:job-1",
        expect.stringContaining("Private follow-up for user one."),
      );
    });

    mockUseAppSession.mockReturnValue({
      user: { id: "user-2", email: "other@example.com" },
      activeMembership: { organizationId: "org-1", role: "client" },
      signOut: vi.fn(),
    });

    firstRender.unmount();
    renderWithClient("/parts/job-1");

    await findActivityCommentField();
    await waitFor(() => {
      expect(window.localStorage.getItem).toHaveBeenCalledWith("client-part-comments:user-2:job-1");
    });
  });

  it("toggles favorite with the F hotkey", async () => {
    renderWithClient("/parts/job-1");

    await screen.findByRole("heading", { name: "BRKT-001 rev A" });
    expect(screen.queryByRole("button", { name: /favorite part/i })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "f" });

    await waitFor(() => {
      expect(api.pinJob).toHaveBeenCalledWith("job-1");
    });
  });

  it("keeps favorite state in the overflow menu instead of duplicating it in the header", async () => {
    api.fetchSidebarPins.mockResolvedValueOnce({ projectIds: [], jobIds: ["job-1"] });

    renderWithClient("/parts/job-1");

    expect(await screen.findByRole("menuitem", { name: /unfavorite f/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /unfavorite part/i })).not.toBeInTheDocument();
  });

  it("does not render the dead workspace breadcrumb button or request summary badges in the header", async () => {
    renderWithClient("/parts/job-1");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "BRKT-001 rev A" })).toBeInTheDocument();
    });

    expect(screen.queryByRole("button", { name: "Workspace" })).toBeNull();
    expect(screen.queryByText("Manufacturing quote")).toBeNull();
    expect(screen.queryByText("Qty 10")).toBeNull();
    expect(screen.queryByText("Quote qty 10")).toBeNull();
    expect(screen.queryByText("Need by Apr 15, 2026")).toBeNull();
  });

  it("keeps the active parent project available in the part workspace", async () => {
    api.fetchAccessibleProjects.mockResolvedValueOnce([
      {
        project: {
          id: "project-1",
          name: "QB00001",
          created_at: "2026-03-01T00:00:00Z",
          updated_at: "2026-03-01T00:00:00Z",
        },
        partCount: 1,
        inviteCount: 0,
        currentUserRole: "owner",
      },
    ]);
    api.fetchProjectJobMembershipsByJobIds.mockResolvedValueOnce([
      {
        job_id: "job-1",
        project_id: "project-1",
        project: {
          id: "project-1",
          name: "QB00001",
          partCount: 1,
        },
      },
    ]);
    api.fetchPartDetailByJobId.mockResolvedValueOnce(
      createPartDetail({
        projectIds: ["project-1"],
      }),
    );

    renderWithClient("/parts/job-1");

    const projectLink = await screen.findByRole("link", { name: "QB00001" });

    expect(projectLink).toHaveAttribute("href", "/projects/project-1");
    expect(screen.queryByRole("button", { name: "QB00001" })).not.toBeInTheDocument();
    expect(lastShellProps?.title).toBe("BRKT-001 rev A");
  });

  it.each([true, false])("uses effective edit permissions for assembly actions (allowed: %s)", async (allowed) => {
    const rpc = vi.spyOn(supabase, "rpc").mockImplementation((name, args) => {
      if (name === "user_can_edit_job" && args && "p_job_id" in args && args.p_job_id === "job-1") {
        return Promise.resolve({ data: allowed, error: null }) as never;
      }
      if (name === "user_can_edit_project" && args && "p_project_id" in args && args.p_project_id === "project-1") {
        return Promise.resolve({ data: allowed, error: null }) as never;
      }
      throw new Error(`Unexpected RPC: ${name}`);
    });
    mockUseAppSession.mockReturnValue({
      user: { id: "internal-user", email: "internal@example.com" },
      isVerifiedAuth: true,
      activeMembership: { organizationId: "org-1", role: "internal" },
      signOut: vi.fn(),
    });
    api.fetchAccessibleProjects.mockResolvedValue([{ project: { id: "project-1", name: "Project" },
      partCount: 1, inviteCount: 0, currentUserRole: "viewer" }]);
    const detail = createPartDetail();
    api.fetchPartDetailByJobId.mockResolvedValue(createPartDetail({
      job: { ...detail.job, created_by: "another-user" }, projectIds: ["project-1"],
    }));

    const { result, unmount, queryClient } = renderPartControllerHook();
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("user_can_edit_project", { p_project_id: "project-1" }));
    await waitFor(() => expect(queryClient.getQueryState(["assembly-edit-permissions", "internal-user", "job-1", ["project-1"]])?.status).toBe("success"));
    await waitFor(() => {
      expect(result.current.assemblyReferenceActions.canEdit).toBe(allowed);
      expect(result.current.assemblyReferenceActions.projectId).toBe(allowed ? "project-1" : null);
    });
    expect(rpc).toHaveBeenCalledWith("user_can_edit_job", { p_job_id: "job-1" });
    unmount();
    rpc.mockRestore();
  });

  it("drops title-derived revision suffixes from the normalized part heading", async () => {
    api.fetchPartDetailByJobId.mockResolvedValueOnce(
      createPartDetail({
        job: {
          ...createPartDetail().job,
          title: "1093-05589 rev 2",
        },
        summary: {
          ...createPartDetail().summary,
          partNumber: null,
          revision: null,
        },
      }),
    );
    api.fetchAccessibleJobs.mockResolvedValueOnce([
      {
        ...createPartDetail().job,
        title: "1093-05589 rev 2",
      },
    ]);
    api.fetchJobPartSummariesByJobIds.mockResolvedValueOnce([
      {
        ...createPartDetail().summary,
        partNumber: null,
        revision: null,
      },
    ]);

    renderWithClient("/parts/job-1");

    expect(await screen.findByRole("heading", { name: "1093-05589" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "1093-05589 rev 2" })).toBeNull();
  });

  it("clears the inline due date from the function bar once access is known to be blocked", async () => {
    mockQuoteCollectionMode.automaticEnabled = false;
    mockQuoteCollectionMode.state = "blocked";
    renderWithClient("/parts/job-1");

    await waitFor(() => {
      expect(screen.getByTestId("quote-selection-function-bar")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    await waitFor(() => {
      expect(api.clearClientPartRequestedByDate).toHaveBeenCalledWith("job-1");
      expect(api.updateClientPartRequest).not.toHaveBeenCalled();
    });
  });

  it("labels the destructive menu action as delete", async () => {
    renderWithClient("/parts/job-1");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /more part actions/i })).not.toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: /more part actions/i }));
    expect(await screen.findByRole("menuitem", { name: /delete part/i })).not.toBeNull();
    expect(screen.queryByRole("menuitem", { name: /^delete$/i })).toBeNull();
  });

  it("shows a processing notice while drawing extraction is still running", async () => {
    api.fetchPartDetailByJobId.mockResolvedValueOnce(
      createPartDetail({
        job: {
          ...createPartDetail().job,
          status: "extracting",
        },
        part: {
          ...createPartDetail().part,
          drawingFile: {
            id: "drawing-1",
            job_id: "job-1",
            storage_bucket: "job-files",
            storage_path: "org/bracket.pdf",
            original_name: "bracket.pdf",
            file_kind: "drawing",
            created_at: "2026-03-01T00:00:00Z",
            updated_at: "2026-03-01T00:00:00Z",
          },
          clientExtraction: {
            lifecycle: "extracting",
            warningCount: 0,
            warnings: [],
            missingFields: [],
            lastFailureCode: null,
            lastFailureMessage: null,
            extractedAt: null,
            failedAt: null,
            updatedAt: null,
            pageCount: 0,
            hasCadFile: false,
            hasDrawingFile: true,
          },
        },
        files: [
          {
            id: "drawing-1",
            job_id: "job-1",
            storage_bucket: "job-files",
            storage_path: "org/bracket.pdf",
            original_name: "bracket.pdf",
            file_kind: "drawing",
            created_at: "2026-03-01T00:00:00Z",
            updated_at: "2026-03-01T00:00:00Z",
          },
        ],
      }),
    );

    await renderClientPartOnTab("Request");
    expect(await screen.findAllByText(/drawing extraction in progress/i)).not.toHaveLength(0);
  });

  it("renders an embedded PDF in the part detail pane for uploaded drawing files", async () => {
    api.fetchPartDetailByJobId.mockResolvedValueOnce(
      createPartDetail({
        part: {
          ...createPartDetail().part,
          drawingFile: {
            id: "drawing-1",
            job_id: "job-1",
            storage_bucket: "job-files",
            storage_path: "org/bracket.pdf",
            original_name: "bracket.pdf",
            file_kind: "drawing",
            mime_type: "text/plain",
            created_at: "2026-03-01T00:00:00Z",
            updated_at: "2026-03-01T00:00:00Z",
          },
        },
        files: [
          {
            id: "drawing-1",
            job_id: "job-1",
            storage_bucket: "job-files",
            storage_path: "org/bracket.pdf",
            original_name: "bracket.pdf",
            file_kind: "drawing",
            mime_type: "text/plain",
            created_at: "2026-03-01T00:00:00Z",
            updated_at: "2026-03-01T00:00:00Z",
          },
        ],
      }),
    );

    await renderClientPartOnTab();
    expect(await screen.findByTitle("bracket.pdf PDF preview")).toHaveAttribute("src", "blob:part-drawing-pdf");
    expect(storedFile.loadStoredPdfObjectUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        original_name: "bracket.pdf",
        mime_type: "text/plain",
      }),
    );
    expect(screen.queryByText("PDF-1.4")).not.toBeInTheDocument();
  });

  it("keeps the PDF preview usable when optional extracted page images fail", async () => {
    storedFile.loadStoredDrawingPreviewPages.mockRejectedValueOnce(new Error("preview asset unavailable"));
    api.fetchPartDetailByJobId.mockResolvedValueOnce(
      createPartDetail({
        drawingPreview: {
          pageCount: 1,
          thumbnail: null,
          pages: [
            {
              pageNumber: 1,
              storageBucket: "quote-artifacts",
              storagePath: "preview/page-1.png",
              width: 800,
              height: 600,
            },
          ],
        },
        part: {
          ...createPartDetail().part,
          drawingFile: {
            id: "drawing-1",
            job_id: "job-1",
            storage_bucket: "job-files",
            storage_path: "org/bracket.pdf",
            original_name: "bracket.pdf",
            file_kind: "drawing",
            mime_type: "application/pdf",
            created_at: "2026-03-01T00:00:00Z",
            updated_at: "2026-03-01T00:00:00Z",
          },
        },
        files: [
          {
            id: "drawing-1",
            job_id: "job-1",
            storage_bucket: "job-files",
            storage_path: "org/bracket.pdf",
            original_name: "bracket.pdf",
            file_kind: "drawing",
            mime_type: "application/pdf",
            created_at: "2026-03-01T00:00:00Z",
            updated_at: "2026-03-01T00:00:00Z",
          },
        ],
      }),
    );

    await renderClientPartOnTab();

    expect(await screen.findByTitle("bracket.pdf PDF preview")).toHaveAttribute(
      "src",
      "blob:part-drawing-pdf",
    );
    await waitFor(() => {
      expect(storedFile.loadStoredDrawingPreviewPages).toHaveBeenCalled();
    });
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("keeps dialog page previews hydrated when PDF loading falls back to extracted page images", async () => {
    storedFile.loadStoredPdfObjectUrl.mockRejectedValueOnce(new Error("expired"));
    storedFile.loadStoredDrawingPreviewPages.mockResolvedValueOnce([{ pageNumber: 1, url: "blob:page-1" }]);

    api.fetchPartDetailByJobId.mockResolvedValueOnce(
      createPartDetail({
        drawingPreview: {
          pageCount: 1,
          thumbnail: null,
          pages: [
            {
              pageNumber: 1,
              storageBucket: "quote-artifacts",
              storagePath: "preview/page-1.png",
              width: 800,
              height: 600,
            },
          ],
        },
        part: {
          ...createPartDetail().part,
          drawingFile: {
            id: "drawing-1",
            job_id: "job-1",
            storage_bucket: "job-files",
            storage_path: "org/bracket.pdf",
            original_name: "bracket.pdf",
            file_kind: "drawing",
            mime_type: "application/pdf",
            created_at: "2026-03-01T00:00:00Z",
            updated_at: "2026-03-01T00:00:00Z",
          },
        },
        files: [
          {
            id: "drawing-1",
            job_id: "job-1",
            storage_bucket: "job-files",
            storage_path: "org/bracket.pdf",
            original_name: "bracket.pdf",
            file_kind: "drawing",
            mime_type: "application/pdf",
            created_at: "2026-03-01T00:00:00Z",
            updated_at: "2026-03-01T00:00:00Z",
          },
        ],
      }),
    );

    await renderClientPartOnTab();
    await waitFor(() => {
      expect(storedFile.loadStoredDrawingPreviewPages).toHaveBeenCalled();
      expect(lastDrawingPreviewDialogProps?.pages).toEqual([{ pageNumber: 1, url: "blob:page-1" }]);
    });
  });

  it("asks for material on a STEP-only upload with succeeded extraction and no stale drawing notice", async () => {
    const detail = createDispatchReadyPartDetail([]);
    api.fetchPartDetailByJobId.mockResolvedValueOnce(createPartDetail({
      ...detail,
      job: { ...detail.job, status: "uploaded" },
      files: [detail.part.cadFile],
      part: {
        ...detail.part,
        approvedRequirement: null,
        clientRequirement: {
          description: "Bracket", partNumber: null, revision: null,
          material: "Unknown material", finish: null, tightestToleranceInch: null,
          process: null, notes: null, quantity: 1, quoteQuantities: [1], requestedByDate: null,
        },
        clientExtraction: {
          lifecycle: "succeeded", hasCadFile: true, hasDrawingFile: false,
          warningCount: 0, warnings: [], missingFields: ["material"], pageCount: 0,
          lastFailureCode: null, lastFailureMessage: null,
          extractedAt: null, failedAt: null, updatedAt: null,
        },
      },
    }));

    await renderClientPartOnTab();
    expect(await screen.findByRole("heading", { name: "Confirm the material" })).toBeInTheDocument();
    expect(screen.queryByText("Waiting for drawing metadata")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", {
      name: "This material is outside the launch scope",
    })).not.toBeInTheDocument();
  });

  it("shows a failure notice when drawing extraction fails", async () => {
    api.fetchPartDetailByJobId.mockResolvedValueOnce(
      createPartDetail({
        part: {
          ...createPartDetail().part,
          clientExtraction: {
            lifecycle: "failed",
            warningCount: 0,
            warnings: [],
            missingFields: ["material"],
            lastFailureCode: "pdf_parse_failed",
            lastFailureMessage: "Could not read text from the uploaded drawing PDF.",
            extractedAt: null,
            failedAt: "2026-03-01T01:00:00Z",
            updatedAt: "2026-03-01T01:00:00Z",
            pageCount: 0,
            hasCadFile: false,
            hasDrawingFile: true,
          },
        },
      }),
    );

    await renderClientPartOnTab("Request");
    expect(await screen.findAllByText(/drawing extraction failed/i)).not.toHaveLength(0);
    expect(await screen.findAllByText(/could not read text from the uploaded drawing pdf/i)).not.toHaveLength(0);
  });

  it("shows a partial notice when drawing extraction is incomplete", async () => {
    api.fetchPartDetailByJobId.mockResolvedValueOnce(
      createPartDetail({
        part: {
          ...createPartDetail().part,
          clientExtraction: {
            lifecycle: "partial",
            warningCount: 2,
            warnings: ["Material was not confidently detected."],
            missingFields: ["material", "finish"],
            lastFailureCode: null,
            lastFailureMessage: null,
            extractedAt: "2026-03-01T01:00:00Z",
            failedAt: null,
            updatedAt: "2026-03-01T01:00:00Z",
            pageCount: 2,
            hasCadFile: false,
            hasDrawingFile: true,
          },
          clientRequirement: {
            description: "Bracket",
            partNumber: "BRKT-001",
            revision: "A",
            material: "Unknown material",
            finish: null,
            tightestToleranceInch: null,
            process: null,
            notes: null,
            quantity: 10,
            quoteQuantities: [10],
            requestedByDate: "2026-04-15",
          },
        },
      }),
    );

    await renderClientPartOnTab("Request");
    await waitFor(() => {
      expect(screen.getByText(/partial drawing metadata found/i)).toBeInTheDocument();
      expect(screen.getByText(/missing: material, finish/i)).toBeInTheDocument();
    });
  });

  function createReviewedExtractionDetail(propertyUpdatedAt: string) {
    return createPartDetail({
      part: {
        ...createPartDetail().part,
        clientExtraction: {
          lifecycle: "partial",
          warningCount: 0,
          warnings: [],
          missingFields: ["material", "finish"],
          reviewFields: ["partNumber", "revision"],
          lastFailureCode: null,
          lastFailureMessage: null,
          extractedAt: "2026-03-01T01:00:00.123456+00:00",
          failedAt: null,
          updatedAt: "2026-03-01T01:00:00.123456+00:00",
          pageCount: 2,
          hasCadFile: false,
          hasDrawingFile: true,
        },
        clientRequirement: {
          description: "Bracket",
          partNumber: "BRKT-001",
          revision: "A",
          material: "6061-T6",
          finish: "Clear anodize",
          tightestToleranceInch: null,
          process: null,
          notes: null,
          quantity: 10,
          quoteQuantities: [10],
          requestedByDate: "2026-04-15",
          projectPartProperties: {
            defaults: { partNumber: "BRKT-001", finish: "Clear anodize" },
            overrides: { material: "6061-T6", partNumber: "BRKT-002" },
            createdAt: "2026-03-01 00:30:00+00",
            updatedAt: propertyUpdatedAt,
          },
        },
      },
    });
  }

  it("drops fields the customer entered from the partial notice (OVD-1165)", async () => {
    api.fetchPartDetailByJobId.mockResolvedValueOnce(
      createReviewedExtractionDetail("2026-03-01 00:45:00+00"),
    );

    await renderClientPartOnTab("Request");
    await waitFor(() => {
      expect(screen.getByText(/partial drawing metadata found/i)).toBeInTheDocument();
      expect(screen.getByText(/^missing: finish$/i)).toBeInTheDocument();
      expect(screen.getByText(/^verify: revision$/i)).toBeInTheDocument();
    });
  });

  it("clears the partial notice once request details were saved after the drawing was read (OVD-1165)", async () => {
    api.fetchPartDetailByJobId.mockResolvedValueOnce(
      createReviewedExtractionDetail("2026-03-01 01:05:00.5+00"),
    );

    await renderClientPartOnTab("Request");
    await waitFor(() => expect(screen.getByLabelText("Description")).toHaveValue("Bracket"));
    expect(screen.queryByText(/partial drawing metadata found/i)).not.toBeInTheDocument();
  });

  it("preserves unsaved request edits until a process patch refresh is acknowledged", async () => {
    const updateRequest = createDeferredPromise<void>();
    const baseDetail = createPartDetail();
    let persistedDescription = "Bracket";
    let persistedProcess: string | null = null;
    const cadFile = {
      id: "cad-file-1",
      job_id: "job-1",
      organization_id: "org-1",
      file_kind: "cad" as const,
      blob_id: "blob-1",
      storage_bucket: "job-files",
      storage_path: "org-1/job-1/bracket.step",
      normalized_name: "bracket.step",
      original_name: "bracket.step",
      mime_type: "application/step",
      size_bytes: 1024,
      content_sha256: "hash",
      matched_part_key: null,
      uploaded_by: "user-1",
      created_at: "2026-03-01T00:00:00Z",
    };
    const buildPersistedDetail = () =>
      createPartDetail({
        files: [cadFile],
        part: {
          ...baseDetail.part,
          cadFile,
          clientRequirement: {
            description: persistedDescription,
            partNumber: "BRKT-001",
            revision: "A",
            material: "6061-T6 aluminum",
            finish: null,
            tightestToleranceInch: null,
            process: persistedProcess,
            notes: null,
            quantity: 10,
            quoteQuantities: [10],
            requestedByDate: "2026-04-15",
          },
        },
      });
    api.fetchPartDetailByJobId.mockImplementation(async () => buildPersistedDetail());
    api.updateClientPartRequest.mockImplementationOnce(async (input) => {
      await updateRequest.promise;
      persistedProcess = input.process;
    });

    const { queryClient } = renderWithClient("/parts/job-1");

    fireEvent.change(await screen.findByLabelText("Description"), {
      target: { value: "Pending unsaved description" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "CNC milling" }));

    await waitFor(() => {
      expect(api.updateClientPartRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          jobId: "job-1",
          process: "CNC milling",
          description: "Bracket",
        }),
      );
    });
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Newer unsaved description" },
    });

    const fetchCountBeforeUnrelatedRefresh = api.fetchPartDetailByJobId.mock.calls.length;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["part-detail"] });
    });

    expect(api.fetchPartDetailByJobId.mock.calls.length).toBeGreaterThan(
      fetchCountBeforeUnrelatedRefresh,
    );
    expect(screen.getByLabelText("Description")).toHaveValue("Newer unsaved description");

    // The draft already shows the newer edit, so waiting on its value cannot observe the
    // acknowledgement. Wait on the acknowledgement itself, inside one act scope: the save reports
    // success only after its own refresh lands, and its per-call onSuccess marks the patch
    // preservation completed in the microtasks that follow. Leaving act then commits that state
    // and flushes the effect that clears the preservation. Refreshing before that commit lets the
    // acknowledgement and the next server refresh land in one commit, which keeps the draft.
    await act(async () => {
      updateRequest.resolve();
      await vi.waitFor(() => {
        expect(toastMock.success).toHaveBeenCalledWith("Request details updated.");
      });
    });
    expect(screen.getByLabelText("Description")).toHaveValue("Newer unsaved description");

    persistedDescription = "Server description after acknowledgement";
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["part-detail"] });
    });

    await waitFor(() => {
      expect(screen.getByLabelText("Description")).toHaveValue(
        "Server description after acknowledgement",
      );
    });
  });

  it("serializes a field reset after a pending partial save", async () => {
    // The Need by filter only persists once access is known to be blocked (OVD-981, OVD-991).
    mockQuoteCollectionMode.automaticEnabled = false;
    mockQuoteCollectionMode.state = "blocked";
    const baseDetail = createPartDetail();
    let persistedDescription: string | null = "Bracket";
    let resolvePatchRequest: (() => void) | null = null;
    const buildPersistedDetail = () =>
      createPartDetail({
        part: {
          ...baseDetail.part,
          clientRequirement: {
            description: persistedDescription,
            partNumber: "BRKT-001",
            revision: "A",
            material: "6061-T6 aluminum",
            finish: null,
            tightestToleranceInch: null,
            process: "CNC milling",
            notes: null,
            quantity: 10,
            quoteQuantities: [10],
            requestedByDate: "2026-04-15",
          },
        },
      });
    api.fetchPartDetailByJobId.mockImplementation(async () => buildPersistedDetail());
    api.updateClientPartRequest.mockImplementationOnce(
      (input) =>
        new Promise<void>((resolve) => {
          resolvePatchRequest = () => {
            persistedDescription = input.description;
            resolve();
          };
        }),
    );
    api.resetClientPartPropertyOverrides.mockImplementationOnce(async () => {
      persistedDescription = "Extracted bracket description";
    });

    renderWithClient("/parts/job-1");

    fireEvent.change(await screen.findByLabelText("Description"), {
      target: { value: "Pending stale description" },
    });
    fireEvent.change(screen.getByLabelText("Need by date"), {
      target: { value: "2026-04-22" },
    });
    await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText("Notes"), {
      target: { value: "Keep this unsaved sourcing note" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Reset description" }));
    expect(api.resetClientPartPropertyOverrides).not.toHaveBeenCalled();

    await act(async () => {
      resolvePatchRequest?.();
    });

    // Wait on each stage of the serialized pipeline in order instead of asserting its final state
    // inside one real-time window: the pending save settles after its refresh, the queued reset
    // runs, and the reset settles only after it has refreshed and reconciled the draft.
    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith("Request details updated.");
    });
    await waitFor(() => {
      expect(api.resetClientPartPropertyOverrides).toHaveBeenCalledWith({
        jobId: "job-1",
        fields: ["description"],
      });
    });
    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith("Field reset to extracted value.");
    });
    await waitFor(() => {
      expect(screen.getByLabelText("Description")).toHaveValue("Extracted bracket description");
      expect(screen.getByLabelText("Notes")).toHaveValue("Keep this unsaved sourcing note");
    });
    expect(persistedDescription).toBe("Extracted bracket description");
  });

  it("restores unrelated draft edits when a single-field reset fails", async () => {
    const baseDetail = createPartDetail();
    api.fetchPartDetailByJobId.mockResolvedValue(
      createPartDetail({
        part: {
          ...baseDetail.part,
          clientRequirement: {
            description: "Bracket",
            partNumber: "BRKT-001",
            revision: "A",
            material: "6061-T6 aluminum",
            finish: null,
            tightestToleranceInch: null,
            process: "CNC milling",
            notes: null,
            quantity: 10,
            quoteQuantities: [10],
            requestedByDate: "2026-04-15",
          },
        },
      }),
    );
    api.resetClientPartPropertyOverrides.mockRejectedValueOnce(new Error("Reset failed"));

    renderWithClient("/parts/job-1");

    fireEvent.change(await screen.findByLabelText("Notes"), {
      target: { value: "Keep this unsaved sourcing note" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reset description" }));

    await waitFor(() => {
      expect(api.resetClientPartPropertyOverrides).toHaveBeenCalledWith({
        jobId: "job-1",
        fields: ["description"],
      });
      expect(screen.getByLabelText("Description")).toHaveValue("Bracket");
      expect(screen.getByLabelText("Notes")).toHaveValue("Keep this unsaved sourcing note");
    });
  });

  it("does not resend the pre-reset draft when Save follows a pending field reset (OVD-1155)", async () => {
    const baseDetail = createPartDetail();
    let persistedDescription = "Customer override description";
    const buildPersistedDetail = () =>
      createPartDetail({
        part: {
          ...baseDetail.part,
          clientRequirement: {
            description: persistedDescription,
            partNumber: "BRKT-001",
            revision: "A",
            material: "6061-T6 aluminum",
            finish: null,
            tightestToleranceInch: null,
            process: "CNC milling",
            notes: null,
            quantity: 10,
            quoteQuantities: [10],
            requestedByDate: "2026-04-15",
          },
        },
      });
    api.fetchPartDetailByJobId.mockImplementation(async () => buildPersistedDetail());
    const reset = createDeferredPromise<void>();
    api.resetClientPartPropertyOverrides.mockImplementationOnce(async () => {
      await reset.promise;
      persistedDescription = "Extracted bracket description";
    });

    renderWithClient("/parts/job-1");
    await waitFor(() => {
      expect(screen.getByLabelText("Description")).toHaveValue("Customer override description");
    });

    // The QA click sequence: Reset to extracted, then Save request details at once.
    fireEvent.click(screen.getByRole("button", { name: "Reset description" }));
    await waitFor(() => expect(api.resetClientPartPropertyOverrides).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Save Request" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Save Request" }));

    await act(async () => {
      reset.resolve();
    });
    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith("Field reset to extracted value.");
    });
    await waitFor(() => {
      expect(screen.getByLabelText("Description")).toHaveValue("Extracted bracket description");
    });
    // Nothing queued behind the reset re-applies the override it removed.
    expect(api.updateClientPartRequest).not.toHaveBeenCalled();
    expect(persistedDescription).toBe("Extracted bracket description");

    fireEvent.click(screen.getByRole("button", { name: "Save Request" }));
    await waitFor(() => {
      expect(api.updateClientPartRequest).toHaveBeenCalledWith(
        expect.objectContaining({ description: "Extracted bracket description" }),
      );
    });
  });

  it("keeps reset editing locked when a later refresh still has the old override", async () => {
    const base = createPartDetail();
    const withDescription = (description: string) => createPartDetail({
      part: {
        ...base.part,
        clientRequirement: { ...base.part.clientRequirement, description },
      },
    });
    api.fetchPartDetailByJobId.mockResolvedValue(withDescription("Old override"));
    const { queryClient } = renderWithClient("/parts/job-1");
    await screen.findByDisplayValue("Old override");
    const read = createDeferredPromise<ReturnType<typeof createPartDetail>>();
    let waiting = false;
    api.resetClientPartPropertyOverrides.mockImplementationOnce(async () => {
      api.fetchPartDetailByJobId.mockImplementation(async () => {
        if (queryClient.isFetching({ queryKey: ["part-detail"] })) throw new Error("Read failed");
        waiting = true;
        return read.promise;
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "Reset description" }));
    await waitFor(() => expect(waiting).toBe(true));
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ["part-detail"] });
      read.resolve(withDescription("Extracted value"));
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(screen.getByRole("button", { name: "Save Request" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/reload this page before saving/i);
    fireEvent.click(screen.getByRole("button", { name: "Save Request" }));
    expect(api.updateClientPartRequest).not.toHaveBeenCalled();
  });

  it("blocks saving when reset succeeds but refreshing the request fails (OVD-1155)", async () => {
    renderWithClient("/parts/job-1");
    await waitFor(() => expect(screen.getByLabelText("Description")).toBeInTheDocument());
    api.resetClientPartPropertyOverrides.mockImplementationOnce(async () => {
      api.fetchPartDetailByJobId.mockRejectedValue(new Error("Refresh failed"));
    });

    fireEvent.click(screen.getByRole("button", { name: "Reset description" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/reload this page before saving/i));
    expect(screen.getByRole("button", { name: "Save Request" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Save Request" }));
    expect(api.updateClientPartRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reset description" }));
    expect(api.resetClientPartPropertyOverrides).toHaveBeenCalledTimes(1);
  });

  it("blocks saving after an uncertain reset until the page is refreshed (OVD-1155)", async () => {
    renderWithClient("/parts/job-1");
    await screen.findByLabelText("Description");
    api.resetClientPartPropertyOverrides.mockRejectedValueOnce(new Error("Response lost"));

    fireEvent.click(screen.getByRole("button", { name: "Reset description" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/reload this page before saving/i));
    expect(screen.getByRole("button", { name: "Save Request" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Save Request" }));
    expect(api.updateClientPartRequest).not.toHaveBeenCalled();
  });

  it.each(["reset", "refresh"])("disables process and saved Need by controls after a %s failure (OVD-1155)", async (failure) => {
    const base = createPartDetail();
    const cadFile = mockPartWithCadFile();
    api.fetchPartDetailByJobId.mockResolvedValue(createPartDetail({
      part: {
        ...base.part,
        cadFile,
        clientRequirement: {
          description: "Bracket", partNumber: "BRKT-001", revision: "A",
          material: "6061-T6 aluminum", finish: null, tightestToleranceInch: null,
          process: "3D printing", notes: null, quantity: 10, quoteQuantities: [10],
          requestedByDate: "2026-04-15",
        },
      },
    }));
    mockQuoteCollectionMode.automaticEnabled = false;
    mockQuoteCollectionMode.state = "blocked";
    renderWithClient("/parts/job-1");

    const milling = await screen.findByRole("button", { name: "CNC milling" });
    const turning = screen.getByRole("button", { name: "CNC turning" });
    const needBy = screen.getByLabelText("Need by date");
    expect(milling).toBeEnabled();
    expect(turning).toBeEnabled();
    expect(needBy).toBeEnabled();
    if (failure === "reset") {
      api.resetClientPartPropertyOverrides.mockRejectedValueOnce(new Error("Response lost"));
    } else {
      api.resetClientPartPropertyOverrides.mockImplementationOnce(async () => {
        api.fetchPartDetailByJobId.mockRejectedValue(new Error("Refresh failed"));
      });
    }

    fireEvent.click(screen.getByRole("button", { name: "Reset description" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/reload this page before saving/i));
    expect(milling).toBeDisabled();
    expect(turning).toBeDisabled();
    expect(needBy).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
    fireEvent.click(milling);
    fireEvent.change(needBy, { target: { value: "2026-04-22" } });
    expect(api.updateClientPartRequest).not.toHaveBeenCalled();
  });

  it("disables removing a saved Need by date after a reset failure (OVD-1155)", async () => {
    renderWithClient("/parts/job-1");
    const remove = await screen.findByRole("button", { name: "Remove Need by from request" });
    expect(remove).toBeEnabled();
    api.resetClientPartPropertyOverrides.mockRejectedValueOnce(new Error("Response lost"));
    fireEvent.click(screen.getByRole("button", { name: "Reset description" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/reload this page before saving/i));
    expect(remove).toBeDisabled();
    fireEvent.click(remove);
    expect(api.updateClientPartRequest).not.toHaveBeenCalled();
  });

  it.each(["reject", "resolve"])("ignores a reset that %s after navigating to another part (OVD-1155)", async (outcome) => {
    const base = createPartDetail();
    api.resolveClientPartDetailRoute.mockImplementation(async (jobId: string) => ({ routeId: jobId, jobId, source: "job" }));
    api.fetchPartDetailByJobId.mockImplementation(async (jobId: string) => createPartDetail({
      job: { ...base.job, id: jobId },
      part: { ...base.part, clientRequirement: { ...base.part.clientRequirement, description: `Description for ${jobId}` } },
    }));
    const reset = createDeferredPromise<void>();
    api.resetClientPartPropertyOverrides.mockImplementationOnce(() => reset.promise);
    const { result, rerender } = renderPartControllerHook();
    await waitFor(() => expect(result.current.effectiveRequestDraft?.description).toBe("Description for job-1"));
    act(() => result.current.handleResetField("description"));
    await waitFor(() => expect(api.resetClientPartPropertyOverrides).toHaveBeenCalled());

    rerender({ jobId: "job-2" });
    await waitFor(() => expect(result.current.effectiveRequestDraft?.description).toBe("Description for job-2"));
    await act(async () => {
      if (outcome === "reject") reset.reject(new Error("Response lost"));
      else reset.resolve();
    });
    await waitFor(() => expect(result.current.resetFieldMutation.isPending).toBe(false));
    expect(result.current.resetRefreshRequired).toBe(false);
    expect(result.current.effectiveRequestDraft?.description).toBe("Description for job-2");
    rerender({ jobId: "job-1" });
    await waitFor(() => expect(result.current.resetRefreshRequired).toBe(true));
    act(() => result.current.handleSaveRequest());
    expect(api.updateClientPartRequest).not.toHaveBeenCalled();
    rerender({ jobId: "job-2" });
    await waitFor(() => expect(result.current.effectiveRequestDraft?.description).toBe("Description for job-2"));
    act(() => result.current.handleSaveRequest());
    await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: "job-2", description: "Description for job-2" }),
    ));
  });

  it("ignores a reset refresh that finishes after navigating to another part (OVD-1155)", async () => {
    const base = createPartDetail();
    const detail = (jobId: string) => createPartDetail({
      job: { ...base.job, id: jobId },
      part: { ...base.part, clientRequirement: { ...base.part.clientRequirement, description: `Description for ${jobId}` } },
    });
    api.resolveClientPartDetailRoute.mockImplementation(async (jobId: string) => ({ routeId: jobId, jobId, source: "job" }));
    api.fetchPartDetailByJobId.mockImplementation(async (jobId: string) => detail(jobId));
    const refresh = createDeferredPromise<ReturnType<typeof createPartDetail>>();
    api.resetClientPartPropertyOverrides.mockImplementationOnce(async () => {
      api.fetchPartDetailByJobId.mockImplementation(async (jobId: string) => jobId === "job-1" ? refresh.promise : detail(jobId));
    });
    const { result, rerender } = renderPartControllerHook();
    await waitFor(() => expect(result.current.effectiveRequestDraft?.description).toBe("Description for job-1"));
    act(() => result.current.handleResetField("description"));
    await waitFor(() => expect(result.current.resetRefreshRequired).toBe(true));
    rerender({ jobId: "job-2" });
    await waitFor(() => expect(result.current.effectiveRequestDraft?.description).toBe("Description for job-2"));
    await act(async () => refresh.resolve(detail("job-1")));
    await waitFor(() => expect(result.current.resetFieldMutation.isPending).toBe(false));
    expect(result.current.resetRefreshRequired).toBe(false);
    expect(result.current.effectiveRequestDraft?.description).toBe("Description for job-2");
  });

  it("ignores a full save called while a field reset is pending (OVD-1155)", async () => {
    const reset = createDeferredPromise<void>();
    api.resetClientPartPropertyOverrides.mockImplementationOnce(() => reset.promise);
    const { result } = renderPartControllerHook();
    await waitFor(() => expect(result.current.effectiveRequestDraft).not.toBeNull());

    act(() => result.current.handleResetField("description"));
    await waitFor(() => expect(result.current.resetFieldMutation.isPending).toBe(true));
    act(() => result.current.handleSaveRequest());
    act(() => result.current.handleSaveRequestPatch({ process: "CNC milling" }));
    await act(async () => {
      reset.resolve();
    });
    await waitFor(() => expect(result.current.resetFieldMutation.isSuccess).toBe(true));
    expect(api.updateClientPartRequest).not.toHaveBeenCalled();
  });

  it("does not restore the override a pending field reset removes when Rename is submitted (OVD-1155)", async () => {
    const baseDetail = createPartDetail();
    let persistedDescription = "Customer override description";
    let persistedPartNumber = "BRKT-001";
    api.fetchPartDetailByJobId.mockImplementation(async () =>
      createPartDetail({
        part: {
          ...baseDetail.part,
          clientRequirement: {
            description: persistedDescription,
            partNumber: persistedPartNumber,
            revision: "A",
            material: "6061-T6 aluminum",
            finish: null,
            tightestToleranceInch: null,
            process: "CNC milling",
            notes: null,
            quantity: 10,
            quoteQuantities: [10],
            requestedByDate: "2026-04-15",
          },
        },
      }));
    const reset = createDeferredPromise<void>();
    api.resetClientPartPropertyOverrides.mockImplementationOnce(async () => {
      await reset.promise;
      persistedDescription = "Extracted bracket description";
    });
    api.updateClientPartRequest.mockImplementation(async (input: ClientPartRequestUpdateInput) => {
      persistedDescription = input.description ?? persistedDescription;
      persistedPartNumber = input.partNumber ?? persistedPartNumber;
    });
    const { result } = renderPartControllerHook();
    await waitFor(() => expect(result.current.effectiveRequestDraft?.description).toBe("Customer override description"));

    act(() => result.current.handleResetField("description"));
    await waitFor(() => expect(result.current.resetFieldMutation.isPending).toBe(true));
    let rename: Promise<void> | undefined;
    act(() => {
      rename = result.current.handleRenamePart("job-1", "BRKT-002");
    });
    await act(async () => {
      reset.resolve();
      await rename;
    });
    await waitFor(() => expect(result.current.resetFieldMutation.isSuccess).toBe(true));
    await waitFor(() => expect(result.current.effectiveRequestDraft?.description).toBe("Extracted bracket description"));
    // The rename built from the pre-reset draft must not put the removed override back.
    expect(api.updateClientPartRequest).not.toHaveBeenCalledWith(
      expect.objectContaining({ description: "Customer override description" }),
    );
    expect(persistedDescription).toBe("Extracted bracket description");

    // Once the reset lands, the rename goes through on the reset draft.
    await act(async () => {
      await result.current.handleRenamePart("job-1", "BRKT-002");
    });
    expect(api.updateClientPartRequest).toHaveBeenCalledWith(
      expect.objectContaining({ partNumber: "BRKT-002", description: "Extracted bracket description" }),
    );
    expect(persistedDescription).toBe("Extracted bracket description");
  });

  it("keeps saved packaging notes and other RFQ details when Save follows an unrelated edit (OVD-1151)", async () => {
    const baseDetail = createPartDetail();
    const savedRequestMetadata = {
      shipping: { requestedByDateOverride: null, packagingNotes: "Bag and tag each part", shippingNotes: "Ship by ground" },
      certifications: {
        requiredCertifications: ["AS9100"],
        materialCertificationRequired: true,
        certificateOfConformanceRequired: true,
        inspectionLevel: "fai" as const,
        notes: "First article per lot",
      },
      sourcing: {
        regionPreferenceOverride: "domestic_only" as const,
        preferredSuppliers: ["Acme Machining"],
        materialProvisioning: "customer_supplied" as const,
        notes: "Customer ships stock",
      },
      release: { releaseStatus: "prototype" as const, reviewDisposition: null, quoteBlockedUntilRelease: null, notes: "Rev A prototype" },
    };
    api.fetchPartDetailByJobId.mockResolvedValue(
      createPartDetail({
        part: {
          ...baseDetail.part,
          clientRequirement: {
            description: "Bracket",
            partNumber: "BRKT-001",
            revision: "A",
            material: "6061-T6 aluminum",
            finish: null,
            tightestToleranceInch: null,
            process: "CNC milling",
            notes: null,
            quantity: 10,
            quoteQuantities: [10],
            requestedByDate: "2026-04-15",
            requestMetadata: savedRequestMetadata,
          },
        },
      }),
    );

    renderWithClient("/parts/job-1");

    await waitFor(() => {
      expect(screen.getByLabelText("Packaging notes")).toHaveValue("Bag and tag each part");
    });
    fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "Deburr all edges" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Request" }));

    await waitFor(() => expect(api.updateClientPartRequest).toHaveBeenCalledTimes(1));
    expect(api.updateClientPartRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        notes: "Deburr all edges",
        shipping: savedRequestMetadata.shipping,
        certifications: savedRequestMetadata.certifications,
        sourcing: savedRequestMetadata.sourcing,
        release: savedRequestMetadata.release,
      }),
    );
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
      renderWithClient("/parts/job-1");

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

  it("does not redirect to sign-in while auth restoration is still initializing", () => {
    mockUseAppSession.mockReturnValue({
      user: null,
      activeMembership: null,
      signOut: vi.fn(),
      isAuthInitializing: true,
    });
    api.fetchAccessibleProjects.mockResolvedValue([]);
    api.fetchAccessibleJobs.mockResolvedValue([]);
    api.fetchArchivedProjects.mockResolvedValue([]);
    api.fetchArchivedJobs.mockResolvedValue([]);

    renderWithClient("/parts/job-1");

    expect(screen.getByText("Restoring your part workspace.")).toBeInTheDocument();
    expect(screen.getByTestId("location-path")).toHaveTextContent("/parts/job-1");
  });

  it("renders the shell without part data while a persisted session is still being verified", () => {
    mockUseAppSession.mockReturnValue({
      user: null,
      activeMembership: null,
      signOut: vi.fn(),
      isAuthInitializing: true,
      hasCachedSession: true,
    });

    renderWithClient("/parts/job-1");

    expect(screen.getByTestId("client-shell")).toBeInTheDocument();
    expect(screen.queryByText("Restoring your part workspace.")).not.toBeInTheDocument();
    expect(screen.queryByText("Account Menu")).not.toBeInTheDocument();
    expect(api.fetchPartDetailByJobId).not.toHaveBeenCalled();
    expect(api.resolveClientPartDetailRoute).not.toHaveBeenCalled();
    expect(api.fetchAccessibleJobs).not.toHaveBeenCalled();
  });

  it("preserves iOS app mode after account sign-out completes", async () => {
    renderWithClient("/parts/job-1?app=ios");

    await screen.findByText("Account Menu");
    expect(lastAccountMenuProps?.onSignedOut).toEqual(expect.any(Function));

    act(() => {
      (lastAccountMenuProps?.onSignedOut as () => void)();
    });

    expect(screen.getByTestId("location-path")).toHaveTextContent("/");
    expect(screen.getByTestId("location-search")).toHaveTextContent("?app=ios");
  });
});
