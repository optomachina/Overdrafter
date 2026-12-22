import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { classifyComposerFiles, isCadPackageImportEnabled } from "@/features/quotes/cad-package-import";
import { getUserFacingErrorMessage } from "@/lib/error-message";
import { useExpiringQuoteResults } from "./use-expiring-quote-results";
import {
  assertQuoteStillValid, confirmQuoteSelection, matchesReceipt, type ProjectReceipts, projectReceiptsKey,
  supersedePendingReceipt, useQuoteSelectionQueue,
} from "./use-quote-selection-queue";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { buildActivityLogEntries, groupClientActivityEventsByJobId } from "@/features/quotes/activity-log";
import { useIsMobile } from "@/hooks/use-mobile";
import { useAppSession } from "@/hooks/use-app-session";
import { recordWorkspaceSessionDiagnostic } from "@/lib/workspace-session-diagnostics";
import {
  archiveJob,
  deleteArchivedJobs,
  isArchivedDeleteCapabilityError,
  unarchiveJob,
} from "@/features/quotes/api/archive-api";
import { createClientDraft, updateClientPartRequest } from "@/features/quotes/api/jobs-api";
import {
  archiveProject,
  assignJobToProject,
  createProject,
  dissolveProject,
  fetchProject,
  fetchProjectInvites,
  fetchProjectMemberships,
  inviteProjectMember,
  pinJob,
  pinProject,
  removeJobFromProject,
  removeProjectMember,
  unarchiveProject,
  unpinJob,
  unpinProject,
  updateProject,
} from "@/features/quotes/api/projects-api";
import { reconcileJobParts, requestExtraction } from "@/features/quotes/api/extraction-api";
import {
  cancelQuoteRequest,
  persistClientQuoteSelection,
  requestQuotes,
  setJobSelectedVendorQuoteOffer,
} from "@/features/quotes/api/quote-requests-api";
import { useOrganizationQuoteCollectionMode } from "@/features/quotes/organization-entitlements";
import {
  fetchJobVendorPreferenceContext,
  setJobVendorPreferences,
  setProjectVendorPreferences,
} from "@/features/quotes/api/vendor-preferences-api";
import { isProjectCollaborationSchemaUnavailable } from "@/features/quotes/api/shared/schema-runtime";
import { createJobsFromUploadFiles, uploadFilesToJob } from "@/features/quotes/api/uploads-api";
import { withLocalFixtureContext } from "@/features/quotes/fixture-navigation";
import {
  navigationPathAfterUploadBatch,
  uploadLocationKey,
} from "@/features/quotes/upload-batch-store";
import {
  fetchClientActivityEventsByJobIds,
  fetchClientQuoteWorkspaceByJobIds,
  fetchJobsByProject,
  fetchProjectAssigneeProfiles,
  fetchVendorCapabilityProfiles,
} from "@/features/quotes/api/workspace-access";
import { useArchiveUndo } from "@/features/quotes/archive-undo";
import { getClientItemPresentation } from "@/features/quotes/client-presentation";
import {
  logArchivedDeleteFailure,
  toArchivedDeleteError,
  withArchivedDeleteReporting,
} from "@/features/quotes/archive-delete-errors";
import {
  resolveWorkspaceProjectIdsForJob,
} from "@/features/quotes/client-workspace";
import {
  invalidateClientWorkspaceQueries,
  useClientWorkspaceData,
  useWarmClientWorkspaceNavigation,
  workspaceDetailQueryOptions,
} from "@/features/quotes/use-client-workspace-data";
import {
  formatRequestedQuoteQuantitiesInput,
  parseRequestIntake,
  validateRequestedQuoteQuantitiesInput,
  QUOTE_QUANTITIES_FORMAT_ERROR,
} from "@/features/quotes/request-intake";
import { buildClientPartRequestUpdateInput } from "@/features/quotes/rfq-metadata";
import { getSharedRequestMetadata } from "@/features/quotes/request-scenarios";
import {
  applyBulkPresetSelection,
  buildClientQuoteSelectionResult,
  buildVendorLabelMap,
  revertBulkPresetSelection,
  sanitizeBulkSelectionHistory,
  sortQuoteOptionsForPreset,
  summarizeSelectedQuoteOptions,
  summarizeQuoteDiagnostics,
  type BulkSelectionChange,
  type ClientQuoteSelectionOption,
  type QuotePreset,
} from "@/features/quotes/selection";
import { logQuoteFetchDiagnostics } from "@/features/quotes/quote-chart-diagnostics";
import {
  currentPackageId,
  buildClientComparisonDiagnostics,
  buildClientQuoteComparisonOptions,
  buildClientSourcingResult,
  resolveWorkspaceSelectionIds,
  resolveWorkspaceStoredQuoteSelection,
  type ClientSourcingResult,
} from "@/features/quotes/sourcing-result";
import type {
  ClientPartRequestUpdateInput,
  ClientQuoteWorkspaceItem,
  QuoteDataStatus,
  QuoteDiagnostics,
} from "@/features/quotes/types";
import { buildProjectNameFromLabels, normalizeUploadStem } from "@/features/quotes/upload-groups";
import { useClientJobFilePicker } from "@/features/quotes/use-client-job-file-picker";
import { readExcludedVendorKeys, toggleExcludedVendorKey } from "@/features/quotes/vendor-exclusions";
import { useWorkspaceNavigationModel } from "@/features/quotes/use-workspace-navigation-model";
import {
  createWorkspaceAccessScope,
  prefetchPartPage,
  prefetchProjectPage,
  stableJobIds,
  workspaceQueryKeys,
} from "@/features/quotes/workspace-navigation";
import {
  buildRequirementDraft,
} from "@/features/quotes/utils";
import { clientWorkspaceItemsNeedPolling } from "@/features/quotes/client-workspace-polling";
import type { ActivityLogEntry } from "@/components/quotes/ActivityLog";
import type { VendorName } from "@/integrations/supabase/types";

const EMPTY_QUOTE_DIAGNOSTICS: QuoteDiagnostics = {
  rawQuoteRowCount: 0,
  rawOfferCount: 0,
  plottableOfferCount: 0,
  excludedOfferCount: 0,
  excludedOffers: [],
  excludedReasonCounts: [],
};

export type JobFilter = "all" | "needs_attention" | "quoting" | "published";

export const clientFilterOptions: { id: JobFilter; label: string }[] = [
  { id: "all", label: "All parts" },
  { id: "needs_attention", label: "Needs attention" },
  { id: "quoting", label: "Quoting" },
  { id: "published", label: "Published" },
];

function matchesJobFilter(status: string, filter: JobFilter) {
  switch (filter) {
    case "needs_attention":
      return status === "needs_spec_review" || status === "internal_review";
    case "quoting":
      return status === "quoting";
    case "published":
      return status === "published";
    case "all":
    default:
      return true;
  }
}

export function useClientProjectController() {
  const { projectId = "" } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { user, activeMembership, isPlatformAdmin, signOut, isAuthInitializing, isVerifiedAuth } = useAppSession();
  const quoteCollectionMode = useOrganizationQuoteCollectionMode(
    activeMembership?.organizationId,
  );
  const [activeFilter, setActiveFilter] = useState<JobFilter>("all");
  const [focusedJobId, setFocusedJobId] = useState<string | null>(null);
  const [isInspectorOpen, setIsInspectorOpen] = useState(true);
  const [showAddPart, setShowAddPart] = useState(false);
  const [showRename, setShowRename] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  const [showDissolve, setShowDissolve] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [selectedOfferOverrides, setSelectedOfferOverrides] = useState<Record<string, string | null>>({});
  const [lastBulkAction, setLastBulkAction] = useState<BulkSelectionChange[]>([]);
  const [activePreset, setActivePreset] = useState<QuotePreset | null>(null);
  const [projectDueByDate, setProjectDueByDate] = useState<string | null>(null);
  const [excludedVendorKeysByJobId, setExcludedVendorKeysByJobId] = useState<Record<string, VendorName[]>>({});
  const [requestDraftsByJobId, setRequestDraftsByJobId] = useState<Record<string, ClientPartRequestUpdateInput>>({});
  const [quoteQuantityInputsByJobId, setQuoteQuantityInputsByJobId] = useState<Record<string, string>>({});
  const isRequestProjectQuotesLockedRef = useRef(false);
  const isCancelQuoteRequestLockedRef = useRef(false);
  const isMobile = useIsMobile();
  const registerArchiveUndo = useArchiveUndo();
  const projectCollaborationUnavailable = isProjectCollaborationSchemaUnavailable();
  const workspaceAccessScope = createWorkspaceAccessScope({
    userId: user?.id,
    organizationId: activeMembership?.organizationId,
    role: activeMembership?.role,
  });
  const focusedJobSearchParam = searchParams.get("part");

  const setFocusedProjectPart = (jobId: string | null) => {
    const nextSearchParams = new URLSearchParams(searchParams);

    if (jobId) {
      nextSearchParams.set("part", jobId);
    } else {
      nextSearchParams.delete("part");
    }

    setSearchParams(nextSearchParams, { replace: true });
  };

  useEffect(() => {
    if (!focusedJobId) {
      setMobileDrawerOpen(false);
      return;
    }

    setMobileDrawerOpen(isMobile);
  }, [focusedJobId, isMobile]);

  const {
    accessibleProjects,
    accessibleJobs,
    accessibleProjectsQuery,
    accessibleJobsQuery,
    accessibleJobsById,
    projectJobMemberships,
    projectJobMembershipsQuery,
    sidebarPinsQuery,
    archivedProjectsQuery,
    archivedJobsQuery,
    summariesByJobId,
  } = useClientWorkspaceData({
    enabled: Boolean(user),
    accessScope: workspaceAccessScope,
    projectCollaborationUnavailable,
  });
  const safeProjectJobMembershipsQuery = projectJobMembershipsQuery ?? {
    isFetching: false,
    isSuccess: projectCollaborationUnavailable || projectJobMemberships.length > 0 || accessibleJobs.length === 0,
  };
  const navigationModel = useWorkspaceNavigationModel({
    accessScope: workspaceAccessScope,
    accessibleJobs,
    accessibleProjects,
    projectJobMemberships,
    summariesByJobId,
    accessibleJobsQuery,
    accessibleProjectsQuery,
    projectJobMembershipsQuery: safeProjectJobMembershipsQuery,
    projectCollaborationUnavailable,
  });
  const sidebarProjects = navigationModel.sidebarProjects;
  const sidebarProjectIdsByJobId = navigationModel.partToProjectIds;
  const canLoadRemoteProjectData =
    Boolean(user) && !projectCollaborationUnavailable;
  const projectQuery = useQuery({
    queryKey: workspaceQueryKeys.project(projectId, workspaceAccessScope),
    queryFn: () => fetchProject(projectId),
    enabled: canLoadRemoteProjectData,
    ...workspaceDetailQueryOptions,
  });
  const jobsKey = workspaceQueryKeys.projectJobs(projectId, workspaceAccessScope);
  const projectJobsQuery = useQuery({
    queryKey: jobsKey,
    queryFn: () => fetchJobsByProject(projectId),
    enabled: canLoadRemoteProjectData,
    ...workspaceDetailQueryOptions,
  });
  const projectMembershipsQuery = useQuery({
    queryKey: ["project-memberships", projectId, workspaceAccessScope],
    queryFn: () => fetchProjectMemberships(projectId),
    enabled: canLoadRemoteProjectData && showMembers,
  });
  const projectAssigneesQuery = useQuery({
    queryKey: workspaceQueryKeys.projectAssignees(
      projectId,
      workspaceAccessScope,
    ),
    queryFn: () => fetchProjectAssigneeProfiles(projectId),
    enabled: canLoadRemoteProjectData,
    ...workspaceDetailQueryOptions,
  });
  const projectInvitesQuery = useQuery({
    queryKey: ["project-invites", projectId, workspaceAccessScope],
    queryFn: () => fetchProjectInvites(projectId),
    enabled: canLoadRemoteProjectData && showMembers,
  });
  const projectJobs = useMemo(() => projectJobsQuery.data ?? [], [projectJobsQuery.data]);
  const projectAssigneesByUserId = useMemo(
    () =>
      projectAssigneesQuery.isSuccess
        ? new Map(projectAssigneesQuery.data.map((profile) => [profile.userId, profile]))
        : null,
    [projectAssigneesQuery.data, projectAssigneesQuery.isSuccess],
  );
  const projectJobMembershipsByCompositeKey = useMemo(
    () =>
      projectJobMembershipsQuery.isSuccess
        ? new Map(
            projectJobMembershipsQuery.data.map((membership) => [
              `${membership.project_id}:${membership.job_id}`,
              membership,
            ]),
          )
        : null,
    [projectJobMembershipsQuery.data, projectJobMembershipsQuery.isSuccess],
  );
  const projectAssigneeLookupReady =
    projectAssigneesQuery.isSuccess && projectJobMembershipsQuery.isSuccess;
  const projectAssigneeLookupFailed =
    projectAssigneesQuery.isError || projectJobMembershipsQuery.isError;
  const projectJobIds = useMemo(() => stableJobIds(projectJobs.map((job) => job.id)), [projectJobs]);
  const workspaceKey = workspaceQueryKeys.clientQuoteWorkspace(projectJobIds, workspaceAccessScope);
  const projectWorkspaceItemsQuery = useQuery({
    queryKey: workspaceKey,
    queryFn: () => fetchClientQuoteWorkspaceByJobIds(projectJobIds),
    enabled: Boolean(user) && projectJobIds.length > 0,
    refetchInterval: (query) =>
      clientWorkspaceItemsNeedPolling(query.state.data as ClientQuoteWorkspaceItem[] | undefined)
        ? 5000
        : false,
    ...workspaceDetailQueryOptions,
  });
  const projectActivityQuery = useQuery({
    queryKey: workspaceQueryKeys.clientActivity(
      projectJobIds,
      workspaceAccessScope,
    ),
    queryFn: () => fetchClientActivityEventsByJobIds(projectJobIds),
    enabled: Boolean(user) && projectJobIds.length > 0,
    refetchInterval: () =>
      clientWorkspaceItemsNeedPolling(projectWorkspaceItemsQuery.data) ? 5000 : false,
    ...workspaceDetailQueryOptions,
  });
  const vendorCapabilityProfilesQuery = useQuery({
    queryKey: ["vendor-capability-profiles"],
    queryFn: fetchVendorCapabilityProfiles,
    enabled: Boolean(user),
    staleTime: 15 * 60 * 1000,
  });
  const workspaceItemsByJobId = useMemo(
    () => new Map((projectWorkspaceItemsQuery.data ?? []).map((item) => [item.job.id, item])),
    [projectWorkspaceItemsQuery.data],
  );
  const activityEventsByJobId = useMemo(
    () => groupClientActivityEventsByJobId(projectActivityQuery.data ?? []),
    [projectActivityQuery.data],
  );
  const currentSelectedOfferIdsByJobId = useMemo(
    () =>
      Object.fromEntries(
        projectJobs.map((job) => {
          const workspaceItem = workspaceItemsByJobId.get(job.id);
          const { selectedOfferId, selectedPublishedOptionId } = resolveWorkspaceSelectionIds(
            workspaceItem,
            selectedOfferOverrides[job.id] ?? job.selected_vendor_quote_offer_id,
          );
          const selectedPublishedOfferId = workspaceItem?.publishedQuoteOptions?.find(
            (option) => option.id === selectedPublishedOptionId,
          )?.source_vendor_quote_offer_id;

          return [
            job.id,
            selectedPublishedOfferId ?? selectedOfferId ?? null,
          ];
        }),
      ),
    [projectJobs, selectedOfferOverrides, workspaceItemsByJobId],
  );
  const buildProjectQuotes = useCallback(
    (now: Date) =>
      Object.fromEntries(
        projectJobIds.map((jobId) => {
          const workspaceItem = workspaceItemsByJobId.get(jobId);

          if (!workspaceItem?.part) {
            return [
              jobId,
              {
                options: [] as ClientQuoteSelectionOption[],
                diagnostics: workspaceItem?.quoteDiagnostics ?? EMPTY_QUOTE_DIAGNOSTICS,
              },
            ];
          }

          const requestedByDate =
            requestDraftsByJobId[jobId]?.requestedByDate ??
            workspaceItem.summary?.requestedByDate ??
            workspaceItem.job.requested_by_date ??
            projectDueByDate ??
            null;
          const vendorLabels = buildVendorLabelMap(
            workspaceItem.part.vendorQuotes.map((quote) => quote.vendor),
          );
          const selectionResult = buildClientQuoteSelectionResult({
            vendorQuotes: workspaceItem.part.vendorQuotes,
            publishedOptions: workspaceItem.publishedQuoteOptions,
            now,
            requestedByDate,
            excludedVendorKeys: excludedVendorKeysByJobId[jobId] ?? [],
            vendorLabels,
          });

          return [
            jobId,
            {
              ...selectionResult,
              options: sortQuoteOptionsForPreset(
                selectionResult.options,
                "cheapest",
              ),
            },
          ];
        }),
      ) as Record<
        string,
        {
          options: ClientQuoteSelectionOption[];
          diagnostics: QuoteDiagnostics;
        }
      >,
    [excludedVendorKeysByJobId, projectDueByDate, projectJobIds, requestDraftsByJobId, workspaceItemsByJobId],
  );
  const rawQuoteSelectionResultsByJobId = useExpiringQuoteResults(buildProjectQuotes);
  const sourcingResultsByJobId = useMemo(
    () =>
      Object.fromEntries(
        projectJobIds.map((jobId) => {
          const workspaceItem = workspaceItemsByJobId.get(jobId);
          const selectionResult = rawQuoteSelectionResultsByJobId[jobId];

          if (!workspaceItem?.part || !selectionResult) {
            return [jobId, null];
          }

          const result = buildClientSourcingResult({
            part: workspaceItem.part,
            profiles: vendorCapabilityProfilesQuery.data ?? [],
            liveOffers: selectionResult.options.map((option) => ({
              ...option,
              offerKey: option.key,
            })),
            automaticCollectionEnabled: quoteCollectionMode.automaticEnabled,
            capabilityDataAvailable: !vendorCapabilityProfilesQuery.isError,
          });

          if (
            vendorCapabilityProfilesQuery.isPending &&
            result.outcome !== "live_offers_available"
          ) {
            return [jobId, null];
          }

          return [jobId, result];
        }),
      ) as Record<string, ClientSourcingResult | null>,
    [
      projectJobIds,
      quoteCollectionMode.automaticEnabled,
      rawQuoteSelectionResultsByJobId,
      vendorCapabilityProfilesQuery.data,
      vendorCapabilityProfilesQuery.isError,
      vendorCapabilityProfilesQuery.isPending,
      workspaceItemsByJobId,
    ],
  );
  const quoteSelectionResultsByJobId = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(rawQuoteSelectionResultsByJobId).map(([jobId, result]) => {
          const sourcingResult = sourcingResultsByJobId[jobId];
          const liveOfferKeys = new Set(
            sourcingResult?.outcome === "live_offers_available"
              ? sourcingResult.liveOfferKeys
              : [],
          );

          return [
            jobId,
            {
              ...result,
              options: buildClientQuoteComparisonOptions({
                candidates: result.options,
                liveOfferKeys,
                publishedPackageId: currentPackageId(workspaceItemsByJobId.get(jobId)),
                publishedOptions:
                  workspaceItemsByJobId.get(jobId)?.publishedQuoteOptions ?? [],
                requestedByDate:
                  requestDraftsByJobId[jobId]?.requestedByDate ??
                  workspaceItemsByJobId.get(jobId)?.summary?.requestedByDate ??
                  workspaceItemsByJobId.get(jobId)?.job.requested_by_date ??
                  projectDueByDate ??
                  null,
              }),
            },
          ];
        }),
      ) as Record<
        string,
        {
          options: ClientQuoteSelectionOption[];
          diagnostics: QuoteDiagnostics;
        }
      >,
    [
      projectDueByDate,
      rawQuoteSelectionResultsByJobId,
      requestDraftsByJobId,
      sourcingResultsByJobId,
      workspaceItemsByJobId,
    ],
  );
  const optionsByJobId = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(quoteSelectionResultsByJobId).map(([jobId, result]) => [jobId, result.options]),
      ) as Record<string, ClientQuoteSelectionOption[]>,
    [quoteSelectionResultsByJobId],
  );
  const quoteDiagnosticsByJobId = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(quoteSelectionResultsByJobId).map(([jobId, result]) => [jobId, result.diagnostics]),
      ) as Record<string, QuoteDiagnostics>,
    [quoteSelectionResultsByJobId],
  );
  const storedSelections = useMemo(
    () =>
      Object.fromEntries(
        projectJobIds.map((jobId) => [
          jobId,
          resolveWorkspaceStoredQuoteSelection(
            optionsByJobId[jobId] ?? [],
            workspaceItemsByJobId.get(jobId),
            currentSelectedOfferIdsByJobId[jobId],
          ),
        ]),
      ),
    [currentSelectedOfferIdsByJobId, optionsByJobId, projectJobIds, workspaceItemsByJobId],
  );
  const storedOptionsByJobId = useMemo(
    () => Object.fromEntries(projectJobIds.map((id) => [id, storedSelections[id].selectedOption])),
    [projectJobIds, storedSelections],
  );
  const filteredJobs = useMemo(
    () => projectJobs.filter((job) => matchesJobFilter(job.status, activeFilter)),
    [activeFilter, projectJobs],
  );
  const focusedJob = useMemo(
    () => filteredJobs.find((job) => job.id === focusedJobId) ?? null,
    [filteredJobs, focusedJobId],
  );
  const focusedWorkspaceItem = focusedJob ? workspaceItemsByJobId.get(focusedJob.id) ?? null : null;
  const focusedVendorPreferenceQuery = useQuery({
    queryKey: ["job-vendor-preferences", focusedJobId],
    queryFn: async () => {
      if (!focusedJobId) {
        throw new Error("Select a part before loading vendor preferences.");
      }

      return fetchJobVendorPreferenceContext(focusedJobId);
    },
    enabled: Boolean(focusedJobId),
    ...workspaceDetailQueryOptions,
  });
  let focusedVendorPreferencesErrorMessage: string | null = null;
  if (focusedVendorPreferenceQuery.error) {
    focusedVendorPreferencesErrorMessage = getUserFacingErrorMessage(
      focusedVendorPreferenceQuery.error,
      "Failed to load vendor preference controls.",
    );
  }
  const focusedSummary =
    focusedWorkspaceItem?.summary ?? (focusedJob ? summariesByJobId.get(focusedJob.id) ?? null : null);
  const { selectionKey, selectionScope, pendingSelection, isSavingAny, uncertainChoice, hasUncertainChoice, assertConfirmed, recordUncertainSave } =
    useQuoteSelectionQueue(workspaceAccessScope, focusedJobId);
  const isSavingProjectSelection = isSavingAny(projectJobIds);
  const uncertainProjectChoice = hasUncertainChoice(projectJobIds);
  // A failed invalidation can leave the old offer cached. Ordinary background
  // refresh failures do not invalidate previously confirmed choices.
  const readUnconfirmed = Boolean(
    (queryClient.getQueryState(jobsKey)?.isInvalidated &&
      (projectJobsQuery.isFetching || projectJobsQuery.isPaused || projectJobsQuery.isRefetchError)) ||
    (queryClient.getQueryState(workspaceKey)?.isInvalidated &&
      (projectWorkspaceItemsQuery.isFetching || projectWorkspaceItemsQuery.isPaused || projectWorkspaceItemsQuery.isRefetchError)),
  );
  // The buyer can switch rows while a save is in flight. Track each job,
  // including those outside the currently focused comparison.
  const receiptsKey = useMemo(() => projectReceiptsKey(workspaceAccessScope), [workspaceAccessScope]);
  const { data: receipts } = useQuery<ProjectReceipts>({
    queryKey: receiptsKey, queryFn: skipToken, gcTime: Infinity,
  });
  const mismatched = useMemo(() => new Set(projectJobIds.filter((id) => {
    const expected = receipts?.[id];
    return expected && (readUnconfirmed || !matchesReceipt(expected, workspaceItemsByJobId.get(id)));
  })), [projectJobIds, receipts, readUnconfirmed, workspaceItemsByJobId]);
  useEffect(() => {
    if (!receipts || !Object.keys(receipts).length) return;
    // The same job may appear in several cached job sets. A fresh read in
    // one project cannot verify another project's old or in-flight snapshot.
    const snapshots = queryClient.getQueryCache().findAll({
      queryKey: ["client-quote-workspace", workspaceAccessScope],
    });
    const verified = projectJobIds.filter((id) => receipts[id] && !mismatched.has(id) &&
      snapshots.every(({ queryKey, state }) => {
        if (!Array.isArray(queryKey[2]) || !queryKey[2].includes(id)) return true;
        const items = state.data as ClientQuoteWorkspaceItem[] | undefined;
        return state.fetchStatus === "idle" && (!items ||
          matchesReceipt(receipts[id], items.find((item) => item.job.id === id)));
      }));
    if (!verified.length) return;
    queryClient.setQueryData<ProjectReceipts>(receiptsKey, (current) => {
      if (!current) return;
      const next = { ...current };
      for (const id of verified) {
        if (current[id]?.id === receipts[id].id) delete next[id];
      }
      return next;
    });
  }, [mismatched, projectJobIds, queryClient, receipts, receiptsKey, workspaceAccessScope]);
  const projectSelectionNeedsRefresh = readUnconfirmed || mismatched.size > 0;
  const focusedNeedsRefresh = readUnconfirmed || Boolean(focusedJobId && mismatched.has(focusedJobId));
  // Both project totals and the sourcing filter must start from confirmed
  // choices. Keep the optimistic highlight local to the focused comparison.
  const selectedOptionsByJobId = isSavingProjectSelection || uncertainProjectChoice || projectSelectionNeedsRefresh
    ? Object.fromEntries(projectJobIds.map((id) => [
        id,
        readUnconfirmed || mismatched.has(id) || isSavingAny([id]) || hasUncertainChoice([id]) ? null : storedOptionsByJobId[id],
      ]))
    : storedOptionsByJobId;
  const projectSelectionSummary = useMemo(
    () => summarizeSelectedQuoteOptions(projectJobIds.map((jobId) => selectedOptionsByJobId[jobId])),
    [projectJobIds, selectedOptionsByJobId],
  );
  const focusedOptions = focusedJob ? optionsByJobId[focusedJob.id] ?? [] : [];
  const focusedQuoteOptions = uncertainChoice || pendingSelection || focusedNeedsRefresh
    ? focusedOptions.map((option) => ({ ...option, quoteUrl: null }))
    : focusedOptions;
  const confirmedOption = focusedJob ? selectedOptionsByJobId[focusedJob.id] ?? null : null;
  const focusedSelectedOption = pendingSelection && !uncertainChoice
    ? focusedQuoteOptions.find((option) => option.isSelectable && option.key === pendingSelection.key) ?? null
    : confirmedOption;
  const previousSelectionUnavailable = Boolean(
    !pendingSelection && !focusedNeedsRefresh && focusedJob && storedSelections[focusedJob.id]?.previousSelectionUnavailable,
  );
  const focusedSourcingResult = focusedJob
    ? sourcingResultsByJobId[focusedJob.id] ?? null
    : null;
  const rawFocusedDiagnostics = focusedJob
    ? quoteDiagnosticsByJobId[focusedJob.id] ?? focusedWorkspaceItem?.quoteDiagnostics ?? EMPTY_QUOTE_DIAGNOSTICS
    : EMPTY_QUOTE_DIAGNOSTICS;
  const focusedQuoteDiagnostics = useMemo(
    () => buildClientComparisonDiagnostics(rawFocusedDiagnostics, focusedWorkspaceItem),
    [rawFocusedDiagnostics, focusedWorkspaceItem],
  );
  const focusedQuoteDataStatus: QuoteDataStatus =
    focusedWorkspaceItem?.quoteDataStatus === "schema_unavailable"
      ? "schema_unavailable"
      : focusedWorkspaceItem?.quoteDataStatus === "invalid_for_plotting" ||
          (focusedQuoteDiagnostics.rawQuoteRowCount > 0 &&
            focusedQuoteOptions.length === 0 &&
            focusedQuoteDiagnostics.excludedOfferCount > 0)
        ? "invalid_for_plotting"
        : "available";
  const focusedQuoteDataMessage =
    focusedQuoteDataStatus === "schema_unavailable"
      ? focusedWorkspaceItem?.quoteDataMessage ?? null
      : focusedQuoteDataStatus === "invalid_for_plotting"
        ? summarizeQuoteDiagnostics(focusedQuoteDiagnostics)
        : null;
  const sharedRequestSummary = useMemo(
    () => getSharedRequestMetadata(projectJobs.map((job) => summariesByJobId.get(job.id) ?? null)),
    [projectJobs, summariesByJobId],
  );
  const projectSummary =
    accessibleProjectsQuery.data?.find((project) => project.project.id === projectId) ?? null;
  const projectPartCount = projectSummary?.partCount ?? projectJobs.length;
  // No default: the rename control stays hidden until the role is known.
  const canRenameProject =
    projectSummary?.currentUserRole === "owner" || projectSummary?.currentUserRole === "editor";
  const canManageMembers = (projectSummary?.currentUserRole ?? "editor") === "owner";
  const canDissolveProject = canManageMembers;
  const focusedDraft = focusedJob ? requestDraftsByJobId[focusedJob.id] ?? null : null;
  const focusedRequestedByDate =
    focusedJob && focusedWorkspaceItem
      ? requestDraftsByJobId[focusedJob.id]?.requestedByDate ??
        focusedWorkspaceItem.summary?.requestedByDate ??
        focusedWorkspaceItem.job.requested_by_date ??
        projectDueByDate ??
        null
      : focusedJob
        ? requestDraftsByJobId[focusedJob.id]?.requestedByDate ??
          focusedSummary?.requestedByDate ??
          focusedJob.requested_by_date ??
          projectDueByDate ??
          null
        : null;
  const focusedQuoteQuantityInput = focusedJob ? quoteQuantityInputsByJobId[focusedJob.id] ?? "" : "";
  const focusedActivityEntries = useMemo<ActivityLogEntry[]>(() => {
    if (!focusedJob) {
      return [];
    }

    return buildActivityLogEntries(activityEventsByJobId.get(focusedJob.id) ?? []);
  }, [activityEventsByJobId, focusedJob]);

  const newJobFilePicker = useClientJobFilePicker({
    isSignedIn: Boolean(user),
    isVerifiedAuth,
    organizationId: projectQuery.data?.organization_id,
    userId: user?.id,
    onRequireAuth: () => navigate("/?auth=signin"),
    acceptCadPackages: isCadPackageImportEnabled(),
    onFilesSelected: async (files, cadPackages) => {
      const locationAtStart = uploadLocationKey();
      const result = await createJobsFromUploadFiles({
        files,
        cadPackages,
        projectId,
      });

      await invalidateClientWorkspaceQueries(queryClient, { projectId });
      const path = navigationPathAfterUploadBatch(result, locationAtStart);
      if (path) {
        navigate(withLocalFixtureContext(path));
      }
    },
  });

  const attachFilesPicker = useClientJobFilePicker({
    rejectCadPackages: true,
    isSignedIn: Boolean(user),
    isVerifiedAuth,
    organizationId: focusedWorkspaceItem?.job.organization_id,
    userId: user?.id,
    onRequireAuth: () => navigate("/?auth=signin"),
    onFilesSelected: async (files) => {
      if (!focusedJobId) {
        throw new Error("Select a line item before uploading a revision.");
      }

      const workspaceItem = workspaceItemsByJobId.get(focusedJobId) ?? null;
      const normalizedStem = workspaceItem?.part?.normalized_key;

      if (!normalizedStem) {
        throw new Error("This line item is not ready for attachments yet.");
      }

      const invalid = files.find((file) => normalizeUploadStem(file.name) !== normalizedStem);

      if (invalid) {
        throw new Error(`"${invalid.name}" does not match this line item's filename stem.`);
      }

      const uploadSummary = await uploadFilesToJob(focusedJobId, files);

      if (uploadSummary.uploadedCount > 0 || uploadSummary.reusedCount > 0) {
        await reconcileJobParts(focusedJobId);
        await requestExtraction(focusedJobId);
      }

      await invalidateClientWorkspaceQueries(queryClient, {
        projectId,
        clientQuoteWorkspaceJobIds: projectJobIds,
      });

      if (uploadSummary.uploadedCount > 0 || uploadSummary.reusedCount > 0) {
        toast.success("Files attached to line item.");
      }
    },
  });

  const projectOrganizationId = projectQuery.data?.organization_id ?? null;
  const addPartsIntent = searchParams.get("addParts") === "1";
  const addPartsOpenedRef = useRef(false);
  useEffect(() => {
    if (!addPartsIntent) {
      addPartsOpenedRef.current = false;
      return;
    }
    if (!projectOrganizationId || addPartsOpenedRef.current) {
      return;
    }
    addPartsOpenedRef.current = true;
    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.delete("addParts");
    setSearchParams(nextSearchParams, { replace: true });
    void newJobFilePicker.openFilePicker();
  }, [addPartsIntent, newJobFilePicker, projectOrganizationId, searchParams, setSearchParams]);

  const updateProjectMutation = useMutation({
    // Resend the stored description so a rename never clears it.
    mutationFn: (name: string) =>
      updateProject({ projectId, name, description: projectQuery.data?.description ?? undefined }),
    onSuccess: async () => {
      toast.success("Project updated.");
      setShowRename(false);
      await invalidateClientWorkspaceQueries(queryClient, { projectId });
    },
    onError: (error: Error) => {
      toast.error(error.message || "Failed to update project.");
    },
  });

  const archiveProjectMutation = useMutation({
    mutationFn: () => archiveProject(projectId),
    onSuccess: async () => {
      await invalidateClientWorkspaceQueries(queryClient, { projectId });
      registerArchiveUndo({
        label: "Project",
        undo: async () => {
          await unarchiveProject(projectId);
          await invalidateClientWorkspaceQueries(queryClient, { projectId });
        },
      });
      navigate("/");
    },
    onError: (error: Error) => {
      toast.error(error.message || "Failed to delete project.");
    },
  });

  const dissolveProjectMutation = useMutation({
    mutationFn: () => dissolveProject(projectId),
    onSuccess: async () => {
      toast.success("Project dissolved.");
      await invalidateClientWorkspaceQueries(queryClient, { projectId });
      navigate("/");
    },
    onError: (error: Error) => {
      toast.error(error.message || "Failed to dissolve project.");
    },
  });

  const removeProjectMemberMutation = useMutation({
    mutationFn: removeProjectMember,
    onSuccess: async () => {
      toast.success("Member removed.");
      await invalidateClientWorkspaceQueries(queryClient, {
        projectId,
        includeProjectMemberships: true,
      });
    },
    onError: (error: Error) => {
      toast.error(error.message || "Failed to remove member.");
    },
  });

  const saveRequestMutation = useMutation({
    mutationFn: (input: ClientPartRequestUpdateInput) => updateClientPartRequest(input),
    onSuccess: async () => {
      await invalidateClientWorkspaceQueries(queryClient, {
        projectId,
        clientQuoteWorkspaceJobIds: projectJobIds,
      });
      toast.success("Line item updated.");
    },
    onError: (error: Error) => {
      toast.error(error.message || "Failed to update line item.");
    },
  });
  const saveProjectVendorPreferencesMutation = useMutation({
    mutationFn: (input: { jobId: string; includedVendors: VendorName[]; excludedVendors: VendorName[] }) =>
      setProjectVendorPreferences({
        projectId,
        includedVendors: input.includedVendors,
        excludedVendors: input.excludedVendors,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["job-vendor-preferences"],
      });
    },
    onError: (error: Error) => {
      toast.error(error.message || "Failed to save project vendor preferences.");
    },
  });
  const saveJobVendorPreferencesMutation = useMutation({
    mutationFn: (input: { jobId: string; includedVendors: VendorName[]; excludedVendors: VendorName[] }) =>
      setJobVendorPreferences({
        jobId: input.jobId,
        includedVendors: input.includedVendors,
        excludedVendors: input.excludedVendors,
      }),
    onSuccess: async (_result, variables) => {
      await queryClient.invalidateQueries({
        queryKey: ["job-vendor-preferences", variables.jobId],
      });
    },
    onError: (error: Error) => {
      toast.error(error.message || "Failed to save part vendor preferences.");
    },
  });

  const requestProjectQuotesMutation = useMutation({
    mutationFn: ({ jobIds }: { jobIds: string[] }) => {
      if (!quoteCollectionMode.automaticEnabled) {
        throw new Error("Automatic quote collection is not enabled for this organization.");
      }

      return requestQuotes(jobIds);
    },
    onSuccess: async (results, variables) => {
      const jobIds = variables.jobIds;
      await invalidateClientWorkspaceQueries(queryClient, {
        projectId,
        clientQuoteWorkspaceJobIds: projectJobIds.length > 0 ? projectJobIds : jobIds,
      });

      const acceptedCount = results.filter((result) => result.accepted).length;
      const createdCount = results.filter((result) => result.created).length;
      const blockedCount = results.length - acceptedCount;

      if (acceptedCount === 0) {
        toast.error(results[0]?.reason || "No quote requests could be started.");
        return;
      }

      if (createdCount === 0) {
        toast.success(
          `Quote request${acceptedCount === 1 ? " is" : "s are"} already in progress for ${acceptedCount} part${acceptedCount === 1 ? "" : "s"}.`,
        );
        return;
      }

      if (blockedCount > 0) {
        toast.success(
          `Queued ${createdCount} quote request${createdCount === 1 ? "" : "s"} and skipped ${blockedCount} part${blockedCount === 1 ? "" : "s"}.`,
        );
        return;
      }

      toast.success(
        `Queued ${createdCount} quote request${createdCount === 1 ? "" : "s"} for this project.`,
      );
    },
    onError: (error: Error) => {
      toast.error(error.message || "Failed to request project quotes.");
    },
  });

  const cancelQuoteRequestMutation = useMutation({
    mutationFn: (requestId: string) => cancelQuoteRequest(requestId),
    onSuccess: async (result) => {
      await invalidateClientWorkspaceQueries(queryClient, {
        projectId,
        clientQuoteWorkspaceJobIds: projectJobIds,
      });

      if (!result.accepted) {
        toast.error(result.reason || "Quote request could not be canceled.");
        return;
      }

      toast.success("Quote request canceled.");
    },
    onError: (error: Error) => {
      toast.error(error.message || "Failed to cancel quote request.");
    },
  });

  const resolveSidebarProjectIdsForJob = (job: {
    id: string;
    project_id: string | null;
    source: string;
  }) => {
    return resolveWorkspaceProjectIdsForJob({
      job,
      sidebarProjectIdsByJobId,
    });
  };

  useWarmClientWorkspaceNavigation({
    enabled: Boolean(user),
    accessScope: workspaceAccessScope,
    canPrefetchProjects: !projectCollaborationUnavailable,
    projects: sidebarProjects,
    jobs: navigationModel.parts,
    pinnedProjectIds: sidebarPinsQuery.data?.projectIds ?? [],
    pinnedJobIds: sidebarPinsQuery.data?.jobIds ?? [],
    resolveProjectIdsForJob: (job) => resolveSidebarProjectIdsForJob(job),
    activeProjectId: projectId,
  });

  useEffect(() => {
    logQuoteFetchDiagnostics({
      quoteDataStatus: focusedQuoteDataStatus,
      diagnostics: rawFocusedDiagnostics,
    });
  }, [focusedQuoteDataStatus, rawFocusedDiagnostics]);

  useEffect(() => {
    if (filteredJobs.length === 0) {
      setFocusedJobId(null);
      return;
    }

    if (focusedJobId && !filteredJobs.some((job) => job.id === focusedJobId)) {
      setFocusedJobId(null);
    }
  }, [filteredJobs, focusedJobId]);

  useEffect(() => {
    if (!focusedJobSearchParam) {
      return;
    }

    if (!projectJobs.some((job) => job.id === focusedJobSearchParam)) {
      return;
    }

    setFocusedJobId((current) => (current === focusedJobSearchParam ? current : focusedJobSearchParam));
    setIsInspectorOpen(true);
    setMobileDrawerOpen(isMobile);
  }, [focusedJobSearchParam, isMobile, projectJobs]);

  useEffect(() => {
    if (!focusedJobId) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }

      const target = event.target;

      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT")
      ) {
        return;
      }

      setFocusedJobId(null);
      setMobileDrawerOpen(false);
      setIsInspectorOpen(true);
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [focusedJobId]);

  useEffect(() => {
    if ((projectWorkspaceItemsQuery.data ?? []).length === 0) {
      return;
    }

    setExcludedVendorKeysByJobId((current) => {
      const next = { ...current };

      projectWorkspaceItemsQuery.data?.forEach((item) => {
        next[item.job.id] = readExcludedVendorKeys(item.job.id);
      });

      return next;
    });

    setRequestDraftsByJobId((current) => {
      const next = { ...current };

      projectWorkspaceItemsQuery.data?.forEach((item) => {
        if (!item.part) {
          return;
        }

        const requirement = buildRequirementDraft(item.part, {
          requested_service_kinds: item.job.requested_service_kinds ?? [],
          primary_service_kind: item.job.primary_service_kind ?? null,
          service_notes: item.job.service_notes ?? null,
          requested_quote_quantities: item.job.requested_quote_quantities ?? [],
          requested_by_date: item.job.requested_by_date ?? null,
        });

        next[item.job.id] = buildClientPartRequestUpdateInput(item.job.id, requirement);
      });

      return next;
    });

    setQuoteQuantityInputsByJobId((current) => {
      const next = { ...current };

      projectWorkspaceItemsQuery.data?.forEach((item) => {
        if (!item.part) {
          return;
        }

        const requirement = buildRequirementDraft(item.part, {
          requested_service_kinds: item.job.requested_service_kinds ?? [],
          primary_service_kind: item.job.primary_service_kind ?? null,
          service_notes: item.job.service_notes ?? null,
          requested_quote_quantities: item.job.requested_quote_quantities ?? [],
          requested_by_date: item.job.requested_by_date ?? null,
        });

        next[item.job.id] = formatRequestedQuoteQuantitiesInput(requirement.quoteQuantities);
      });

      return next;
    });
  }, [projectWorkspaceItemsQuery.data]);

  useEffect(() => {
    if (projectQuery.data) {
      setProjectName(projectQuery.data.name);
    }
  }, [projectQuery.data]);

  useEffect(() => {
    if (isAuthInitializing || user) {
      return;
    }

    recordWorkspaceSessionDiagnostic(
      "warn",
      "client-project.redirect.unauthenticated",
      "Redirecting to sign-in after startup auth resolution completed without a user.",
      {
        projectId,
      },
    );
    navigate("/?auth=signin", { replace: true });
  }, [isAuthInitializing, navigate, projectId, user]);

  const handlePinProject = async (targetProjectId: string) => {
    try {
      await pinProject(targetProjectId);
      await queryClient.invalidateQueries({ queryKey: ["sidebar-pins"] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to pin project.");
      throw error;
    }
  };

  const handleUnpinProject = async (targetProjectId: string) => {
    try {
      await unpinProject(targetProjectId);
      await queryClient.invalidateQueries({ queryKey: ["sidebar-pins"] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to unpin project.");
      throw error;
    }
  };

  const handlePinPart = async (targetJobId: string) => {
    try {
      await pinJob(targetJobId);
      await queryClient.invalidateQueries({ queryKey: ["sidebar-pins"] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to pin part.");
      throw error;
    }
  };

  const handleUnpinPart = async (targetJobId: string) => {
    try {
      await unpinJob(targetJobId);
      await queryClient.invalidateQueries({ queryKey: ["sidebar-pins"] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to unpin part.");
      throw error;
    }
  };

  const handleAssignPartToProject = async (jobId: string, targetProjectId: string) => {
    try {
      await assignJobToProject({ jobId, projectId: targetProjectId });
      await invalidateClientWorkspaceQueries(queryClient, { projectId: targetProjectId, jobId });
      toast.success("Part moved to project.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to move part.");
      throw error;
    }
  };

  const handleRemovePartFromProject = async (jobId: string, targetProjectId: string) => {
    try {
      await removeJobFromProject(jobId, targetProjectId);
      await invalidateClientWorkspaceQueries(queryClient, { projectId: targetProjectId, jobId });
      toast.success("Part removed from project.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to remove part.");
      throw error;
    }
  };

  const handleRenameProject = async (targetProjectId: string, name: string) => {
    try {
      const description = accessibleProjectsQuery.data?.find((entry) => entry.project.id === targetProjectId)?.project
        .description;
      await updateProject({ projectId: targetProjectId, name, description: description ?? undefined });
      if (targetProjectId === projectId) {
        setProjectName(name);
      }
      await invalidateClientWorkspaceQueries(queryClient, { projectId: targetProjectId });
      toast.success("Project updated.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update project.");
      throw error;
    }
  };

  const handleArchivePart = async (targetJobId: string) => {
    try {
      await archiveJob(targetJobId);
      await invalidateClientWorkspaceQueries(queryClient, { jobId: targetJobId, projectId });
      registerArchiveUndo({
        label: "Part",
        undo: async () => {
          await unarchiveJob(targetJobId);
          await invalidateClientWorkspaceQueries(queryClient, { jobId: targetJobId, projectId });
        },
      });
      if (targetJobId === focusedJobId) {
        setFocusedJobId(null);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to delete part.");
      throw error;
    }
  };

  const handleArchiveProject = async (targetProjectId: string) => {
    try {
      await archiveProject(targetProjectId);
      await invalidateClientWorkspaceQueries(queryClient, { projectId: targetProjectId });
      registerArchiveUndo({
        label: "Project",
        undo: async () => {
          await unarchiveProject(targetProjectId);
          await invalidateClientWorkspaceQueries(queryClient, { projectId: targetProjectId });
        },
      });
      if (targetProjectId === projectId) {
        navigate("/");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to delete project.");
      throw error;
    }
  };

  const handleUnarchivePart = async (targetJobId: string) => {
    try {
      await unarchiveJob(targetJobId);
      await invalidateClientWorkspaceQueries(queryClient, { jobId: targetJobId, projectId });
      toast.success("Part restored.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to restore part.");
      throw error;
    }
  };

  const handleDeleteArchivedParts = async (jobIds: string[]) => {
    const normalizedIds = [...new Set(jobIds)];

    if (normalizedIds.length === 0) {
      toast.error("No parts in Trash selected.");
      return;
    }

    try {
      const result = await deleteArchivedJobs(normalizedIds);
      await invalidateClientWorkspaceQueries(queryClient, {
        jobId: normalizedIds.length === 1 ? normalizedIds[0] : undefined,
        projectId,
      });

      if (result.failures.length === 0) {
        toast.success(
          result.deletedJobIds.length === 1
            ? "Part deleted permanently."
            : `${result.deletedJobIds.length} parts deleted permanently.`,
        );
        return;
      }

      if (result.deletedJobIds.length === 0) {
        const failure = result.failures[0];

        throw failure?.reporting
          ? withArchivedDeleteReporting(new Error(failure.message), {
              ...failure.reporting,
              partIds: failure.reporting.partIds.length > 0 ? failure.reporting.partIds : normalizedIds,
            })
          : new Error(failure?.message ?? "Failed to permanently delete parts.");
      }

      toast.error(
        `Deleted ${result.deletedJobIds.length} parts permanently, but ${result.failures.length} could not be removed.`,
      );
    } catch (error) {
      const surfacedError = toArchivedDeleteError(error);

      if (!isArchivedDeleteCapabilityError(surfacedError)) {
        logArchivedDeleteFailure({
          error,
          jobIds: normalizedIds,
          organizationId: activeMembership?.organizationId,
          userId: user?.id,
        });
      }
      toast.error(surfacedError.message);
      throw surfacedError;
    }
  };

  const handleDissolveProject = async (targetProjectId: string) => {
    try {
      await dissolveProject(targetProjectId);
      await invalidateClientWorkspaceQueries(queryClient, { projectId: targetProjectId });
      toast.success("Project dissolved.");
      if (targetProjectId === projectId) {
        navigate("/");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to dissolve project.");
      throw error;
    }
  };

  const handleCreateProjectFromSelection = async (jobIds: string[]) => {
    try {
      const labels = jobIds
        .map((selectedJobId) => {
          const job = accessibleJobsById.get(selectedJobId);
          return job ? getClientItemPresentation(job, summariesByJobId.get(selectedJobId)).title : null;
        })
        .filter((label): label is string => Boolean(label));
      const nextProjectId = await createProject({
        name: buildProjectNameFromLabels(labels),
      });

      await Promise.all(
        jobIds.map((selectedJobId) =>
          assignJobToProject({ jobId: selectedJobId, projectId: nextProjectId }),
        ),
      );
      await invalidateClientWorkspaceQueries(queryClient, {
        projectId: nextProjectId,
        clientQuoteWorkspaceJobIds: jobIds,
      });
      toast.success("Project created.");
      navigate(`/projects/${nextProjectId}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to create project.");
      throw error;
    }
  };

  const handleOpenJobDrawer = (jobId: string) => {
    setFocusedJobId(jobId);
    setMobileDrawerOpen(isMobile);
    setIsInspectorOpen(true);
    setFocusedProjectPart(jobId);
  };

  const handleClearFocusedJob = () => {
    setFocusedJobId(null);
    setMobileDrawerOpen(false);
    setIsInspectorOpen(true);
    setFocusedProjectPart(null);
  };

  const handleToggleInspector = () => {
    setIsInspectorOpen((current) => !current);
  };

  const handleToggleVendorExclusion = (
    jobId: string,
    vendorKey: VendorName,
    shouldExclude: boolean,
  ) => {
    setExcludedVendorKeysByJobId((current) => ({
      ...current,
      [jobId]: toggleExcludedVendorKey(jobId, vendorKey, shouldExclude),
    }));
  };

  const persistProjectQuoteSelection = (
    jobId: string,
    option: ClientQuoteSelectionOption,
  ) => {
    if (!option.persistedOfferId) {
      throw new Error("This quote option is not ready to select yet.");
    }

    return persistClientQuoteSelection({
      jobId,
      target: option.selectionTarget ?? {
        kind: "vendor_quote_offer",
        offerId: option.persistedOfferId,
      },
    });
  };

  const selectOfferMutation = useMutation({
    mutationKey: selectionKey,
    scope: { id: selectionScope },
    mutationFn: (option: ClientQuoteSelectionOption) => {
      if (!focusedJobId) throw new Error("Choose a project part first.");
      assertConfirmed();
      assertQuoteStillValid(option);
      return persistProjectQuoteSelection(focusedJobId, option);
    },
    onSettled: async (result, error, option) => {
      if (!focusedJobId) return;
      recordUncertainSave(error);
      const target = option.selectionTarget;
      if (!error && result && target?.kind === "published_quote_option") {
        const receipt = { id: result, package_id: target.packageId, option_id: target.optionId };
        supersedePendingReceipt(queryClient, workspaceAccessScope, focusedJobId, receipt);
        queryClient.setQueryData<ProjectReceipts>(receiptsKey, (current) => ({ ...current, [focusedJobId]: receipt }));
      }
      await confirmQuoteSelection(queryClient, workspaceAccessScope, focusedJobId, projectId);
      // Discard any earlier bulk override and use the refreshed saved choice.
      setSelectedOfferOverrides((current) => {
        if (!(focusedJobId in current)) return current;
        const next = { ...current };
        delete next[focusedJobId];
        return next;
      });
      if (error) toast.error(error.message || "Failed to update selected quote.");
    },
  });
  const handleSelectQuoteOption = (option: ClientQuoteSelectionOption) => {
    if (focusedJobId && !uncertainChoice && option.isSelectable) selectOfferMutation.mutate(option);
  };

  const handleRevertBulk = async () => {
    if (lastBulkAction.length === 0) {
      return;
    }

    const safeLastBulkAction = sanitizeBulkSelectionHistory({
      optionsByJobId,
      lastBulkAction,
    });
    const result = revertBulkPresetSelection({
      currentSelectedOfferIdsByJobId,
      lastBulkAction: safeLastBulkAction,
    });

    if (result.restoredJobIds.length === 0) {
      toast.error("Nothing could be restored from the last bulk action.");
      return;
    }

    setSelectedOfferOverrides((current) => ({
      ...current,
      ...Object.fromEntries(
        result.restoredJobIds.map((jobId) => [
          jobId,
          result.nextSelectedOfferIdsByJobId[jobId] ?? null,
        ]),
      ),
    }));

    try {
      await Promise.all(
        result.restoredJobIds.map((jobId) => {
          const restoredOfferId = result.nextSelectedOfferIdsByJobId[jobId] ?? null;
          if (!restoredOfferId) {
            return setJobSelectedVendorQuoteOffer(jobId, null);
          }

          const restoredOption = optionsByJobId[jobId]?.find(
            (option) => option.persistedOfferId === restoredOfferId,
          );
          if (!restoredOption) {
            throw new Error("The previous quote option is no longer available.");
          }

          return persistProjectQuoteSelection(jobId, restoredOption);
        }),
      );
      await invalidateClientWorkspaceQueries(queryClient, {
        projectId,
        clientQuoteWorkspaceJobIds: projectJobIds,
      });
      setLastBulkAction([]);
      setActivePreset(null);
      toast.success("Bulk selection reverted.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to revert bulk selection.");
    }
  };

  const handleBulkPreset = async (preset: QuotePreset) => {
    if (activePreset === preset && lastBulkAction.length > 0) {
      await handleRevertBulk();
      return;
    }

    const result = applyBulkPresetSelection({
      optionsByJobId,
      currentSelectedOfferIdsByJobId,
      preset,
    });

    if (result.changes.length === 0) {
      toast.error(
        result.unavailableJobIds.length > 0
          ? "No eligible project quotes were available for that preset."
          : "Selections already match this preset.",
      );
      return;
    }

    const includesPublishedSelection = result.changes.some((change) =>
      optionsByJobId[change.jobId]?.some(
        (option) =>
          option.persistedOfferId === change.appliedOfferId &&
          option.selectionTarget?.kind === "published_quote_option",
      ),
    );
    if (includesPublishedSelection) {
      toast.error("Choose published quote options one part at a time.");
      return;
    }

    setSelectedOfferOverrides((current) => ({
      ...current,
      ...Object.fromEntries(result.changes.map((change) => [change.jobId, change.appliedOfferId])),
    }));
    setLastBulkAction(result.changes);
    setActivePreset(preset);

    const presetLabel =
      preset === "cheapest" ? "Cheapest"
      : preset === "fastest" ? "Fastest"
      : preset === "domestic" ? "Domestic"
      : preset === "cheapest_domestic" ? "Cheapest domestic"
      : preset === "fastest_domestic" ? "Fastest domestic"
      : preset === "cheapest_global" ? "Cheapest global"
      : preset === "fastest_global" ? "Fastest global"
      : preset;

    try {
      await Promise.all(
        result.changes.map((change) => {
          const option = optionsByJobId[change.jobId]?.find(
            (candidate) => candidate.persistedOfferId === change.appliedOfferId,
          );
          if (!option) {
            throw new Error("The selected quote option is no longer available.");
          }

          return persistProjectQuoteSelection(change.jobId, option);
        }),
      );
      await invalidateClientWorkspaceQueries(queryClient, {
        projectId,
        clientQuoteWorkspaceJobIds: projectJobIds,
      });
      toast.success(
        `${presetLabel} preset applied to ${result.changes.length} part${result.changes.length === 1 ? "" : "s"}.`,
      );
    } catch (error) {
      setSelectedOfferOverrides((current) => ({
        ...current,
        ...Object.fromEntries(result.changes.map((change) => [change.jobId, change.previousOfferId])),
      }));
      setActivePreset(null);
      toast.error(error instanceof Error ? error.message : "Bulk preset failed.");
    }
  };

  const handleRequestDraftChange = (
    jobId: string,
    next: Partial<ClientPartRequestUpdateInput>,
  ) => {
    setRequestDraftsByJobId((current) => {
      const existing = current[jobId];

      if (!existing) {
        return current;
      }

      return {
        ...current,
        [jobId]: {
          ...existing,
          ...next,
        },
      };
    });
  };

  const handleQuoteQuantityInputChange = (jobId: string, value: string) => {
    setQuoteQuantityInputsByJobId((current) => ({
      ...current,
      [jobId]: value,
    }));
  };

  const handleSaveRequest = (jobId: string) => {
    const draft = requestDraftsByJobId[jobId];

    if (!draft) {
      return;
    }

    const { quantities: requestedQuoteQuantities, invalidTokens, error } = validateRequestedQuoteQuantitiesInput(
      quoteQuantityInputsByJobId[jobId] ?? "",
      draft.quantity,
    );
    if (invalidTokens.length > 0 || requestedQuoteQuantities.length === 0) {
      toast.error(error ?? QUOTE_QUANTITIES_FORMAT_ERROR);
      return;
    }
    const nextDraft = {
      ...draft,
      requestedQuoteQuantities,
    } satisfies ClientPartRequestUpdateInput;

    setRequestDraftsByJobId((current) => ({
      ...current,
      [jobId]: nextDraft,
    }));
    setQuoteQuantityInputsByJobId((current) => ({
      ...current,
      [jobId]: formatRequestedQuoteQuantitiesInput(requestedQuoteQuantities),
    }));
    saveRequestMutation.mutate(nextDraft);
  };

  const handleAddPartSubmit = async (input: {
    prompt: string;
    files: File[];
    clear: () => void;
  }) => {
    const locationAtStart = uploadLocationKey();
    const result =
      input.files.length > 0
        ? await createJobsFromUploadFiles({
            ...await classifyComposerFiles(input.files),
            prompt: input.prompt,
            projectId,
          })
        : {
            projectId,
            jobIds: [
              await (() => {
                const requestIntake = parseRequestIntake(input.prompt);
                return createClientDraft({
                  title: input.prompt.trim().split("\n")[0].slice(0, 120) || "Untitled part",
                  description: input.prompt.trim() || undefined,
                  projectId,
                  requestedServiceKinds: requestIntake.requestedServiceKinds,
                  primaryServiceKind: requestIntake.primaryServiceKind,
                  serviceNotes: requestIntake.serviceNotes,
                  requestedQuoteQuantities: requestIntake.requestedQuoteQuantities,
                  // OVD-992: a parsed need-by date is a display filter only, never saved on the job.
                });
              })(),
            ],
            failed: [],
          };

    input.clear();
    setShowAddPart(false);
    await invalidateClientWorkspaceQueries(queryClient, { projectId });
    const path = navigationPathAfterUploadBatch(result, locationAtStart);
    if (path) {
      navigate(withLocalFixtureContext(path));
    }
  };

  const handleInviteProjectMember = async (email: string) => {
    const invite = await inviteProjectMember({ projectId, email });
    toast.success(`Invite created for ${invite.email}.`);
    await invalidateClientWorkspaceQueries(queryClient, {
      projectId,
      includeProjectInvites: true,
    });
  };

  const handleRemoveProjectMember = async (membershipId: string) => {
    await removeProjectMemberMutation.mutateAsync(membershipId);
  };

  const prefetchProject = (nextProjectId: string) => {
    void prefetchProjectPage(queryClient, nextProjectId, {
      enabled: !projectCollaborationUnavailable,
      accessScope: workspaceAccessScope,
    });
  };

  const prefetchPart = (jobId: string) => {
    void prefetchPartPage(queryClient, jobId, {
      accessScope: workspaceAccessScope,
    });
  };

  const handleRequestProjectQuotes = async (jobIds: string[]) => {
    if (isRequestProjectQuotesLockedRef.current || requestProjectQuotesMutation.isPending) {
      return;
    }

    if (jobIds.length === 0) {
      toast.error("No project parts are ready to request quotes.");
      return;
    }

    isRequestProjectQuotesLockedRef.current = true;

    try {
      await requestProjectQuotesMutation.mutateAsync({ jobIds });
    } catch {
      return;
    } finally {
      isRequestProjectQuotesLockedRef.current = false;
    }
  };

  const handleSetProjectVendorPreferences = async (input: {
    jobId: string;
    includedVendors: VendorName[];
    excludedVendors: VendorName[];
  }) => {
    await saveProjectVendorPreferencesMutation.mutateAsync(input);
  };

  const handleSetJobVendorPreferences = async (input: {
    jobId: string;
    includedVendors: VendorName[];
    excludedVendors: VendorName[];
  }) => {
    await saveJobVendorPreferencesMutation.mutateAsync(input);
  };

  const handleCancelQuoteRequest = async (requestId: string) => {
    if (isCancelQuoteRequestLockedRef.current || cancelQuoteRequestMutation.isPending) {
      return;
    }

    isCancelQuoteRequestLockedRef.current = true;

    try {
      await cancelQuoteRequestMutation.mutateAsync(requestId);
    } catch {
      return;
    } finally {
      isCancelQuoteRequestLockedRef.current = false;
    }
  };
  const sidebarJobs = navigationModel.parts;

  return {
    accessibleJobs: sidebarJobs,
    accessibleJobsQuery,
    activeFilter,
    activePreset,
    activeMembership,
    isPlatformAdmin,
    archivedJobsQuery,
    archivedProjectsQuery,
    archiveProjectMutation,
    attachFilesPicker,
    canDissolveProject,
    canManageMembers,
    canRenameProject,
    filteredJobs,
    focusedActivityEntries,
    focusedDraft,
    focusedJob,
    focusedJobId,
    focusedQuoteDataMessage,
    focusedQuoteDataStatus,
    focusedQuoteDiagnostics,
    focusedQuoteOptions,
    focusedQuoteQuantityInput,
    focusedRequestedByDate,
    focusedSelectedOption,
    isSavingProjectSelection,
    uncertainProjectChoice,
    projectSelectionNeedsRefresh,
    previousSelectionUnavailable,
    focusedSourcingResult,
    focusedSummary,
    focusedVendorPreferences: focusedVendorPreferenceQuery.data ?? null,
    focusedVendorPreferencesErrorMessage,
    focusedWorkspaceItem,
    handleClearFocusedJob,
    handleAddPartSubmit,
    handleArchivePart,
    handleArchiveProject,
    handleAssignPartToProject,
    handleCancelQuoteRequest,
    handleBulkPreset,
    handleCreateProjectFromSelection,
    handleDeleteArchivedParts,
    handleDissolveProject,
    handleInviteProjectMember,
    handleOpenJobDrawer,
    handlePinPart,
    handlePinProject,
    handleQuoteQuantityInputChange,
    handleRemovePartFromProject,
    handleRemoveProjectMember,
    handleRenameProject,
    handleRequestProjectQuotes,
    handleSetJobVendorPreferences,
    handleSetProjectVendorPreferences,
    handleRequestDraftChange,
    handleRevertBulk,
    handleSaveRequest,
    handleSelectQuoteOption,
    handleToggleInspector,
    handleToggleVendorExclusion,
    handleUnarchivePart,
    handleUnpinPart,
    handleUnpinProject,
    isMobile,
    isCancelingQuoteRequest: cancelQuoteRequestMutation.isPending,
    isSavingVendorPreferences:
      saveProjectVendorPreferencesMutation.isPending || saveJobVendorPreferencesMutation.isPending,
    isSearchOpen,
    isVendorPreferenceLoading: focusedVendorPreferenceQuery.isLoading || focusedVendorPreferenceQuery.isFetching,
    lastBulkAction,
    mobileDrawerOpen,
    navigate,
    newJobFilePicker,
    prefetchPart,
    prefetchProject,
    projectCollaborationUnavailable,
    projectDueByDate,
    projectId,
    projectAssigneeLookupFailed,
    projectAssigneeLookupReady,
    projectInvitesQuery,
    projectAssigneesByUserId,
    projectJobs,
    projectJobsQuery,
    projectJobMembershipsByCompositeKey,
    projectMembershipsQuery,
    projectPartCount,
    projectName,
    projectQuery,
    projectSelectionSummary,
    projectWorkspaceItemsQuery,
    requestDraftsByJobId,
    resolveSidebarProjectIdsForJob,
    navigationModel,
    saveRequestMutation,
    optionsByJobId,
    selectedOptionsByJobId,
    requestProjectQuotesMutation,
    automaticQuoteCollectionEnabled: quoteCollectionMode.automaticEnabled,
    isQuoteCollectionModeLoading: quoteCollectionMode.isLoading,
    cancelQuoteRequestMutation,
    setActiveFilter,
    setIsSearchOpen,
    setMobileDrawerOpen,
    setProjectName,
    setProjectDueByDate,
    setShowAddPart,
    setShowArchive,
    setShowDissolve,
    setShowMembers,
    setShowRename,
    sharedRequestSummary,
    showAddPart,
    showArchive,
    showDissolve,
    showMembers,
    showRename,
    sidebarPinsQuery,
    sidebarProjects,
    signOut,
    summariesByJobId,
    sourcingResultsByJobId,
    updateProjectMutation,
    dissolveProjectMutation,
    user,
    isAuthInitializing,
    isVerifiedAuth,
    isInspectorOpen,
    workspaceItemsByJobId,
    workspaceAccessScope,
    accessibleProjects,
  };
}
