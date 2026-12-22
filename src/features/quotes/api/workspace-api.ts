import { withSchemaFallback } from "@/features/quotes/api/schema-fallback";
import { supabase } from "@/integrations/supabase/client";
import type {
  ArchivedJobSummary,
  CadPreviewAssetRecord,
  ClientActivityEvent,
  ClientSelectionRecord,
  ClientQuoteWorkspaceItem,
  DrawingPreviewAssetRecord,
  JobFileRecord,
  PartDetailAggregate,
  PartRecord,
  PublishedQuoteOptionRecord,
  QuoteDataStatus,
  QuoteDiagnostics,
  QuoteRequestRecord,
  ServiceRequestLineItemRecord,
  VendorQuoteAggregate,
} from "@/features/quotes/types";
import { getActiveClientWorkspaceGateway } from "@/features/quotes/client-workspace-fixtures";
import { normalizeDrawingPreview } from "@/features/quotes/utils";
import {
  buildClientQuoteSelectionResult,
  summarizeQuoteDiagnostics,
} from "@/features/quotes/selection";
import { callRpc } from "./shared/rpc";
import { emptyResponse, ensureData } from "./shared/response";
import {
  isMissingCadPreviewSchemaError,
  isMissingClientActivitySchemaError,
  isMissingDrawingPreviewSchemaError,
  isMissingFunctionError,
  isMissingQuoteRequestSchemaError,
  isMissingServiceRequestLineItemSchemaError,
  isNoRowsError,
} from "./shared/schema-errors";
import {
  isClientActivityFeedUnavailable,
  isJobArchivingSchemaUnavailable,
  markClientActivityFeedAvailability,
} from "./shared/schema-runtime";
import { buildClientPartAggregateFromMetadata, findDerivedStepFile } from "./shared/normalizers";
import {
  buildJobPartSummaries,
  buildJobSelectionState,
  emptyJobSelectionState,
  fetchAccessibleJobs,
  fetchAllAccessibleJobs,
  fetchClientPartMetadataByJobIds,
  fetchClientQuoteWorkspaceProjectionByJobIds,
  fetchJobPartSummariesByJobIds,
  fetchJobsByIds,
  latestPublishedPackageByJobId,
  type JobFileSummaryRow,
} from "./jobs-api";
import { fetchProjectJobMembershipsByJobIds } from "./projects-api";
import { fetchPublishedPackagesByJobIds } from "./packages-api";
import { fetchImportedRootKinds } from "./imported-part-collection-api";
import { isCadPackageImportEnabled } from "@/features/quotes/cad-package-import";

const EMPTY_QUOTE_DIAGNOSTICS: QuoteDiagnostics = {
  rawQuoteRowCount: 0,
  rawOfferCount: 0,
  plottableOfferCount: 0,
  excludedOfferCount: 0,
  excludedOffers: [],
  excludedReasonCounts: [],
};

function resolveCurrentCadPreview(
  part: Pick<PartRecord, "cad_file_id">,
  assets: readonly CadPreviewAssetRecord[],
): CadPreviewAssetRecord | null {
  if (!part.cad_file_id) {
    return null;
  }

  return (
    assets.find(
      (asset) =>
        asset.source_cad_file_id === part.cad_file_id &&
        asset.display_style === "sketch" &&
        asset.view_orientation === "isometric",
    ) ?? null
  );
}

function resolveQuoteWorkspaceHealth(input: {
  publishedOptions: PublishedQuoteOptionRecord[];
  quoteDataStatus: QuoteDataStatus;
  quoteDataMessage: string | null;
  vendorQuotes: VendorQuoteAggregate[];
}): {
  quoteDataStatus: QuoteDataStatus;
  quoteDataMessage: string | null;
  quoteDiagnostics: QuoteDiagnostics;
} {
  if (input.quoteDataStatus === "schema_unavailable") {
    return {
      quoteDataStatus: input.quoteDataStatus,
      quoteDataMessage: input.quoteDataMessage,
      quoteDiagnostics: EMPTY_QUOTE_DIAGNOSTICS,
    };
  }

  const { diagnostics } = buildClientQuoteSelectionResult({
    vendorQuotes: input.vendorQuotes,
    publishedOptions: input.publishedOptions,
  });
  const quoteDataStatus =
    diagnostics.rawQuoteRowCount > 0 &&
    diagnostics.plottableOfferCount === 0 &&
    diagnostics.excludedOfferCount > 0
      ? "invalid_for_plotting"
      : input.quoteDataStatus;

  return {
    quoteDataStatus,
    quoteDataMessage:
      quoteDataStatus === "invalid_for_plotting"
        ? summarizeQuoteDiagnostics(diagnostics)
        : input.quoteDataMessage,
    quoteDiagnostics: diagnostics,
  };
}

export type ResolvedClientPartDetailRoute = {
  routeId: string;
  jobId: string;
  source: "job" | "part";
};

async function fetchLatestQuoteRequestsByJobIds(jobIds: string[]): Promise<Map<string, QuoteRequestRecord>> {
  if (jobIds.length === 0) {
    return new Map();
  }

  let data: QuoteRequestRecord[] | null = null;
  let error: { message: string } | null | undefined;

  try {
    const response = await supabase
      .from("quote_requests")
      .select("*")
      .in("job_id", jobIds)
      .order("created_at", { ascending: false })
      // Same-timestamp ties use UUID text order only to keep selection stable across reads.
      // This is deterministic but intentionally not treated as a true recency guarantee.
      .order("id", { ascending: false });

    data = response.data as QuoteRequestRecord[] | null;
    error = response.error;
  } catch (queryError) {
    if (isMissingQuoteRequestSchemaError(queryError)) {
      return new Map();
    }

    throw queryError;
  }

  if (error && isMissingQuoteRequestSchemaError(error)) {
    return new Map();
  }

  const requests = ensureData(data, error) as QuoteRequestRecord[];
  const latestByJobId = new Map<string, QuoteRequestRecord>();

  requests.forEach((request) => {
    if (!latestByJobId.has(request.job_id)) {
      latestByJobId.set(request.job_id, request);
    }
  });

  return latestByJobId;
}

async function fetchManufacturingQuoteLineItemsByJobIds(
  jobIds: string[],
): Promise<Map<string, ServiceRequestLineItemRecord>> {
  if (jobIds.length === 0) {
    return new Map();
  }

  let data: ServiceRequestLineItemRecord[] | null = null;
  let error: { message: string } | null | undefined;

  try {
    const response = await supabase
      .from("service_request_line_items")
      .select("*")
      .in("job_id", jobIds)
      .eq("service_type", "manufacturing_quote")
      .eq("scope", "part")
      .order("created_at", { ascending: false })
      // Match quote-request reads: ties stay stable by UUID text order, not insertion order.
      .order("id", { ascending: false });

    data = response.data as ServiceRequestLineItemRecord[] | null;
    error = response.error;
  } catch (queryError) {
    if (isMissingServiceRequestLineItemSchemaError(queryError)) {
      return new Map();
    }

    throw queryError;
  }

  if (error && isMissingServiceRequestLineItemSchemaError(error)) {
    return new Map();
  }

  const lineItems = ensureData(data, error) as ServiceRequestLineItemRecord[];
  const latestByJobId = new Map<string, ServiceRequestLineItemRecord>();

  lineItems.forEach((lineItem) => {
    if (lineItem.job_id && !latestByJobId.has(lineItem.job_id)) {
      latestByJobId.set(lineItem.job_id, lineItem);
    }
  });

  return latestByJobId;
}

export async function resolveClientPartDetailRoute(candidateId: string): Promise<ResolvedClientPartDetailRoute | null> {
  if (!candidateId) {
    return null;
  }

  const fixtureGateway = getActiveClientWorkspaceGateway();

  if (fixtureGateway) {
    return {
      routeId: candidateId,
      jobId: candidateId,
      source: "job",
    };
  }

  const directJobs = await fetchJobsByIds([candidateId], {
    archived: false,
  });

  if (directJobs.length > 0) {
    return {
      routeId: candidateId,
      jobId: candidateId,
      source: "job",
    };
  }

  const { data, error } = await supabase
    .from("parts")
    .select("job_id")
    .eq("id", candidateId)
    .maybeSingle();

  if (error) {
    if (isNoRowsError(error)) {
      return null;
    }

    throw error;
  }

  const row = data as { job_id?: string | null } | null;

  return typeof row?.job_id === "string"
    ? {
        routeId: candidateId,
        jobId: row.job_id,
        source: "part",
      }
    : null;
}

export async function fetchClientActivityEventsByJobIds(
  jobIds: string[],
  limitPerJob = 6,
): Promise<ClientActivityEvent[]> {
  const fixtureGateway = getActiveClientWorkspaceGateway();

  if (fixtureGateway) {
    return fixtureGateway.fetchClientActivityEventsByJobIds(jobIds, limitPerJob);
  }

  if (jobIds.length === 0) {
    return [];
  }

  if (isClientActivityFeedUnavailable()) {
    return [];
  }

  const { data, error } = await callRpc("api_list_client_activity_events", {
    p_job_ids: jobIds,
    p_limit_per_job: limitPerJob,
  });

  if (error) {
    if (
      isMissingFunctionError(error, "api_list_client_activity_events") ||
      isMissingClientActivitySchemaError(error)
    ) {
      markClientActivityFeedAvailability("unavailable");
      return [];
    }

    throw error;
  }

  markClientActivityFeedAvailability("available");
  const events = ensureData(data, null);

  if (!Array.isArray(events)) {
    throw new Error("Expected client activity events to be returned as an array.");
  }

  return events as ClientActivityEvent[];
}

export async function fetchClientQuoteWorkspaceByJobIds(
  jobIds: string[],
): Promise<ClientQuoteWorkspaceItem[]> {
  const fixtureGateway = getActiveClientWorkspaceGateway();

  if (fixtureGateway) {
    return fixtureGateway.fetchClientQuoteWorkspaceByJobIds(jobIds);
  }

  if (jobIds.length === 0) {
    return [];
  }

  const [
    jobs,
    filesResult,
    partsResult,
    metadataRows,
    projectMemberships,
    latestQuoteRequestsByJobId,
    serviceRequestLineItemsByJobId,
    quoteWorkspaceByJobId,
    publishedPackages,
  ] = await Promise.all([
    fetchJobsByIds(jobIds, {
      archived: false,
    }),
    supabase.from("job_files").select("*").in("job_id", jobIds).order("created_at", { ascending: true }),
    supabase.from("parts").select("*").in("job_id", jobIds).order("created_at", { ascending: true }),
    fetchClientPartMetadataByJobIds(jobIds),
    fetchProjectJobMembershipsByJobIds(jobIds),
    fetchLatestQuoteRequestsByJobIds(jobIds),
    fetchManufacturingQuoteLineItemsByJobIds(jobIds),
    fetchClientQuoteWorkspaceProjectionByJobIds(jobIds),
    fetchPublishedPackagesByJobIds(jobIds),
  ]);

  const files = ensureData(filesResult.data, filesResult.error) as JobFileRecord[];
  const parts = ensureData(partsResult.data, partsResult.error) as PartRecord[];
  const latestPackageByJobId = latestPublishedPackageByJobId(publishedPackages);
  const previousPackages = new Map<string, string[]>();
  for (const pkg of publishedPackages) {
    const latest = latestPackageByJobId.get(pkg.job_id);
    if (latest && pkg.id !== latest.id && Date.parse(pkg.published_at) < Date.parse(latest.published_at)) {
      const ids = previousPackages.get(pkg.job_id) ?? [];
      ids.push(pkg.id);
      previousPackages.set(pkg.job_id, ids);
    }
  }
  const publishedPackageIds = [...latestPackageByJobId.values()].map((pkg) => pkg.id);
  const previewPartIds = [...new Set([...parts.map((part) => part.id), ...metadataRows.map((item) => item.partId)])];
  const [publishedOptionsResult, publishedSelectionsResult, previewResult, cadPreviewResult] = await Promise.all([
    publishedPackageIds.length > 0
      ? supabase
          .from("published_quote_options")
          .select("*")
          .in("package_id", publishedPackageIds)
          .order("created_at", { ascending: true })
      : emptyResponse<PublishedQuoteOptionRecord>(),
    publishedPackageIds.length > 0
      ? supabase
          .from("client_selections")
          .select("*")
          .in("package_id", publishedPackageIds)
          .order("created_at", { ascending: false })
      : emptyResponse<ClientSelectionRecord>(),
    previewPartIds.length > 0
      ? supabase
          .from("drawing_preview_assets")
          .select("*")
          .in("part_id", previewPartIds)
          .order("page_number", { ascending: true })
      : emptyResponse<DrawingPreviewAssetRecord>(),
    previewPartIds.length > 0
      ? supabase
          .from("cad_preview_assets")
          .select("*")
          .in("part_id", previewPartIds)
          .eq("display_style", "sketch")
          .eq("view_orientation", "isometric")
      : emptyResponse<CadPreviewAssetRecord>(),
  ]);
  const publishedOptions =
    (ensureData(
      publishedOptionsResult.data,
      publishedOptionsResult.error,
    ) as PublishedQuoteOptionRecord[] | null | undefined) ?? [];
  const publishedOptionsByPackageId = new Map<string, PublishedQuoteOptionRecord[]>();
  publishedOptions.forEach((option) => {
    const options = publishedOptionsByPackageId.get(option.package_id) ?? [];
    options.push(option);
    publishedOptionsByPackageId.set(option.package_id, options);
  });
  const publishedSelections =
    (ensureData(
      publishedSelectionsResult.data,
      publishedSelectionsResult.error,
    ) as ClientSelectionRecord[] | null | undefined) ?? [];
  const latestPublishedSelectionByPackageId = new Map<string, ClientSelectionRecord>();
  publishedSelections.forEach((selection) => {
    if (!latestPublishedSelectionByPackageId.has(selection.package_id)) {
      latestPublishedSelectionByPackageId.set(selection.package_id, selection);
    }
  });
  // The summary reuses the rows read above instead of fetching jobs, parts, files, metadata,
  // packages and the workspace projection a second time (OVD-1033 P2-11).
  const summaries = buildJobPartSummaries({
    parts,
    fileRows: files,
    metadataRows,
    jobSelectionState: buildJobSelectionState({
      jobsWithSelection: jobs,
      packages: publishedPackages,
      options: publishedOptions,
      selections: publishedSelections,
      quoteWorkspaceByJobId,
    }),
  });

  const previewAssets = isMissingDrawingPreviewSchemaError(previewResult.error)
    ? []
    : (ensureData(previewResult.data, previewResult.error) as DrawingPreviewAssetRecord[]);
  const cadPreviewAssets = isMissingCadPreviewSchemaError(cadPreviewResult.error)
    ? []
    : (ensureData(cadPreviewResult.data, cadPreviewResult.error) as CadPreviewAssetRecord[]);

  const summariesByJobId = new Map(summaries.map((summary) => [summary.jobId, summary]));
  const filesByJobId = new Map<string, JobFileRecord[]>();
  const partsByJobId = new Map<string, PartRecord[]>();
  const metadataByPartId = new Map(metadataRows.map((item) => [item.partId, item]));
  const previewAssetsByPartId = new Map<string, DrawingPreviewAssetRecord[]>();
  const cadPreviewAssetsByPartId = new Map<string, CadPreviewAssetRecord[]>();
  const fileById = new Map(files.map((file) => [file.id, file]));
  const projectIdsByJobId = new Map<string, string[]>();

  files.forEach((file) => {
    const jobFiles = filesByJobId.get(file.job_id) ?? [];
    jobFiles.push(file);
    filesByJobId.set(file.job_id, jobFiles);
  });

  parts.forEach((part) => {
    const jobParts = partsByJobId.get(part.job_id) ?? [];
    jobParts.push(part);
    partsByJobId.set(part.job_id, jobParts);
  });

  previewAssets.forEach((asset) => {
    const assets = previewAssetsByPartId.get(asset.part_id) ?? [];
    assets.push(asset);
    previewAssetsByPartId.set(asset.part_id, assets);
  });

  cadPreviewAssets.forEach((asset) => {
    const assets = cadPreviewAssetsByPartId.get(asset.part_id) ?? [];
    assets.push(asset);
    cadPreviewAssetsByPartId.set(asset.part_id, assets);
  });

  projectMemberships.forEach((membership) => {
    const projectIds = projectIdsByJobId.get(membership.job_id) ?? [];
    if (!projectIds.includes(membership.project_id)) {
      projectIds.push(membership.project_id);
    }
    projectIdsByJobId.set(membership.job_id, projectIds);
  });

  const jobById = new Map(jobs.map((job) => [job.id, job]));

  return jobIds.flatMap((jobId) => {
    const job = jobById.get(jobId);

    if (!job) {
      return [];
    }

    const jobFiles = filesByJobId.get(jobId) ?? [];
    const jobParts = partsByJobId.get(jobId) ?? [];
    const latestQuoteRequest = latestQuoteRequestsByJobId.get(jobId) ?? null;
    const serviceRequestLineItem = serviceRequestLineItemsByJobId.get(jobId) ?? null;
    const quoteWorkspace = quoteWorkspaceByJobId.get(jobId) ?? {
      jobId,
      latestQuoteRun: null,
      selectedOffer: null,
      vendorQuotes: [],
      quoteDataStatus: "available" as const,
      quoteDataMessage: null,
    };
    const primaryPart = jobParts[0] ?? null;
    const publishedPackage = latestPackageByJobId.get(jobId) ?? null;
    const fallbackMetadata = metadataRows.find((item) => item.jobId === jobId) ?? null;
    const basePartWithRelations =
      primaryPart === null
        ? fallbackMetadata
          ? buildClientPartAggregateFromMetadata({
              job,
              metadata: fallbackMetadata,
              files: jobFiles,
              vendorQuotes: quoteWorkspace.vendorQuotes,
            })
          : null
        : {
            ...primaryPart,
            cadFile: primaryPart.cad_file_id ? fileById.get(primaryPart.cad_file_id) ?? null : null,
            derivedStepFile: findDerivedStepFile(jobFiles, primaryPart.cad_file_id ? fileById.get(primaryPart.cad_file_id) ?? null : null),
            drawingFile: primaryPart.drawing_file_id ? fileById.get(primaryPart.drawing_file_id) ?? null : null,
            extraction: null,
            approvedRequirement: null,
            clientRequirement: metadataByPartId.get(primaryPart.id)?.requirement ?? null,
            clientExtraction: metadataByPartId.get(primaryPart.id)?.extraction ?? null,
            vendorQuotes: quoteWorkspace.vendorQuotes.filter((quote) => quote.part_id === primaryPart.id),
          };
    const partWithRelations = basePartWithRelations
      ? {
          ...basePartWithRelations,
          cadPreview: resolveCurrentCadPreview(
            basePartWithRelations,
            cadPreviewAssetsByPartId.get(basePartWithRelations.id) ?? [],
          ),
        }
      : null;
    const publishedQuoteOptions = publishedPackage
      ? publishedOptionsByPackageId.get(publishedPackage.id) ?? []
      : [];
    const quoteWorkspaceHealth = resolveQuoteWorkspaceHealth({
      publishedOptions: publishedQuoteOptions,
      quoteDataStatus: quoteWorkspace.quoteDataStatus,
      quoteDataMessage: quoteWorkspace.quoteDataMessage,
      vendorQuotes: partWithRelations?.vendorQuotes ?? quoteWorkspace.vendorQuotes,
    });

    return [
      {
        job,
        files: jobFiles,
        summary: summariesByJobId.get(jobId) ?? null,
        part: partWithRelations,
        publishedQuotePackageId: publishedPackage?.id ?? null,
        previousPublishedQuotePackageIds: previousPackages.get(jobId) ?? [],
        publishedQuoteOptions,
        publishedQuoteSelection: publishedPackage
          ? latestPublishedSelectionByPackageId.get(publishedPackage.id) ?? null
          : null,
        quoteDataStatus: quoteWorkspaceHealth.quoteDataStatus,
        quoteDataMessage: quoteWorkspaceHealth.quoteDataMessage,
        quoteDiagnostics: quoteWorkspaceHealth.quoteDiagnostics,
        projectIds: projectIdsByJobId.get(jobId) ?? [],
        drawingPreview:
          partWithRelations === null
            ? normalizeDrawingPreview(null, [])
            : normalizeDrawingPreview(
                metadataByPartId.get(partWithRelations.id)?.extraction ?? partWithRelations.clientExtraction ?? null,
                previewAssetsByPartId.get(partWithRelations.id) ?? [],
              ),
        latestQuoteRequest,
        latestQuoteRun: quoteWorkspace.latestQuoteRun,
        serviceRequestLineItem,
      } satisfies ClientQuoteWorkspaceItem,
    ];
  });
}

type ArchivedJobFileRow = { job_id: string; original_name: string; step_structure?: string | null };

/**
 * File names and STEP scan results only label assemblies in Trash. A database that does not have
 * `step_structure` yet answers the first read with an error, so read the names alone then.
 */
async function selectArchivedJobFiles(jobIds: string[]) {
  return withSchemaFallback(async () => {
    const result = await supabase.from("job_files").select("job_id, original_name, step_structure").in("job_id", jobIds);
    if (result.error) throw result.error;
    return result;
  }, async () => {
    const result = await supabase.from("job_files").select("job_id, original_name").in("job_id", jobIds);
    if (result.error) throw result.error;
    return result;
  });
}

export async function fetchArchivedJobs(): Promise<ArchivedJobSummary[]> {
  const fixtureGateway = getActiveClientWorkspaceGateway();

  if (fixtureGateway) {
    return fixtureGateway.fetchArchivedJobs();
  }

  if (isJobArchivingSchemaUnavailable()) {
    return [];
  }

  const jobs = await fetchAllAccessibleJobs({ archived: true });

  if (jobs.length === 0) {
    return [];
  }

  const jobIds = jobs.map((job) => job.id);
  const [summaries, projectMemberships, filesResult, importedRootKinds] = await Promise.all([
    fetchJobPartSummariesByJobIds(jobIds),
    fetchProjectJobMembershipsByJobIds(jobIds),
    // File names and import root kinds only label assemblies in Trash; never block the list on them.
    Promise.resolve()
      .then(() => selectArchivedJobFiles(jobIds))
      .catch(() => null),
    isCadPackageImportEnabled()
      ? fetchImportedRootKinds(jobIds).catch(() => new Map<string, string>())
      : Promise.resolve(new Map<string, string>()),
  ]);
  const files: ArchivedJobFileRow[] =
    filesResult && !filesResult.error && Array.isArray(filesResult.data) ? filesResult.data : [];

  const projectIds = [...new Set(projectMemberships.map((membership) => membership.project_id))];
  const projectNamesResult =
    projectIds.length === 0
      ? { data: [], error: null }
      : await supabase.from("projects").select("id, name").in("id", projectIds);
  const projectNamesById =
    projectIds.length === 0
      ? new Map<string, string>()
      : new Map(
          (ensureData(projectNamesResult.data, projectNamesResult.error) as Array<{ id: string; name: string }>).map(
            (project) => [project.id, project.name],
          ),
        );
  const summariesByJobId = new Map(summaries.map((summary) => [summary.jobId, summary]));

  return jobs.map((job) => ({
    job,
    summary: summariesByJobId.get(job.id) ?? null,
    fileNames: files.filter((file) => file.job_id === job.id).map((file) => file.original_name),
    stepStructures: files.filter((file) => file.job_id === job.id).map((file) => file.step_structure ?? null),
    importedRootKind: importedRootKinds.get(job.id) ?? null,
    projectNames: [
      ...new Set(
        projectMemberships
          .filter((membership) => membership.job_id === job.id)
          .map((membership) => projectNamesById.get(membership.project_id))
          .filter((value): value is string => Boolean(value)),
      ),
    ],
  }));
}

type RevisionSibling = PartDetailAggregate["revisionSiblings"][number];

/**
 * Other active, accessible jobs in the same organization that carry the same part number.
 * Reads only what a part number and revision come from (metadata and file names) for those
 * jobs, instead of building full summaries for the whole organization (OVD-1033 P2-11).
 */
async function fetchRevisionSiblings(input: {
  jobId: string;
  organizationId: string;
  partNumber: string;
}): Promise<RevisionSibling[]> {
  const candidateJobIds = (await fetchAccessibleJobs())
    .filter((job) => job.organization_id === input.organizationId && job.id !== input.jobId)
    .map((job) => job.id);

  if (candidateJobIds.length === 0) {
    return [];
  }

  const [metadataRows, filesResult] = await Promise.all([
    fetchClientPartMetadataByJobIds(candidateJobIds),
    supabase
      .from("job_files")
      .select("job_id, normalized_name, original_name, file_kind")
      .in("job_id", candidateJobIds)
      .order("created_at", { ascending: true }),
  ]);
  const summaries = buildJobPartSummaries({
    parts: [],
    fileRows: ensureData(filesResult.data as unknown as JobFileSummaryRow[] | null, filesResult.error),
    metadataRows,
    jobSelectionState: emptyJobSelectionState(),
  });

  return summaries
    .filter((candidate) => candidate.partNumber === input.partNumber)
    .map((candidate) => ({
      jobId: candidate.jobId,
      revision: candidate.revision,
      title: `${candidate.partNumber}${candidate.revision ? ` rev ${candidate.revision}` : ""}`,
    }))
    .sort((left, right) => (left.revision ?? "").localeCompare(right.revision ?? ""));
}

export async function fetchPartDetailByJobId(jobId: string): Promise<PartDetailAggregate> {
  const fixtureGateway = getActiveClientWorkspaceGateway();

  if (fixtureGateway) {
    return fixtureGateway.fetchPartDetail(jobId);
  }

  const [workspaceItem = null] = await fetchClientQuoteWorkspaceByJobIds([jobId]);

  if (!workspaceItem) {
    throw new Error("Part not found.");
  }

  if (workspaceItem.job.archived_at) {
    throw new Error("Parts in Trash are only available from Trash.");
  }

  const summary = workspaceItem.summary ?? null;
  const revisionSiblings = summary?.partNumber
    ? await fetchRevisionSiblings({
        jobId,
        organizationId: workspaceItem.job.organization_id,
        partNumber: summary.partNumber,
      })
    : [];

  // The workspace item already carries the project memberships and drawing preview, so
  // they are not read again here.
  return {
    job: workspaceItem.job,
    files: workspaceItem.files,
    summary,
    packages: [],
    publishedQuotePackageId: workspaceItem.publishedQuotePackageId ?? null,
    publishedQuoteOptions: workspaceItem.publishedQuoteOptions ?? [],
    publishedQuoteSelection: workspaceItem.publishedQuoteSelection ?? null,
    part: workspaceItem.part ?? null,
    quoteDataStatus: workspaceItem.quoteDataStatus,
    quoteDataMessage: workspaceItem.quoteDataMessage,
    quoteDiagnostics: workspaceItem.quoteDiagnostics,
    projectIds: workspaceItem.projectIds,
    drawingPreview: workspaceItem.drawingPreview,
    latestQuoteRequest: workspaceItem.latestQuoteRequest,
    latestQuoteRun: workspaceItem.latestQuoteRun,
    serviceRequestLineItem: workspaceItem.serviceRequestLineItem ?? null,
    revisionSiblings,
  };
}

export async function fetchPartDetail(routeId: string): Promise<PartDetailAggregate> {
  const resolvedRoute = await resolveClientPartDetailRoute(routeId);

  if (!resolvedRoute) {
    throw new Error("Part not found.");
  }

  return fetchPartDetailByJobId(resolvedRoute.jobId);
}
