import { UNCONFIRMED_CHOICE } from "@/features/quotes/api/shared/selection-outcome";
import { referenceBomGroups } from "@/features/assembly-bom/costed-bom";
import { useFocusedImportedPart } from "@/features/quotes/use-focused-imported-part";
import { CadPreviewThumbnail } from "@/components/CadPreviewThumbnail";
import { useImportedJobFile } from "@/features/quotes/use-imported-job-file";
import { SingleTrashDialog } from "@/features/trash/SingleTrashDialog";
import { STATUS_TONE } from "@/components/quotes/status-tone";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useMatch, useSearchParams } from "react-router-dom";
import {
  Archive,
  Bell,
  Copy,
  Download,
  FolderInput,
  History,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Share2,
  Star,
  MoveRight,
  Upload,
  XCircle,
} from "lucide-react";
import { WorkspaceAccountMenu } from "@/components/chat/WorkspaceAccountMenu";
import { ActivityLog } from "@/components/quotes/ActivityLog";
import { ClientQuoteDecisionPanel } from "@/components/quotes/ClientQuoteDecisionPanel";
import { ClientSourcingResultPanel } from "@/components/quotes/ClientSourcingResultPanel";
import { XometryBetaDispatchConfirmationDialog } from "@/components/quotes/XometryBetaDispatchConfirmationDialog";
import { getQuoteSelectionPrompt, hasPublishedQuotePackage } from "@/features/quotes/sourcing-result";
import { asMachinedQuoteLabel } from "@/features/quotes/quote-as-machined";
import { requestAccountSettingsPanel } from "@/components/chat/account-settings-request";
import { QuoteIntelligenceShell } from "@/components/quote-intelligence/QuoteIntelligenceShell";
import { PartProductDataBar } from "@/components/quotes/PartProductDataBar";
import { PartViewerRow } from "@/components/quotes/PartViewerRow";
import { AssemblyDetailSection } from "@/features/native-conversion/AssemblyDetail";
import type { KeyedStepBom } from "@/features/native-conversion/assembly-bom";
import { UsedInPanel } from "@/features/native-conversion/UsedInPanel";
import { resolveUsedIn, useUsedIn } from "@/features/native-conversion/use-used-in";
import { AssemblyFilesPane, useAssemblyReferences } from "@/features/native-conversion/AssemblyFilesPane";
import { useItemHistory } from "@/features/pdm-history/use-item-history";
import { derivePartNextAction } from "@/features/quotes/part-next-action";
import { useQuoteReferences } from "@/components/quote-intelligence/useQuoteReferences";
import { QuoteSelectionFunctionBar } from "@/components/quotes/QuoteSelectionFunctionBar";
import { SavedNeedByNotice } from "@/components/quotes/SavedNeedByNotice";
import { PartInfoPanel } from "@/components/workspace/PartInfoPanel";
import { AuthBootstrapScreen } from "@/components/auth/AuthBootstrapScreen";
import { ClientExtractionStatusNotice } from "@/components/quotes/ClientExtractionStatusNotice";
import { ExportControlStatusNotice } from "@/components/quotes/ExportControlStatusNotice";
import { FoundingBetaAccessNotice } from "@/components/quotes/FoundingBetaAccessNotice";
import { CadImportProgressCard } from "@/components/quotes/CadImportProgressCard";
import { ImportedAssemblyPanel } from "@/components/quotes/ImportedAssemblyPanel";
import { PartSourcingControl } from "@/components/quotes/PartSourcingControl";
import { COTS_QUOTE_BLOCKER, REFERENCE_QUOTE_BLOCKER, isReference, isCots, readCustomOrCotsOverride } from "@/features/quotes/part-sourcing";
import { fetchImportedAssembly } from "@/features/quotes/api/cad-import-assembly-api";
import { isCadPackageImportEnabled } from "@/features/quotes/cad-package-import";
import { DrawingPreviewDialog } from "@/components/quotes/DrawingPreviewDialog";
import { ClientQuoteRequestStatusCard } from "@/components/quotes/ClientWorkspacePanelContent";
import { ProjectNameDialog } from "@/components/projects/ProjectNameDialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspaceNotifications } from "@/features/notifications/use-workspace-notifications";
import {
  buildAppAwareHref,
  buildQuoteDetailHref,
  createQuoteDisplayCode,
} from "@/features/quotes/quote-intelligence-view-model";
import { getClientItemPresentation } from "@/features/quotes/client-presentation";
import { useClientPartController } from "@/features/quotes/use-client-part-controller";
import { toPanelDeadline } from "@/features/quotes/api/part-deadline-api";
import { usePartDeadline } from "@/features/quotes/use-part-deadline";
import { buildQuoteRequestViewModel } from "@/features/quotes/quote-request";
import {
  buildScopedPreset,
  filterQuoteOptionsForScope,
  getPresetMode,
  getPresetScope,
} from "@/features/quotes/selection";
import { isOrderReviewEnabled } from "@/lib/order-review-flag";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { VersionHistoryPanel } from "@/features/pdm-history/VersionHistoryPanel";
import { isFixtureModeEnabled } from "@/features/quotes/client-workspace-fixtures";
import { useDetailLayoutMode } from "@/hooks/use-detail-layout-mode";

/** OVD-991: the filter changes the view only, whether or not a Need by date is saved on the request. */
const NEED_BY_VIEW_ONLY_HELP_TEXT =
  "Highlights vendors that meet this date in this view only. It is not saved to the request.";
const NEED_BY_SAVED_HELP_TEXT =
  "Highlights which vendors can meet the requested delivery date and dims the rest immediately.";

type LocalComment = {
  id: string;
  body: string;
  authorLabel: string;
  createdAt: string;
};

function CommentCard({ comment }: { comment: LocalComment }) {
  return (
    <article className="py-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <p className="truncate text-[13px] font-medium text-foreground">{comment.authorLabel}</p>
        <p className="shrink-0 font-mono text-[11px] text-muted-foreground">
          {new Date(comment.createdAt).toLocaleString()}
        </p>
      </div>
      <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-foreground">{comment.body}</p>
    </article>
  );
}

const ITEM_COTS_HINT =
  "Marking an item COTS hides it from the fabrication lists and quote scope counts. Quoting still covers the whole job.";

// OVD-1227: header controls are square hairline buttons; the one primary action is red mono text, never filled.
const HEADER_BUTTON =
  "h-9 gap-1.5 rounded-[2px] bg-transparent px-3 font-mono text-[11px] font-medium uppercase tracking-[0.08em] hover:bg-paper-inset";
const PRIMARY_BUTTON = "border-paper-red text-paper-red hover:text-paper-red";
const ICON_BUTTON =
  "h-11 w-11 rounded-[2px] text-foreground hover:bg-paper-inset md:h-9 md:w-9";

function PanelTabList({ children, fill = false }: { readonly children: ReactNode; readonly fill?: boolean }) {
  return (
    <TabsList
      className={cn(
        "h-auto shrink-0 justify-start gap-0 rounded-none border-b border-border bg-transparent p-0",
        fill ? "grid auto-cols-fr grid-flow-col" : "flex px-2",
      )}
    >
      {children}
    </TabsList>
  );
}

function PanelTab({ value, children }: { readonly value: string; readonly children: ReactNode }) {
  return (
    <TabsTrigger
      value={value}
      className="relative h-11 rounded-none px-3 font-mono text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground ring-offset-0 hover:bg-paper-inset hover:text-foreground data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-0.5 data-[state=active]:after:bg-paper-red focus-visible:ring-inset focus-visible:ring-offset-0 md:h-9"
    >
      {children}
    </TabsTrigger>
  );
}

function PanelContent({
  value,
  children,
  forceMount,
  className,
}: {
  readonly value: string;
  readonly children: ReactNode;
  readonly forceMount?: true;
  readonly className?: string;
}) {
  return (
    <TabsContent
      value={value}
      forceMount={forceMount}
      className={cn(
        "relative mt-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 focus-visible:ring-inset focus-visible:ring-offset-0 data-[state=inactive]:hidden",
        className,
      )}
    >
      {children}
    </TabsContent>
  );
}

/** OVD-1227: past this, a slow quote-access or import read falls back to its own in-place state. */
const DETAIL_SETTLE_TIMEOUT_MS = 8_000;

/** One placeholder for the whole workspace while its reads settle, shaped like the page it becomes. */
function DetailSkeleton({
  layoutMode,
  stalled = false,
}: {
  readonly layoutMode: ReturnType<typeof useDetailLayoutMode>;
  /** The part read has run past the settle window: say so and offer a reload instead of spinning forever. */
  readonly stalled?: boolean;
}) {
  const block = "rounded-[2px] bg-paper-inset motion-safe:animate-pulse";
  return (
    <div
      role="status"
      aria-label="Loading part workspace"
      aria-busy="true"
      className={cn(
        "relative min-h-0 flex-1",
        layoutMode === "desktop"
          ? "grid grid-cols-[minmax(0,1fr)_360px] grid-rows-[minmax(0,1fr)_minmax(200px,36%)] xl:grid-cols-[minmax(0,1fr)_380px]"
          : "flex flex-col",
      )}
    >
      <div className={cn("p-3", layoutMode === "desktop" ? "col-start-1 row-start-1" : "h-[38dvh] shrink-0")}>
        <div className={cn(block, "h-full")} />
      </div>
      <div
        className={cn(
          "space-y-3 px-4 pt-3",
          layoutMode === "desktop" ? "col-start-2 row-span-2 row-start-1 border-l border-border" : "border-t border-border",
        )}
      >
        <div className={cn(block, "h-14")} />
        <div className={cn(block, "h-4 w-2/3")} />
        <div className={cn(block, "h-4 w-1/2")} />
      </div>
      {layoutMode === "desktop" ? (
        <div className="col-start-1 row-start-2 space-y-2 border-t border-border px-4 pt-3">
          <div className={cn(block, "h-4 w-1/3")} />
          <div className={cn(block, "h-4 w-1/2")} />
        </div>
      ) : null}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden="true" />
        <span className="sr-only">Loading part</span>
        {stalled ? (
          <div className="pointer-events-auto flex flex-col items-center gap-2 bg-paper px-4 py-3 text-center">
            <p className="font-mono text-[12px] text-muted-foreground">This is taking longer than usual.</p>
            <Button type="button" variant="outline" size="sm" className="h-9 rounded-[2px]" onClick={() => window.location.reload()}>
              Reload
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function getStoredCommentsKey(storageScopeKey: string, jobId: string): string {
  return `client-part-comments:${storageScopeKey}:${jobId}`;
}

function getStoredSubscribedKey(storageScopeKey: string, jobId: string): string {
  return `client-part-subscribed:${storageScopeKey}:${jobId}`;
}

function readStoredComments(storageScopeKey: string, jobId: string): LocalComment[] {
  if (typeof window === "undefined") {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(getStoredCommentsKey(storageScopeKey, jobId));
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeStoredComments(storageScopeKey: string, jobId: string, comments: LocalComment[]) {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.setItem(getStoredCommentsKey(storageScopeKey, jobId), JSON.stringify(comments));
}

function readStoredSubscribed(storageScopeKey: string, jobId: string): boolean {
  if (typeof window === "undefined") {
    return true;
  }

  return window.localStorage.getItem(getStoredSubscribedKey(storageScopeKey, jobId)) !== "false";
}

function writeStoredSubscribed(storageScopeKey: string, jobId: string, subscribed: boolean) {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.setItem(
    getStoredSubscribedKey(storageScopeKey, jobId),
    subscribed ? "true" : "false",
  );
}

const ClientPart = () => {
  const [confirmTrash, setConfirmTrash] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const appMode = searchParams.get("app") === "ios" ? "ios" : null;
  const appAwareHref = (href: string) => buildAppAwareHref(href, appMode);
  const {
    activeMembership,
    automaticQuoteCollectionEnabled,
    quoteAccessState,
    quoteAccessReasonCode,
    isQuoteCollectionModeLoading,
    isVerifiedAuth,
    activityEntries,
    activePreset,
    archivedJobsQuery,
    archivedProjectsQuery,
    assignJobMutation,
    attachFilesPicker,
    cadFile,
    currentPartName,
    currentProjectOptions,
    displayPartTitle,
    drawingFile,
    drawingPdfUrl,
    drawingPreview,
    drawingPreviewPageUrls,
    drawingViewerMode,
    drawingPreviewState,
    drawingPreviewStatusMessage,
    extractionDiagnostics,
    effectiveRequestDraft,
    extraction,
    handleArchivePart,
    handleCancelQuoteRequest,
    handleDeleteArchivedParts,
    handleDownloadFile,
    handleDraftChange,
    handlePresetSelection,
    handleRenamePart,
    handleRequestQuote,
    handleResetField,
    handleResetAllFields,
    handleSaveRequest,
    handleSaveRequestPatch,
    handleApplyQuoteRequestFix,
    handleNeedByFilterChange,
    handleSelectQuoteOption,
    isSavingQuoteSelection,
    uncertainChoice,
    quoteSelectionNeedsRefresh,
    pendingQuoteOption,
    handleToggleCurrentPartPin,
    handleToggleVendorExclusion,
    handleUnarchivePart,
    isDrawingPreviewLoading,
    isPartDetailLoading,
    isPartArchiveBusy,
    isCancelingQuoteRequest,
    isPartOptionsOpen,
    isPlatformAdmin,
    isRequestingQuote,
    isRenamingPart,
    jobId,
    navigate,
    partDetail,
    partDetailQuery,
    partRenameValue,
    pinnedJobIds,
    presentation,
    projectCollaborationUnavailable,
    projectMemberships,
    assemblyReferenceActions,
    quoteDataMessage,
    quoteDataStatus,
    quoteDiagnostics,
    quoteQuantityInput,
    rankedQuoteOptions,
    removeJobMutation,
    requestSummaryRequestedByDate,
    quoteViewRequestedByDate,
    needByFilterIsViewOnly,
    clearNeedByMutation,
    revisionOptions,
    resetFieldMutation,
    resetRefreshRequired,
    saveRequestMutation,
    singleQuantity,
    selectedQuoteOption,
    previousQuoteSelectionUnavailable,
    selectedRevisionIndex,
    sourcingResult,
    setIsPartArchiveBusy,
    setIsPartOptionsOpen,
    setPartRenameValue,
    setQuoteQuantityInput,
    setShowDrawingPreview,
    setShowMoveDialog,
    setShowRenameDialog,
    showDrawingPreview,
    showMoveDialog,
    showRenameDialog,
    signOut,
    summary,
    summariesByJobId,
    user,
    accessibleJobs,
    isAuthInitializing,
    hasCachedSession,
    workspaceAccessScope,
    quoteConfirmationIdentity,
    canRecoverQuoteRequest,
    dispatchProvider,
    providerFanout,
    xometryDispatchScope,
    xometryDispatchScopeError,
    xometryDispatchScopeDenialCode,
    xometryDispatchUnits,
    setXometryDispatchUnits,
    refetchXometryDispatchScope,
    isXometryDispatchScopeLoading,
  } = useClientPartController(undefined, { warmNavigation: false });
  const quoteAccessMessage = !isVerifiedAuth
    ? "Verify your email to request a quote."
    : isQuoteCollectionModeLoading
      ? "Checking automatic quote access."
      : quoteAccessState === "unknown"
        ? "Quote is unavailable: automatic quote access could not be verified. Reload the page to try again."
        : quoteAccessReasonCode === "beta_access_required" || quoteAccessReasonCode === "free_policy_unavailable"
          ? "Automatic quote collection is currently unavailable for this request."
          : "Automatic quote collection is not enabled for this organization.";
  // A reset remains a write until its refreshed draft is available.
  const isRequestWritePending =
    saveRequestMutation.isPending || clearNeedByMutation.isPending || resetFieldMutation.isPending;
  const areRequestControlsDisabled = isRequestWritePending || resetRefreshRequired;
  const focusNeedByAfterRemove = useRef(false);
  useEffect(() => {
    if (focusNeedByAfterRemove.current && !saveRequestMutation.isPending && !clearNeedByMutation.isPending) {
      document.getElementById("quote-selection-due-by")?.focus();
      focusNeedByAfterRemove.current = false;
    }
  }, [saveRequestMutation.isPending, clearNeedByMutation.isPending]);

  const notificationCenter = useWorkspaceNotifications({
    accessScope: workspaceAccessScope,
    isPlatformAdmin,
    jobIds: accessibleJobs.map((job) => job.id),
    role: activeMembership?.role,
    userId: user?.id,
  });

  const storageScopeKey = user?.id ?? "anonymous";
  const partDeadline = usePartDeadline(partDetail?.part?.id);

  // /assemblies/:jobId renders this page under the Assemblies destination.
  const underAssemblies = Boolean(useMatch("/assemblies/:jobId"));
  const location = useLocation();
  const focusedItemId = searchParams.get("item");
  const layoutMode = useDetailLayoutMode();
  // The bottom panel / narrow tab the user picked; null follows the page default (BOM for assemblies).
  const [requestedPanelTab, setPanelTab] = useState<string | null>(null);
  const importPreviewEnabled = isCadPackageImportEnabled() && Boolean(user) && isVerifiedAuth;
  const importedAssembly = useQuery({
    queryKey: ["job-imported-assembly", jobId],
    queryFn: () => fetchImportedAssembly(jobId),
    enabled: importPreviewEnabled && Boolean(jobId),
    retry: false,
  });
  // Preview provenance follows the imported root; quoting and downloads keep the official CAD.
  const excludedBomGroups = useMemo(() => referenceBomGroups(importPreviewEnabled ? importedAssembly.data?.lines ?? [] : []), [importPreviewEnabled, importedAssembly.data]);
  const importedRootFile = useImportedJobFile(importedAssembly.data?.jobFileId, partDetail?.files ?? [],
    importPreviewEnabled && Boolean(partDetail) && !importedAssembly.isError);
  const previewCadFile = importedRootFile ?? cadFile;
  const focused = useFocusedImportedPart(jobId, focusedItemId, partDetail?.files ?? [], importPreviewEnabled && Boolean(importedAssembly.data));
  const focusedPart = focused.part;
  const focusedLoading = Boolean(focusedItemId && importPreviewEnabled && (importedAssembly.isLoading || (importedAssembly.data && (focused.isLoading || focused.isFileLoading))));
  const focusedTitle = focusedPart && !focusedLoading ? [focusedPart.name, focusedPart.partNumber].filter(Boolean).join(" · ") : displayPartTitle;
  const parentSearch = new URLSearchParams(location.search);
  parentSearch.delete("item");
  const parentQuery = parentSearch.toString();
  const parentHref = `${location.pathname}${parentQuery ? `?${parentQuery}` : ""}${location.hash}`;
  // The 3D viewer's STEP counts, tagged with the converted STEP they were read from; the assembly section drops them
  // once the conversion's output changes (a reconversion), so old counts never combine with a new report.
  const [assemblyBom, setAssemblyBom] = useState<KeyedStepBom | null>(null);
  const archivedJobIds = useMemo(
    () => new Set((archivedJobsQuery.data ?? []).map((entry) => entry.job.id)),
    [archivedJobsQuery.data],
  );
  // "Used in" names assemblies only from jobs the viewer can already read.
  const accessibleJobNames = useMemo(
    () => new Map(accessibleJobs.map((job) => [job.id, getClientItemPresentation(job, summariesByJobId.get(job.id)).title])),
    [accessibleJobs, summariesByJobId],
  );
  const quoteReference = useQuoteReferences(jobId ? [jobId] : []).get(jobId) ?? null;
  // OVD-1227: secondary reads, so each section renders only when it has something to show.
  const fixtureMode = isFixtureModeEnabled();
  const assemblyReferences = useAssemblyReferences(cadFile);
  // "Used in" and version history read Supabase directly; fixture parts have neither.
  const usedInQuery = useUsedIn(fixtureMode ? null : jobId, Boolean(user) && isVerifiedAuth);
  const usedInAssemblies = useMemo(
    () => resolveUsedIn(usedInQuery.data ?? [], accessibleJobNames),
    [usedInQuery.data, accessibleJobNames],
  );
  const versionHistory = useItemHistory(fixtureMode ? null : cadFile?.id ?? drawingFile?.id ?? null);
  const [settleTimedOut, setSettleTimedOut] = useState(false);
  const [reviewRequest, setReviewRequest] = useState(0);
  const [reviewedItems, setReviewedItems] = useState<Set<string>>(new Set());
  const railRef = useRef<HTMLElement>(null);
  const [comments, setComments] = useState<LocalComment[]>([]);
  const [commentDraft, setCommentDraft] = useState("");
  const [showCancelRequestDialog, setShowCancelRequestDialog] = useState(false);
  const [isSubscribed, setIsSubscribed] = useState(true);
  const [isVersionHistoryOpen, setIsVersionHistoryOpen] = useState(false);
  const [isQuoteRequestFlowOpen, setIsQuoteRequestFlowOpen] = useState(false);

  useEffect(() => {
    if (searchParams.get("quote") !== "request" || focusedPart || focusedLoading) {
      return;
    }

    setIsQuoteRequestFlowOpen(true);
    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.delete("quote");
    setSearchParams(nextSearchParams, { replace: true });
  }, [searchParams, setSearchParams, focusedPart, focusedLoading]);

  const hasPublishedPackage = hasPublishedQuotePackage(partDetail);
  // Highlight the latest pending choice, then rely on the refreshed server
  // selection on success or failure. Never review a choice mid-save.
  const validSelectedQuoteOption = isSavingQuoteSelection ? pendingQuoteOption : selectedQuoteOption;
  const reviewQuoteOption = isSavingQuoteSelection ? null : selectedQuoteOption;

  useEffect(() => {
    setPanelTab(null);
    setSettleTimedOut(false);
    const timer = window.setTimeout(() => setSettleTimedOut(true), DETAIL_SETTLE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [jobId]);

  useEffect(() => {
    setComments(readStoredComments(storageScopeKey, jobId));
    setIsSubscribed(readStoredSubscribed(storageScopeKey, jobId));
  }, [jobId, storageScopeKey]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;

      if (
        event.defaultPrevented ||
        !jobId || focusedPart || focusedLoading ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        (target instanceof HTMLElement &&
          (target.isContentEditable ||
            target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT"))
      ) {
        return;
      }

      if (event.key.toLowerCase() === "f") {
        event.preventDefault();
        void handleToggleCurrentPartPin();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleToggleCurrentPartPin, jobId, focusedPart, focusedLoading]);

  if (isAuthInitializing && (!user || !isVerifiedAuth)) {
    // A persisted session means the user is probably signed in: draw the shell now and keep
    // part data and the account menu gated on the verified `user`.
    return hasCachedSession ? (
      <QuoteIntelligenceShell title={underAssemblies ? "Assemblies" : "Part"}>
        <div className="flex min-h-[320px] flex-1 items-center justify-center" role="status" aria-label="Restoring your part workspace">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      </QuoteIntelligenceShell>
    ) : (
      <AuthBootstrapScreen message="Restoring your part workspace." />
    );
  }

  if (!user) {
    return null;
  }

  const focusedImportedLine = importedAssembly.data?.lines.find((line) => line.itemId === focusedItemId);
  const jobIsReference = isReference({ override: readCustomOrCotsOverride(partDetail?.job) });
  const jobIsCots = isCots({ override: readCustomOrCotsOverride(partDetail?.job) });
  const quoteRequestViewModel =
    partDetail?.job
      ? buildQuoteRequestViewModel({
          job: partDetail.job,
          part: partDetail.part,
          files: partDetail.files,
          preparing: isPartDetailLoading || partDetailQuery.isFetching,
          latestQuoteRequest: partDetail.latestQuoteRequest,
          latestQuoteRun: partDetail.latestQuoteRun,
          isCotsPart: jobIsCots,
        })
      : null;

  const handleQuoteRequestAction = () => {
    if (!quoteRequestViewModel || quoteRequestViewModel.action.kind === "none") {
      return;
    }

    if (quoteRequestViewModel.action.kind === "cancel") {
      setShowCancelRequestDialog(true);
      return;
    }

    setIsQuoteRequestFlowOpen(true);
  };

  const handleQuoteRequestFlowOpenChange = (open: boolean) => {
    if (open && (isRequestWritePending || focusedPart || focusedLoading)) {
      return;
    }

    setIsQuoteRequestFlowOpen(open);
  };

  const handleConfirmQuoteRequest = async (input: {
    approvalReference: string;
    declaredModelUnits: "inch" | "millimeter";
    envelopeRevision?: string;
    policyRevision: string;
    scopeFingerprint: string;
  }) => {
    return handleRequestQuote(input);
  };

  const reviewOrderDisabledForSelection = (hasPublishedPackage || rankedQuoteOptions.length > 0) && !reviewQuoteOption;

  const partPresetScope = getPresetScope(activePreset);
  const partPresetMode = getPresetMode(activePreset);
  const scopedOptions = filterQuoteOptionsForScope(rankedQuoteOptions, partPresetScope);
  // OVD-1163: label quotes that were priced as machined for a finished part.
  const asMachinedLabel = asMachinedQuoteLabel(partDetail?.part?.approvedRequirement?.finish, rankedQuoteOptions);
  const reviewOrderDisabledForScope = Boolean(reviewQuoteOption) &&
    (scopedOptions.length === 0 || !scopedOptions.some((option) => option.key === reviewQuoteOption?.key));
  let reviewOrderDisabledReason: string | undefined;
  let selectionNotice: ReactNode;
  if (uncertainChoice) {
    reviewOrderDisabledReason = UNCONFIRMED_CHOICE;
    selectionNotice = <output id="review-order-disabled-reason">{reviewOrderDisabledReason}</output>;
  } else if (isSavingQuoteSelection) {
    reviewOrderDisabledReason = "Saving quote selection…";
    selectionNotice = (
      <output id="review-order-disabled-reason" className="text-sm text-muted-foreground">
        {reviewOrderDisabledReason}
      </output>
    );
  } else if (quoteSelectionNeedsRefresh) {
    reviewOrderDisabledReason = "Refresh to verify the saved quote.";
    selectionNotice = (
      <Button type="button" variant="outline" id="review-order-disabled-reason"
        onClick={() => void partDetailQuery.refetch()}>{reviewOrderDisabledReason}</Button>
    );
  } else {
    if (reviewOrderDisabledForScope) {
      reviewOrderDisabledReason = "Switch to All sourcing to see your selected quote";
    } else if (reviewOrderDisabledForSelection) {
      reviewOrderDisabledReason = getQuoteSelectionPrompt(hasPublishedPackage);
    }
    // Keep the hidden-sourcing hint even when order review is off.
    const showReview = isOrderReviewEnabled();
    if (reviewOrderDisabledReason && (showReview || reviewOrderDisabledForScope)) {
      selectionNotice = (
        <span id={showReview ? "review-order-disabled-reason" : "selection-scope-hint"}
          className="text-sm text-muted-foreground">
          {reviewOrderDisabledReason}
        </span>
      );
    }
  }

  const applyPartPreset = (mode: "balanced" | "cheapest" | "fastest", scope: "domestic" | "global") => {
    handlePresetSelection(buildScopedPreset(mode, scope));
  };

  const breadcrumbProject = projectMemberships[0]?.project ?? null;
  const isFavorite = pinnedJobIds.includes(jobId);
  const currentUrl = typeof window === "undefined"
    ? appAwareHref(`/parts/${jobId}`)
    : new URL(appAwareHref(`/parts/${jobId}`), window.location.origin).toString();

  const navigateToAdjacentRevision = (direction: "previous" | "next") => {
    if (revisionOptions.length < 2) {
      return;
    }

    const offset = direction === "previous" ? -1 : 1;
    const nextIndex = (selectedRevisionIndex + offset + revisionOptions.length) % revisionOptions.length;
    const revisionJobId = revisionOptions[nextIndex]?.jobId;

    if (revisionJobId) {
      navigate(appAwareHref(`/parts/${revisionJobId}`));
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(currentUrl);
      toast.success("Part link copied.");
    } catch {
      toast.error("Unable to copy the part link.");
    }
  };

  const handleSharePart = async () => {
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: displayPartTitle || "Part",
          url: currentUrl,
        });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
      }
    }

    await handleCopyLink();
  };

  const handleAddComment = () => {
    const body = commentDraft.trim();

    if (!body) {
      return;
    }

    const nextComments = [
      {
        id: `${jobId}-${Date.now()}`,
        body,
        authorLabel: user.email ?? "You",
        createdAt: new Date().toISOString(),
      },
      ...comments,
    ];

    setComments(nextComments);
    writeStoredComments(storageScopeKey, jobId, nextComments);
    setCommentDraft("");
    toast.success("Comment added.");
  };

  const handleToggleSubscribed = () => {
    const next = !isSubscribed;
    setIsSubscribed(next);
    writeStoredSubscribed(storageScopeKey, jobId, next);
    toast.success(next ? "Subscribed to updates." : "Unsubscribed from updates.");
  };

  const dbDefaults = partDetail?.part?.clientRequirement?.projectPartProperties?.defaults;
  const extractionDefaults = extraction
    ? {
        description: extraction.description,
        partNumber: extraction.partNumber,
        revision: extraction.revision ?? null,
        material: extraction.material.normalized ?? extraction.material.raw,
        finish: extraction.finish.normalized ?? extraction.finish.raw,
        tightestToleranceInch: extraction.tightestTolerance.valueInch,
        threads: extraction.threads?.join(", ") ?? null,
        process: null,
      }
    : undefined;

  const partFieldDefaults = dbDefaults
    ? { ...extractionDefaults, ...dbDefaults }
    : extractionDefaults;

  const quoteActionBlocked =
    !automaticQuoteCollectionEnabled &&
    (quoteRequestViewModel?.action.kind === "request" || quoteRequestViewModel?.action.kind === "retry");
  const isNativeAssembly = Boolean(cadFile && /\.sldasm$/i.test(cadFile.original_name));
  const assemblyData = importPreviewEnabled ? importedAssembly.data ?? null : null;
  const hasBom = Boolean(assemblyData) || isNativeAssembly;
  // OVD-1227: a job whose CAD is an assembly, or that imported one, gets the assembly page whatever its route.
  const isAssemblyView = hasBom;
  // An assembly gets a quote status only once a request exists; it is not offered a request for itself.
  const showQuoteStatusCard = !focusedPart && Boolean(quoteRequestViewModel) &&
    !(isAssemblyView && quoteRequestViewModel?.status === "not_requested");
  const quoteStatusCard = quoteRequestViewModel && showQuoteStatusCard ? (
    <ClientQuoteRequestStatusCard
      density="compact"
      className="rounded-none border-x-0 border-b-0 px-0 pb-0"
      showLabel={layoutMode !== "desktop"}
      status={quoteRequestViewModel.status}
      tone={quoteRequestViewModel.tone}
      label={quoteRequestViewModel.label}
      detail={quoteActionBlocked ? quoteAccessMessage : quoteRequestViewModel.detail}
      actionLabel={quoteActionBlocked ? null : quoteRequestViewModel.action.label}
      actionDisabled={
        quoteRequestViewModel.action.disabled
        || isCancelingQuoteRequest
        || isQuoteCollectionModeLoading
      }
      blockerReasons={quoteRequestViewModel.blockerReasons}
      isBusy={isRequestingQuote || isCancelingQuoteRequest}
      onAction={quoteRequestViewModel.action.kind === "none" || quoteActionBlocked ? null : handleQuoteRequestAction}
      heading={quoteActionBlocked ? "Automatic quote access" : "Quote status"}
    />
  ) : null;

  // The quote detail page replaces the removed Quotes list; link it once the part has a quote.
  const quoteLink = partDetail && (hasPublishedPackage || partDetail.latestQuoteRequest || quoteReference) ? (
    <p className="flex flex-wrap items-baseline gap-x-3 font-mono text-[12px]">
      <Link
        to={buildQuoteDetailHref(createQuoteDisplayCode(jobId), appMode)}
        className="font-semibold text-paper-red underline-offset-2 hover:underline"
      >
        Quote {createQuoteDisplayCode(jobId)}
      </Link>
      {quoteReference ? <span className="text-muted-foreground">{quoteReference}</span> : null}
    </p>
  ) : null;

  const revisionNavigation = revisionOptions.length > 1 ? (
    <section aria-label="Revision navigation" className="flex items-center justify-between gap-2">
      <p className="min-w-0 truncate font-mono text-[12px] text-foreground">
        <span className="mr-2 text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">Revision</span>
        {revisionOptions[selectedRevisionIndex]?.title ?? displayPartTitle}
      </p>
      <div className="flex shrink-0 gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 rounded-[2px] border-border bg-transparent px-2.5 text-xs md:h-8"
          onClick={() => navigateToAdjacentRevision("previous")}
        >
          Previous
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 rounded-[2px] border-border bg-transparent px-2.5 text-xs md:h-8"
          onClick={() => navigateToAdjacentRevision("next")}
        >
          Next
        </Button>
      </div>
    </section>
  ) : null;

  const importSourceName =
    partDetail?.files.find((file) => /\.zip$/i.test(file.original_name))?.original_name ?? cadFile?.original_name ?? null;
  // Notices render as slim hairline rows; each component renders nothing when it has nothing to say.
  const notices = (
    <div className="divide-y divide-border border-y border-border empty:hidden [&>*:empty]:hidden [&>*]:rounded-none [&>*]:border-x-0 [&>*]:border-y-0 [&>*]:bg-transparent [&>*]:px-0 [&>*]:py-2.5">
      {resetRefreshRequired && !resetFieldMutation.isPending ? (
        <p role="alert" className="text-sm">Request details could not be refreshed after reset. Reload this page before saving.</p>
      ) : null}
      <FoundingBetaAccessNotice
        organizationId={partDetail?.job.organization_id}
        userId={user.id}
        enabled={isVerifiedAuth}
        className="text-xs md:px-0 [&_p:first-child]:font-mono [&_p:first-child]:text-[10px] [&_p:first-child]:uppercase [&_p:first-child]:tracking-[0.1em]"
      />
      <ClientExtractionStatusNotice diagnostics={extractionDiagnostics} />
      <ExportControlStatusNotice jobId={jobId} />
      <CadImportProgressCard jobId={jobId} fileName={importSourceName} />
      {canRecoverQuoteRequest && !focusedPart ? (
        <section aria-label="Previous quote request" className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Your previous request has an unconfirmed outcome. Reopen its original confirmation to check safely.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 rounded-[2px]"
            onClick={() => handleQuoteRequestFlowOpenChange(true)}
          >
            Check previous quote request
          </Button>
        </section>
      ) : null}
    </div>
  );

  const importFailure = importPreviewEnabled && importedAssembly.isError ? (
        <section aria-label="Imported assembly" role="alert" className="space-y-2 border-b border-border px-4 py-2.5">
          <p className="text-xs text-muted-foreground">The imported assembly could not be loaded.</p>
          <Button type="button" variant="outline" size="sm" className="h-9 rounded-[2px]" onClick={() => void importedAssembly.refetch()}>
            Try again
          </Button>
        </section>
      ) : null;

  // The next action's "Review specification" scrolls here and focuses the first field.
  const partInformation =
    partDetail?.job && presentation ? (
      <div id="part-request-details" className="scroll-mt-3">
      <PartInfoPanel
        density="compact"
        effectiveRequestDraft={effectiveRequestDraft}
        quoteQuantityInput={quoteQuantityInput}
        onQuoteQuantityInputChange={setQuoteQuantityInput}
        onDraftChange={handleDraftChange}
        onSave={handleSaveRequest}
        onUploadRevision={attachFilesPicker.openFilePicker}
        isSaving={isRequestWritePending}
        saveDisabled={resetRefreshRequired}
        onResetField={resetRefreshRequired ? undefined : handleResetField}
        onResetAllFields={resetRefreshRequired ? undefined : handleResetAllFields}
        fieldDefaults={partFieldDefaults}
        singleQuantity={singleQuantity}
        jobTags={partDetail.job.tags}
      />
      </div>
    ) : null;

  // Empty secondary sections are hidden: "Used in" shows only once it names an assembly (or fails to load).
  const showUsedIn = usedInAssemblies.length > 0 || usedInQuery.isError;
  const usedIn = showUsedIn ? (
    <UsedInPanel jobId={jobId} namesByJobId={accessibleJobNames} enabled={Boolean(user) && isVerifiedAuth} className="border-0" />
  ) : null;

  const madeLines = assemblyData ? assemblyData.lines.filter((line) => !line.purchased && line.partType !== "reference") : null;
  const purchasedLines = assemblyData ? assemblyData.lines.filter((line) => line.purchased) : null;
  const quoteStatus = quoteRequestViewModel?.status ?? null;
  const hasQuoteContent =
    !isAssemblyView || (quoteStatus !== null && quoteStatus !== "not_requested") || rankedQuoteOptions.length > 0;
  const hasActivity = activityEntries.length > 0 || Boolean(versionHistory.data);
  const focusedImportItem = searchParams.get("item");
  const defaultPanelTab = hasBom && (isAssemblyView || focusedImportItem) ? "bom" : layoutMode === "desktop" ? "quotes" : "overview";
  const availablePanelTabs = new Set([
    ...(hasQuoteContent ? ["quotes"] : []),
    ...(hasBom ? ["bom"] : []),
    ...(assemblyReferences.show ? ["files"] : []),
    ...(layoutMode === "desktop" ? [] : ["overview"]),
    ...(isAssemblyView || layoutMode !== "desktop" ? ["details"] : []),
    ...(layoutMode !== "phone" && hasActivity ? ["activity"] : []),
    ...(layoutMode !== "phone" ? ["comments"] : []),
    ...(layoutMode !== "phone" && showUsedIn ? ["used-in"] : []),
  ]);
  const activePanelTab = requestedPanelTab && availablePanelTabs.has(requestedPanelTab) ? requestedPanelTab : defaultPanelTab;

  // Quote gating follows the job's own Custom/COTS selection, not the focused ?item= line.
  const quoteUnavailable = isQuoteCollectionModeLoading || !automaticQuoteCollectionEnabled || jobIsCots || jobIsReference;
  const quoteBlockedMessage = jobIsReference ? REFERENCE_QUOTE_BLOCKER : jobIsCots ? COTS_QUOTE_BLOCKER : quoteAccessMessage;
  // OVD-1227: one placeholder until the part, its quote access and its imported assembly have settled, so the page
  // never stacks "checking…" states; past the timeout each slow read shows its own normal state in place.
  const isDetailSettling =
    isPartDetailLoading || (!settleTimedOut && (isQuoteCollectionModeLoading || (importPreviewEnabled && importedAssembly.isLoading)));
  const nextAction = partDetail?.job
    ? derivePartNextAction({
        isAssembly: isAssemblyView,
        jobStatus: partDetail.job.status,
        archived: Boolean(partDetail.job.archived_at),
        quoteStatus,
        blockerReasons: quoteRequestViewModel?.blockerReasons ?? [],
        hasQuoteOptions: rankedQuoteOptions.length > 0,
        missingFiles: assemblyReferences.show ? assemblyReferences.unresolved : 0,
        madeParts: madeLines?.length ?? null,
        sourcingIssue: sourcingResult?.outcome === "unsupported_package" ? sourcingResult.title : null,
        quoteAvailable: !quoteUnavailable,
        quoteUnavailableReason: quoteBlockedMessage,
      })
    : null;

  const openPanelTab = (tab: string) => {
    setPanelTab(tab);
  };
  const openRequestDetails = () => {
    if (layoutMode !== "desktop" || isAssemblyView) {
      setPanelTab("details");
    }
    window.requestAnimationFrame(() => {
      const details = document.getElementById("part-request-details");
      if (!details) return;
      // Scroll only the pane that holds the details; the page frame itself never scrolls.
      if (layoutMode === "desktop" && !isAssemblyView && railRef.current) {
        railRef.current.scrollTo?.({ top: Math.max(details.offsetTop - 12, 0), behavior: "smooth" });
      }
      details.querySelector<HTMLElement>("input:not([type=hidden]), textarea, select, [role=combobox]")?.focus();
    });
  };
  const runNextAction = () => {
    switch (nextAction?.kind) {
      case "upload_missing_files":
        openPanelTab("files");
        return;
      case "compare_quotes":
      case "resolve_request":
        openPanelTab("quotes");
        return;
      case "review_parts":
        // Changing to the already-active tab alone does not trigger a new review.
        setReviewRequest((value) => value + 1);
        openPanelTab("bom");
        return;
      case "review_specification":
        openRequestDetails();
        return;
      case "retry_quote":
      case "request_quote":
        handleQuoteRequestFlowOpenChange(true);
        return;
      default:
        return;
    }
  };
  const nextActionButton = (className?: string) => !focusedPart && nextAction?.actionLabel && !nextActionCarriedByStatusCard ? (
    <Button type="button" data-control-id={nextAction.kind === "review_parts" ? "review-parts" : undefined} variant="outline" className={cn(HEADER_BUTTON, PRIMARY_BUTTON, "shrink-0", className)} aria-label={nextAction.kind === "request_quote" ? "Quote this part" : undefined} onClick={runNextAction}>
      {nextAction.actionLabel}
    </Button>
  ) : null;
  // The quote status card already leads with these steps (its own line and button), so it carries them.
  const nextActionCarriedByStatusCard = showQuoteStatusCard && (
    nextAction?.kind === "request_quote" ||
    nextAction?.kind === "retry_quote" ||
    nextAction?.kind === "quote_unavailable" ||
    nextAction?.kind === "quote_in_progress" ||
    nextAction?.kind === "closed"
  );
  const nextActionBlock = !focusedPart && nextAction && !nextActionCarriedByStatusCard ? (
    <section
      aria-label="Next step"
      data-next-action={nextAction.kind}
      className="flex items-center justify-between gap-3 border-l-2 border-paper-red py-0.5 pl-3"
    >
      <div className="min-w-0">
        <p className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">Next step</p>
        <p className="mt-0.5 text-[13px] leading-5 text-foreground">{nextAction.line}</p>
      </div>
      {layoutMode === "phone" ? null : nextActionButton()}
    </section>
  ) : null;

  // The assembly's rail: what it is and what it is made of, instead of a part request form.
  const summaryRow = (label: string, value: ReactNode) => (
    <div key={label} className="contents">
      <dt className="text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-foreground">{value}</dd>
    </div>
  );
  const sumQuantity = (lines: readonly { quantity: number }[]) => lines.reduce((total, line) => total + line.quantity, 0);
  const assemblySummary = isAssemblyView ? (
    <section aria-label="Assembly summary" className="space-y-2">
      <p className="break-words text-[15px] font-medium leading-5 text-foreground">{assemblyData?.name ?? displayPartTitle}</p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 font-mono text-[12px]">
        {summaryRow("Config", assemblyData?.configurationName ?? assemblyReferences.exportedConfiguration ?? "—")}
        {summaryRow("Status", assemblyData
          ? assemblyData.status === "partial" ? "Partly imported" : "Imported"
          : assemblyReferences.status === "succeeded" ? "Converted"
          : assemblyReferences.status === "failed" ? "Conversion failed"
          : assemblyReferences.status ? "Converting" : "—")}
        {madeLines ? summaryRow("Made", `${madeLines.length} parts · ${sumQuantity(madeLines)} pcs`) : null}
        {purchasedLines ? summaryRow("Purchased", `${purchasedLines.length} parts · ${sumQuantity(purchasedLines)} pcs`) : null}
        {assemblyData ? summaryRow("Placements", String(assemblyData.placements - assemblyData.lines.filter((line) => line.partType === "reference").reduce((sum, line) => sum + line.quantity, 0))) : null}
        {assemblyReferences.show
          ? summaryRow("Files", `${assemblyReferences.report.found.length} found · ${assemblyReferences.unresolved} missing`)
          : null}
      </dl>
    </section>
  ) : null;

  const viewer = focusedLoading ? (
    <div role="status" className="flex h-full items-center justify-center text-sm text-muted-foreground">Loading imported part…</div>
  ) : focusedPart && !focused.file ? (
    <div className="h-full w-full"><CadPreviewThumbnail asset={focusedPart.preview} fallbackSource={null} /></div>
  ) : (
    <PartViewerRow
      key={focusedPart ? `${jobId}:${focusedPart.itemId}` : undefined}
      layout="fill"
      itemKey={focusedPart ? `${jobId}:${focusedPart.itemId}` : jobId}
      cadFile={focusedPart ? focused.file : previewCadFile}
      drawingFile={focusedPart ? null : drawingFile}
      drawingPreview={focusedPart ? null : drawingPreview}
      drawingPdfUrl={focusedPart ? null : drawingPdfUrl}
      drawingPreviewPageUrls={focusedPart ? [] : drawingPreviewPageUrls}
      drawingViewerMode={focusedPart ? "download" : drawingViewerMode}
      drawingPreviewState={focusedPart ? "missing" : drawingPreviewState}
      drawingPreviewStatusMessage={focusedPart ? null : drawingPreviewStatusMessage}
      isLoading={focusedPart ? false : isDrawingPreviewLoading}
      onOpenDialog={!focusedPart && drawingFile ? () => setShowDrawingPreview(true) : undefined}
      referenceActions={focusedPart ? undefined : assemblyReferenceActions}
      excludedBomGroups={focusedPart ? undefined : excludedBomGroups}
      onAssemblyBom={focusedPart ? undefined : (bom, outputJobFileId) => setAssemblyBom({ outputJobFileId, bom })}
    />
  );

  const specStrip = partDetail ? (
    <section aria-label="Part summary" className="shrink-0 border-t border-border px-3 py-2 sm:px-4">
      <PartProductDataBar
        variant="strip"
        part={partDetail.part}
        summary={summary}
        extraction={extraction}
        draft={effectiveRequestDraft}
      />
    </section>
  ) : null;

  const quotesPane = partDetail ? (
    <section id="quote-information" aria-label="Quote information" className="space-y-3">
      {sourcingResult?.outcome === "unsupported_package" ? (
        <ClientSourcingResultPanel
          result={sourcingResult}
          selectedProcess={effectiveRequestDraft?.process}
          isProcessSaving={areRequestControlsDisabled}
          onProcessSelect={(process) => handleSaveRequestPatch({ process })}
        />
      ) : null}
      {asMachinedLabel ? (
        <p role="note" className="text-sm text-muted-foreground">{asMachinedLabel}</p>
      ) : null}
      <ClientQuoteDecisionPanel
        className="border-0 bg-transparent p-0 sm:p-0"
        title="Quote comparison"
        titleHidden
        description=""
        options={rankedQuoteOptions}
        selectedOption={validSelectedQuoteOption}
        previousSelectionUnavailable={previousQuoteSelectionUnavailable}
        onSelect={handleSelectQuoteOption}
        requestedByDate={quoteViewRequestedByDate}
        quoteDataStatus={quoteDataStatus}
        quoteDataMessage={quoteDataMessage}
        quoteDiagnostics={quoteDiagnostics}
        activePreset={activePreset}
        onScopeChange={(scope) => applyPartPreset(partPresetMode, scope)}
        onToggleVendorExclusion={handleToggleVendorExclusion}
        deadline={toPanelDeadline(partDeadline)}
        requestCompletion={{
          request: partDetail.latestQuoteRequest
            ? {
                id: partDetail.latestQuoteRequest.id,
                status: partDetail.latestQuoteRequest.status,
                requestedVendors: partDetail.latestQuoteRequest.requested_vendors,
              }
            : null,
          run: partDetail.latestQuoteRun
            ? { id: partDetail.latestQuoteRun.id, quoteRequestId: partDetail.latestQuoteRun.quote_request_id }
            : null,
          vendorResults: (partDetail.part?.vendorQuotes ?? []).map((quote) => ({
            id: quote.id,
            vendor: quote.vendor,
            quoteRunId: quote.quote_run_id,
            status: quote.status,
          })),
        }}
        headerActions={selectionNotice}
        controls={(deadlineCounts, viewDeadline) => (
          <>
            {needByFilterIsViewOnly && !isQuoteCollectionModeLoading && requestSummaryRequestedByDate ? (
              <SavedNeedByNotice
                requestedByDate={requestSummaryRequestedByDate}
                onRemove={() => {
                  focusNeedByAfterRemove.current = true;
                  clearNeedByMutation.mutate();
                }}
                disabled={areRequestControlsDisabled}
              />
            ) : null}
            <QuoteSelectionFunctionBar
              scope={partPresetScope}
              requestedByDate={quoteViewRequestedByDate}
              viewDeadline={viewDeadline}
              deadlineCounts={viewDeadline ? deadlineCounts : null}
              onScopeChange={(nextScope) => applyPartPreset(partPresetMode, nextScope)}
              onRequestedByDateChange={handleNeedByFilterChange}
              disabled={areRequestControlsDisabled}
              dueDateHelpText={needByFilterIsViewOnly ? NEED_BY_VIEW_ONLY_HELP_TEXT : NEED_BY_SAVED_HELP_TEXT}
              density="compact"
            />
          </>
        )}
      />
      {sourcingResult && sourcingResult.outcome !== "unsupported_package" ? (
        <ClientSourcingResultPanel
          result={sourcingResult}
          selectedProcess={effectiveRequestDraft?.process}
          isProcessSaving={areRequestControlsDisabled}
          onProcessSelect={(process) => handleSaveRequestPatch({ process })}
        />
      ) : null}
    </section>
  ) : null;

  const bomPane = partDetail ? (
    <div className="space-y-3">
      <ImportedAssemblyPanel focusDetail={false} showPreview={false} reviewRequest={reviewRequest} reviewedItems={reviewedItems} onReviewed={(ids) => setReviewedItems((old) => new Set([...old, ...ids]))} onReviewHandled={() => setReviewRequest(0)} jobId={jobId} files={partDetail.files} className="border-0 bg-transparent p-0" />
      <AssemblyDetailSection
        cadFile={cadFile}
        stepBom={assemblyBom}
        accessScope={workspaceAccessScope}
        archivedJobIds={archivedJobIds}
        enabled={Boolean(user) && isVerifiedAuth}
      />
    </div>
  ) : null;

  const activityPane = hasActivity ? (
    <div className="space-y-3">
      {activityEntries.length > 0 ? <ActivityLog entries={activityEntries} density="compact" /> : null}
      {versionHistory.data ? (
        <VersionHistoryPanel jobFileId={cadFile?.id ?? drawingFile?.id ?? null} className="rounded-[2px] border-0 bg-transparent p-0" />
      ) : null}
    </div>
  ) : null;

  const filesPane = (
    <AssemblyFilesPane cadFile={cadFile} references={assemblyReferences} actions={assemblyReferenceActions} />
  );

  const commentsPane = (
    <div className="space-y-3">
      <div>
        <label htmlFor="activity-comment" className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
          Leave a comment
        </label>
        <Textarea
          id="activity-comment"
          value={commentDraft}
          onChange={(event) => setCommentDraft(event.target.value)}
          className="mt-1.5 min-h-16 rounded-[2px] border-border bg-paper-surface text-foreground"
        />
        <div className="mt-2 flex items-center justify-between gap-3">
          <p className="font-mono text-[11px] text-muted-foreground">Saved in this browser</p>
          <Button
            type="button"
            variant="outline"
            className="h-11 rounded-[2px] border-border bg-transparent md:h-9"
            onClick={handleAddComment}
            disabled={commentDraft.trim().length === 0}
          >
            <MessageSquare className="mr-2 h-4 w-4" />
            Comment
          </Button>
        </div>
      </div>
      {comments.length === 0 ? (
        <p className="font-mono text-[12px] text-muted-foreground">No comments yet.</p>
      ) : (
        <div className="divide-y divide-border border-y border-border">
          {comments.map((comment) => (
            <CommentCard key={comment.id} comment={comment} />
          ))}
        </div>
      )}
    </div>
  );

  const closeMenuThen = (action: () => void) => (event: Event) => {
    event.preventDefault();
    setIsPartOptionsOpen(false);
    action();
  };
  const overflowMenu = (
    <DropdownMenu open={isPartOptionsOpen} onOpenChange={setIsPartOptionsOpen}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label="More part actions" className={ICON_BUTTON}>
          <MoreHorizontal className="h-4 w-4" strokeWidth={1.5} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 rounded-[2px] border-border bg-ws-overlay p-1 text-foreground shadow-none">
        {layoutMode === "phone" && !focusedPart && !focusedLoading ? (
          <>
            <DropdownMenuItem
              disabled={!cadFile}
              onSelect={closeMenuThen(() => {
                if (cadFile) {
                  void handleDownloadFile(cadFile);
                }
              })}
            >
              <Download className="mr-2 h-4 w-4" />
              Download CAD file
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={closeMenuThen(attachFilesPicker.openFilePicker)}>
              <Upload className="mr-2 h-4 w-4" />
              Upload part files
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={closeMenuThen(() => void handleSharePart())}>
              <Share2 className="mr-2 h-4 w-4" />
              Share part
            </DropdownMenuItem>
            <DropdownMenuSeparator className="bg-border" />
          </>
        ) : null}
        {!focusedPart && !focusedLoading && projectMemberships.length === 1 ? (
          <DropdownMenuItem
            onSelect={closeMenuThen(() => navigate(appAwareHref(`/projects/${projectMemberships[0]!.project.id}`)))}
          >
            <FolderInput className="mr-2 h-4 w-4" />
            Open project
          </DropdownMenuItem>
        ) : null}
        {!focusedPart && !focusedLoading && !projectCollaborationUnavailable ? (
          <DropdownMenuItem onSelect={closeMenuThen(() => setShowMoveDialog(true))}>
            <FolderInput className="mr-2 h-4 w-4" />
            Manage projects
          </DropdownMenuItem>
        ) : null}
        {!focusedPart && !focusedLoading && (projectMemberships.length === 1 || !projectCollaborationUnavailable) ? (
          <DropdownMenuSeparator className="bg-border" />
        ) : null}
        {!focusedPart && !focusedLoading ? <>
        <DropdownMenuItem
          onSelect={closeMenuThen(() => toast.message("Make a copy is not wired for part workspaces yet."))}
        >
          <Copy className="mr-2 h-4 w-4" />
          Make a copy
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={closeMenuThen(handleToggleSubscribed)}>
          <Bell className="mr-2 h-4 w-4" />
          {isSubscribed ? "Unsubscribe" : "Subscribe"}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={closeMenuThen(() => void handleToggleCurrentPartPin())}>
          <Star className="mr-2 h-4 w-4" />
          {isFavorite ? "Unfavorite" : "Favorite"}
          <DropdownMenuShortcut>F</DropdownMenuShortcut>
        </DropdownMenuItem>
        </> : null}
        <DropdownMenuItem onSelect={closeMenuThen(() => void handleCopyLink())}>
          <Copy className="mr-2 h-4 w-4" />
          Copy link
        </DropdownMenuItem>
        {!focusedPart && !focusedLoading ? <>
        <DropdownMenuItem onSelect={closeMenuThen(() => toast.success("Reminder set for tomorrow morning."))}>
          <Bell className="mr-2 h-4 w-4" />
          Remind me
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={closeMenuThen(() => setIsVersionHistoryOpen(true))}>
          <History className="mr-2 h-4 w-4" />
          Show version history
        </DropdownMenuItem>
        </> : null}
        <DropdownMenuSeparator className="bg-border" />
        <DropdownMenuItem
          onSelect={closeMenuThen(() => setConfirmTrash(true))}
          disabled={isPartArchiveBusy || Boolean(focusedPart) || focusedLoading}
          className={STATUS_TONE.action}
        >
          <Archive className="mr-2 h-4 w-4" />
          Delete part
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const quoteButton = (primary: boolean) => (
    <Button
      type="button"
      variant="outline"
      onClick={() => setIsQuoteRequestFlowOpen(true)}
      disabled={quoteUnavailable}
      title={quoteUnavailable ? quoteBlockedMessage : undefined}
      aria-describedby={quoteUnavailable ? "quote-disabled-reason" : undefined}
      className={cn(HEADER_BUTTON, primary ? PRIMARY_BUTTON : "border-border")}
    >
      Quote
    </Button>
  );
  const reviewOrderButton = (
    <Button
      type="button"
      variant="outline"
      className={cn(HEADER_BUTTON, PRIMARY_BUTTON)}
      onClick={() => navigate(appAwareHref(`/parts/${jobId}/review`))}
      disabled={scopedOptions.length === 0 || !reviewQuoteOption || reviewOrderDisabledForScope}
      title={reviewOrderDisabledReason}
      aria-describedby={reviewOrderDisabledReason ? "review-order-disabled-reason" : undefined}
    >
      Review order
      <MoveRight className="h-4 w-4" />
    </Button>
  );
  // The next step in the rail is the primary action; Quote stays a header tool. An assembly gets Quote only when the
  // existing quote gate is open, never a disabled one.
  const showQuoteButton = !isAssemblyView || !quoteUnavailable;
  const primaryActions = (
    <>
      {!focusedPart && showQuoteButton ? quoteButton(false) : null}
      {!focusedPart && isOrderReviewEnabled() ? reviewOrderButton : null}
    </>
  );

  const statusWord = quoteRequestViewModel?.label ?? null;
  // An item-level mark only hides that line from the fabrication lists; quoting always covers the whole job.
  const partTypeClass = layoutMode === "desktop" ? undefined : "w-full [&>button]:min-h-11 [&>button]:flex-1";
  const sourcingControl = focusedImportedLine?.itemId ? (
    <PartSourcingControl className={partTypeClass} target={{ itemId: focusedImportedLine.itemId }} title={ITEM_COTS_HINT} value={focusedImportedLine.partType ?? (focusedImportedLine.purchased ? "cots" : "custom")} />
  ) : !isAssemblyView && partDetail?.job ? (
    <PartSourcingControl className={partTypeClass} target={{ jobId: partDetail.job.id }} value={jobIsReference ? "reference" : jobIsCots ? "cots" : "custom"} />
  ) : null;
  const headerContent = (
    <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5">
        {breadcrumbProject ? (
          <>
            <Link
              to={appAwareHref(`/projects/${breadcrumbProject.id}`)}
              className="hidden min-w-0 max-w-[200px] truncate rounded-[2px] px-1 py-0.5 text-[13px] text-muted-foreground hover:bg-paper-inset hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-red lg:block"
            >
              {breadcrumbProject.name}
            </Link>
            <span aria-hidden="true" className="hidden text-muted-foreground lg:inline">/</span>
          </>
        ) : null}
        {focusedPart && !focusedLoading && importedAssembly.data ? <><Link to={parentHref} className="min-w-0 max-w-[200px] truncate rounded-[2px] px-1 py-0.5 text-xs text-muted-foreground underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-red">Part of {importedAssembly.data.name}</Link><span aria-hidden="true" className="text-muted-foreground">/</span></> : null}
        <h1
          className="min-w-0 lg:min-w-[6.5rem] truncate font-mono text-[13px] font-semibold uppercase tracking-[0.04em] text-foreground"
          title={(!focusedLoading && focusedPart?.name) || presentation?.description || undefined}
        >
          {focusedTitle || "Part"}
        </h1>
        {layoutMode === "desktop" ? sourcingControl : null}
      </nav>
      {!focusedPart && statusWord ? (
        <span
          data-part-status
          className="hidden shrink-0 rounded-[2px] border border-border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground lg:inline"
        >
          <span className="sr-only">Quote status: </span>
          {statusWord}
        </span>
      ) : null}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {partDetail?.job && presentation && layoutMode !== "phone" ? (
          <>
            <div className="mr-1 flex items-center gap-1">{primaryActions}</div>
            {!focusedPart && !focusedLoading ? <><Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Download CAD file"
              title={cadFile ? `Download ${cadFile.original_name}` : "No CAD file available"}
              className={ICON_BUTTON}
              onClick={() => {
                if (cadFile) {
                  void handleDownloadFile(cadFile);
                }
              }}
              disabled={!cadFile}
            >
              <Download className="h-4 w-4" strokeWidth={1.5} />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Upload part files"
              title="Upload part files"
              className={ICON_BUTTON}
              onClick={attachFilesPicker.openFilePicker}
            >
              <Upload className="h-4 w-4" strokeWidth={1.5} />
            </Button>
            </> : null}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Share part"
              title="Share part"
              className={ICON_BUTTON}
              onClick={() => void handleSharePart()}
            >
              <Share2 className="h-4 w-4" strokeWidth={1.5} />
            </Button>
          </>
        ) : null}
        {quoteUnavailable ? (
          <span id="quote-disabled-reason" className="sr-only">
            {quoteBlockedMessage}
          </span>
        ) : null}
        {partDetail?.job && presentation ? overflowMenu : null}
      </div>
    </div>
  );

  return (
    <>
      <AlertDialog open={showCancelRequestDialog} onOpenChange={setShowCancelRequestDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel quote request?</AlertDialogTitle>
            <AlertDialogDescription>
              This stops the current vendor quote request for this package. You can request a new quote again after canceling.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep request</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const requestId = partDetail?.latestQuoteRequest?.id;

                if (!requestId) {
                  return;
                }

                void handleCancelQuoteRequest(requestId);
              }}
              disabled={isCancelingQuoteRequest}
            >
              {isCancelingQuoteRequest ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Cancel request
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <XometryBetaDispatchConfirmationDialog
        key={quoteConfirmationIdentity}
        open={isQuoteRequestFlowOpen && !focusedPart && !focusedLoading}
        onOpenChange={handleQuoteRequestFlowOpenChange}
        stepFile={partDetail?.part?.derivedStepFile ?? partDetail?.part?.cadFile ?? null}
        declaredModelUnits={xometryDispatchUnits}
        onDeclaredModelUnitsChange={setXometryDispatchUnits}
        provider={dispatchProvider}
        fanout={providerFanout}
        scope={automaticQuoteCollectionEnabled ? xometryDispatchScope : null}
        isScopeLoading={isXometryDispatchScopeLoading || isRequestWritePending}
        isSubmitting={isRequestingQuote}
        scopeError={
          automaticQuoteCollectionEnabled
            ? xometryDispatchScopeError
            : "Quote request access is currently unavailable."
        }
        scopeDenialCode={automaticQuoteCollectionEnabled ? xometryDispatchScopeDenialCode : null}
        organizationId={partDetail?.job.organization_id ?? null}
        onOpenSourcingSettings={() => {
          handleQuoteRequestFlowOpenChange(false);
          requestAccountSettingsPanel();
        }}
        onRetryScope={async () => {
          await refetchXometryDispatchScope();
        }}
        onApplyFix={handleApplyQuoteRequestFix}
        onConfirm={handleConfirmQuoteRequest}
      />
      <QuoteIntelligenceShell
        layout="fixed"
        title={underAssemblies ? `Assemblies / ${focusedTitle || "Assembly"}` : focusedTitle || "Part"}
        foundingBetaAccess={{
          organizationId: partDetail?.job.organization_id,
          userId: user.id,
          enabled: isVerifiedAuth,
        }}
        headerContent={headerContent}
        accountSlot={
          <WorkspaceAccountMenu
            user={user}
            compact
            activeMembership={activeMembership}
            notificationCenter={notificationCenter}
            onSignOut={signOut}
            onSignedOut={() => navigate(appAwareHref("/"), { replace: true })}
            archivedProjects={archivedProjectsQuery.data}
            archivedJobs={archivedJobsQuery.data}
            isArchiveLoading={archivedProjectsQuery.isLoading || archivedJobsQuery.isLoading}
            onUnarchivePart={handleUnarchivePart}
            onDeleteArchivedParts={handleDeleteArchivedParts}
          />
        }
      >
        {isDetailSettling ? <DetailSkeleton layoutMode={layoutMode} stalled={settleTimedOut && isPartDetailLoading} /> : null}
        {!isDetailSettling && (!partDetail?.job || !presentation) ? (
          <p className="m-6 border border-border px-6 py-12 text-center font-mono text-[12px] text-muted-foreground">
            This part could not be loaded.
          </p>
        ) : null}
        {!isDetailSettling && partDetail?.job && presentation ? (
          layoutMode === "desktop" ? (
            /*
             * OVD-1227 one-screen detail, desktop (>=1024px). The workspace never scrolls.
             * Left column: the viewer fills the free height, the spec strip sits under it, and a tabbed
             * panel takes the bottom third and scrolls inside. Parts: Quotes, Used in, Activity, Comments.
             * Assemblies: BOM (default), Files, Quotes, Activity, Comments; tabs with nothing to show are left out.
             * The right rail (360-380px) scrolls inside: next step, then quote status, notices and revision; a part
             * adds its request details (actions pinned to the rail's bottom), an assembly its summary instead.
             * DOM order (viewer, rail, panel) is the reading order; the grid places the panel under the viewer.
             */
            <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_360px] grid-rows-[minmax(0,1fr)_minmax(200px,36%)] xl:grid-cols-[minmax(0,1fr)_380px]">
              <div className="col-start-1 row-start-1 flex min-h-0 flex-col">
                <div className="min-h-0 flex-1 p-3">{viewer}</div>
                {isAssemblyView ? null : specStrip}
              </div>
              <aside
                ref={railRef}
                aria-label={isAssemblyView ? "Assembly details" : "Part details"}
                className="relative col-start-2 row-span-2 row-start-1 min-h-0 space-y-4 overflow-y-auto overscroll-contain border-l border-border px-4 pt-3"
              >
                {importFailure}
                {nextActionBlock}
                {assemblySummary}
                {quoteStatusCard}
                {quoteLink}
                {notices}
                {revisionNavigation}
                {isAssemblyView ? null : partInformation}
              </aside>
              <Tabs
                value={activePanelTab}
                onValueChange={setPanelTab}
                className="col-start-1 row-start-2 flex min-h-0 flex-col border-t border-border"
              >
                <PanelTabList>
                  {hasBom ? <PanelTab value="bom">BOM</PanelTab> : null}
                  {assemblyReferences.show ? <PanelTab value="files">Files</PanelTab> : null}
                  {hasQuoteContent ? <PanelTab value="quotes">Quotes</PanelTab> : null}
                  {isAssemblyView && partInformation ? <PanelTab value="details">Request</PanelTab> : null}
                  {showUsedIn ? <PanelTab value="used-in">Used in</PanelTab> : null}
                  {hasActivity ? <PanelTab value="activity">Activity</PanelTab> : null}
                  <PanelTab value="comments">Comments</PanelTab>
                </PanelTabList>
                {hasBom ? <PanelContent value="bom">{bomPane}</PanelContent> : null}
                {assemblyReferences.show ? <PanelContent value="files">{filesPane}</PanelContent> : null}
                {hasQuoteContent ? <PanelContent value="quotes" forceMount>{quotesPane}</PanelContent> : null}
                {isAssemblyView && partInformation ? <PanelContent value="details" className="pb-0">{partInformation}</PanelContent> : null}
                {showUsedIn ? <PanelContent value="used-in">{usedIn}</PanelContent> : null}
                {hasActivity ? <PanelContent value="activity">{activityPane}</PanelContent> : null}
                <PanelContent value="comments">{commentsPane}</PanelContent>
              </Tabs>
            </div>
          ) : (
            /*
             * Below 1024px the rail folds into tabs under the viewer; panes scroll inside.
             * Phone (<640px): Overview | Details | Quote | BOM (an assembly swaps Details for Files), with used-in,
             * activity and comments in Overview and the next step in a bottom bar.
             */
            <div className="flex min-h-0 flex-1 flex-col">
              <div className={cn("shrink-0 p-2", layoutMode === "phone" ? "h-[38dvh]" : "h-[42%]")}>{viewer}</div>
              {isAssemblyView ? null : specStrip}
              {importFailure}
              <Tabs value={activePanelTab} onValueChange={setPanelTab} className="flex min-h-0 flex-1 flex-col border-t border-border">
                <PanelTabList fill>
                  <PanelTab value="overview">Overview</PanelTab>
                  <PanelTab value="details">{isAssemblyView ? "Request" : "Details"}</PanelTab>
                  {hasBom ? <PanelTab value="bom">BOM</PanelTab> : null}
                  {assemblyReferences.show ? <PanelTab value="files">Files</PanelTab> : null}
                  {hasQuoteContent ? <PanelTab value="quotes">{layoutMode === "phone" ? "Quote" : "Quotes"}</PanelTab> : null}
                  {layoutMode === "tablet" && showUsedIn ? <PanelTab value="used-in">Used in</PanelTab> : null}
                  {layoutMode === "tablet" && hasActivity ? <PanelTab value="activity">Activity</PanelTab> : null}
                  {layoutMode === "tablet" ? <PanelTab value="comments">Comments</PanelTab> : null}
                </PanelTabList>
                <PanelContent value="overview">
                  <div className="space-y-4">
                    {sourcingControl ? (
                      <div className="space-y-1.5">
                        {layoutMode === "phone" && focusedTitle ? (
                          <p aria-hidden="true" className="break-words font-mono text-xs font-semibold">{focusedTitle}</p>
                        ) : null}
                        {sourcingControl}
                      </div>
                    ) : null}
                    {nextActionBlock}
                    {assemblySummary}
                    {quoteStatusCard}
                    {quoteLink}
                    {notices}
                    {revisionNavigation}
                    {layoutMode === "phone" ? (
                      <>
                        {usedIn ? <section aria-label="Used in" className="border-t border-border pt-3">{usedIn}</section> : null}
                        {activityPane ? <section aria-label="Activity" className="border-t border-border pt-3">{activityPane}</section> : null}
                        <section aria-label="Comments" className="border-t border-border pt-3">{commentsPane}</section>
                      </>
                    ) : null}
                  </div>
                </PanelContent>
                {/* No bottom padding: the request actions pin to the pane's bottom edge. */}
                <PanelContent value="details" className="pb-0">{partInformation}</PanelContent>
                {hasQuoteContent ? <PanelContent value="quotes" forceMount>{quotesPane}</PanelContent> : null}
                {hasBom ? <PanelContent value="bom">{bomPane}</PanelContent> : null}
                {assemblyReferences.show ? <PanelContent value="files">{filesPane}</PanelContent> : null}
                {layoutMode === "tablet" && showUsedIn ? <PanelContent value="used-in">{usedIn}</PanelContent> : null}
                {layoutMode === "tablet" && hasActivity ? <PanelContent value="activity">{activityPane}</PanelContent> : null}
                {layoutMode === "tablet" ? <PanelContent value="comments">{commentsPane}</PanelContent> : null}
              </Tabs>
              {layoutMode === "phone" && !focusedPart && ((nextAction?.actionLabel && !nextActionCarriedByStatusCard) || showQuoteButton || isOrderReviewEnabled()) ? (
                <div className="flex shrink-0 items-center gap-2 border-t border-border bg-paper px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 [&>button]:h-11 [&>button]:flex-1">
                  {nextActionButton()}
                  {primaryActions}
                </div>
              ) : null}
            </div>
          )
        ) : null}
      </QuoteIntelligenceShell>

      <input
        ref={attachFilesPicker.inputRef}
        type="file"
        multiple
        accept={attachFilesPicker.accept}
        onChange={(event) => {
          void attachFilesPicker.handleFileInputChange(event);
        }}
        className="hidden"
        aria-label="Attach files to part"
      />

      {drawingFile ? (
        <DrawingPreviewDialog
          open={showDrawingPreview}
          onOpenChange={setShowDrawingPreview}
          fileName={drawingFile.original_name}
          pageCount={drawingPreview?.pageCount ?? 0}
          viewerMode={drawingViewerMode}
          pdfUrl={drawingPdfUrl}
          pages={drawingPreviewPageUrls}
          isLoading={isDrawingPreviewLoading}
          state={drawingPreviewState}
          statusMessage={drawingPreviewStatusMessage}
          onDownload={() => {
            void handleDownloadFile(drawingFile);
          }}
        />
      ) : null}

      <ProjectNameDialog
        open={showRenameDialog && !focusedPart}
        onOpenChange={(open) => {
          setShowRenameDialog(open);
          if (!open) {
            setPartRenameValue(currentPartName);
          }
        }}
        title="Rename part"
        description="Update the part name shown throughout your workspace."
        value={partRenameValue}
        onValueChange={setPartRenameValue}
        submitLabel="Save"
        placeholder="Part name"
        isPending={isRenamingPart}
        isSubmitDisabled={
          resetFieldMutation.isPending || resetRefreshRequired ||
          partRenameValue.trim().length === 0 ||
          partRenameValue.trim() === currentPartName
        }
        onSubmit={() => handleRenamePart(jobId, partRenameValue.trim())}
      />

      <Dialog open={showMoveDialog} onOpenChange={setShowMoveDialog}>
        <DialogContent className="border-border bg-ws-overlay text-foreground">
          <DialogHeader>
            <DialogTitle>Manage project membership</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              Add this part to more projects or remove it from projects it already belongs to.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            {currentProjectOptions.length === 0 ? (
              <p className="text-sm text-muted-foreground">No compatible projects are available for this part.</p>
            ) : (
              currentProjectOptions.map((project) => (
                <button
                  key={project.project.id}
                  type="button"
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg border border-border bg-muted px-4 py-3 text-left transition hover:bg-accent",
                    partDetail?.projectIds.includes(project.project.id) && "border-foreground/30",
                  )}
                  disabled={assignJobMutation.isPending || removeJobMutation.isPending}
                  onClick={() => {
                    if (partDetail?.projectIds.includes(project.project.id)) {
                      removeJobMutation.mutate(project.project.id);
                      return;
                    }

                    assignJobMutation.mutate(project.project.id);
                  }}
                >
                  <div>
                    <p className="text-sm font-medium text-foreground">{project.project.name}</p>
                    <p className="text-xs text-muted-foreground">{project.partCount} parts</p>
                  </div>
                  {partDetail?.projectIds.includes(project.project.id) ? (
                    <XCircle className="h-4 w-4 text-muted-foreground" />
                  ) : (
                    <MoveRight className="h-4 w-4 text-muted-foreground" />
                  )}
                </button>
              ))
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              className="border-border bg-transparent text-foreground hover:bg-accent"
              onClick={() => setShowMoveDialog(false)}
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {confirmTrash ? <SingleTrashDialog item={{ id: jobId, name: currentPartName, kind: "part" }} jobs={accessibleJobs}
        isBusy={isPartArchiveBusy} onClose={() => setConfirmTrash(false)}
        onConfirm={() => { setIsPartArchiveBusy(true); void handleArchivePart(jobId).then(() => setConfirmTrash(false)).finally(() => setIsPartArchiveBusy(false)); }} /> : null}
      <Dialog open={isVersionHistoryOpen} onOpenChange={setIsVersionHistoryOpen}>
        <DialogContent className="max-w-3xl border-border bg-ws-overlay text-foreground">
          <DialogHeader>
            <DialogTitle>Version history</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              Current client-visible history combines activity events with browser-local comments.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 lg:grid-cols-2">
            <ActivityLog entries={activityEntries} className="bg-ws-card" />
            <div className="rounded-surface-lg border border-border bg-ws-card p-5">
              <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Comments</p>
              {comments.length === 0 ? (
                <p className="mt-4 text-sm text-muted-foreground">No comments yet.</p>
              ) : (
                <div className="mt-4 space-y-3">
                  {comments.map((comment) => (
                    <CommentCard key={comment.id} comment={comment} />
                  ))}
                </div>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default ClientPart;
