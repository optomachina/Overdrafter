import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { getArchivedDeleteReporting } from "./archive-delete-errors";
import { resetPlatformAdminRpcAvailabilityForTests } from "./api/session-api";
import {
  getSupabaseAuthStorageKey,
  readStartupSupabaseBootstrap,
  resetStartupAuthBootstrapForTests,
  STARTUP_AUTH_TIMEOUT_MS,
} from "./api/shared/startup-auth";

function buildClientWorkspaceJobRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: "job-1",
    organization_id: "org-1",
    project_id: null,
    selected_vendor_quote_offer_id: null,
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
    requested_by_date: null,
    archived_at: null,
    created_at: "2026-03-01T00:00:00Z",
    updated_at: "2026-03-01T00:00:00Z",
    ...overrides,
  };
}

function buildClientWorkspaceRequestMetadata(overrides: Record<string, unknown> = {}) {
  return {
    id: "job-1",
    selected_vendor_quote_offer_id: null,
    requested_service_kinds: ["manufacturing_quote"],
    primary_service_kind: "manufacturing_quote",
    service_notes: null,
    requested_quote_quantities: [10],
    requested_by_date: null,
    ...overrides,
  };
}

function buildQuoteRequestRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    organization_id: "org-1",
    job_id: "job-1",
    requested_by: "user-1",
    requested_vendors: ["xometry"],
    service_request_line_item_id: "line-item-1",
    status: "queued",
    failure_reason: null,
    received_at: null,
    failed_at: null,
    canceled_at: null,
    created_at: "2026-03-02T10:00:00Z",
    updated_at: "2026-03-02T10:00:00Z",
    ...overrides,
  };
}

function buildServiceRequestLineItemRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: "line-item-1",
    organization_id: "org-1",
    project_id: null,
    job_id: "job-1",
    service_type: "manufacturing_quote",
    scope: "part",
    status: "queued",
    service_detail: {
      origin: "phase_2_quote_request_transition",
    },
    created_at: "2026-03-02T09:00:00Z",
    updated_at: "2026-03-02T10:00:00Z",
    ...overrides,
  };
}

function mockClientQuoteWorkspaceScaffolding(vendorQuotes: unknown[] = []) {
  supabaseMock.jobsIs.mockResolvedValueOnce({
    data: [buildClientWorkspaceJobRecord()],
    error: null,
  });
  supabaseMock.jobsIn
    .mockImplementationOnce(() => supabaseMock.jobsQuery)
    .mockResolvedValueOnce({
      data: [buildClientWorkspaceRequestMetadata()],
      error: null,
    });
  supabaseMock.jobFilesOrder
    .mockResolvedValueOnce({ data: [], error: null })
    .mockResolvedValueOnce({ data: [], error: null });
  supabaseMock.partsOrder
    .mockResolvedValueOnce({ data: [], error: null })
    .mockResolvedValueOnce({ data: [], error: null });
  supabaseMock.projectJobsIn.mockResolvedValueOnce({
    data: [],
    error: null,
  });
  supabaseMock.rpc.mockImplementation((fn: string) => {
    if (fn === "api_list_client_part_metadata") {
      return Promise.resolve({
        data: [],
        error: null,
      });
    }

    if (fn === "api_list_client_quote_workspace") {
      return Promise.resolve({
        data: [
          {
            jobId: "job-1",
            latestQuoteRun: null,
            selectedOffer: null,
            vendorQuotes,
          },
        ],
        error: null,
      });
    }

    return Promise.resolve({
      data: false,
      error: null,
    });
  });
}

function buildQuoteRequestRpcResult(overrides: Record<string, unknown> = {}) {
  return {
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
    quoteMode: "automatic",
    requestedVendors: ["xometry", "fictiv", "protolabs"],
    ...overrides,
  };
}

const toastMock = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
}));

const supabaseMock = vi.hoisted(() => {
  const storageUpload = vi.fn();
  const storageFrom = vi.fn(() => ({
    upload: storageUpload,
  }));
  const rpc = vi.fn();
  const functionsInvoke = vi.fn();
  const authGetUser = vi.fn();
  const authGetSession = vi.fn();

  const membershipsOrder = vi.fn();
  const membershipsEq = vi.fn(() => ({ order: membershipsOrder }));
  const membershipsSelect = vi.fn(() => ({ eq: membershipsEq }));

  const projectsOrder = vi.fn();
  const projectsIs = vi.fn();
  const projectsNot = vi.fn();
  const projectsEq = vi.fn();
  const projectsIn = vi.fn();
  const projectsSingle = vi.fn();
  const projectsMaybeSingle = vi.fn();
  const projectsQuery = {
    eq: projectsEq,
    in: projectsIn,
    is: projectsIs,
    maybeSingle: projectsMaybeSingle,
    not: projectsNot,
    order: projectsOrder,
    single: projectsSingle,
  };
  projectsOrder.mockImplementation(() => projectsQuery);
  projectsIs.mockImplementation(() => projectsQuery);
  projectsNot.mockImplementation(() => projectsQuery);
  projectsEq.mockImplementation(() => projectsQuery);
  projectsIn.mockImplementation(() => projectsQuery);
  const projectsSelect = vi.fn(() => projectsQuery);

  const jobsOrder = vi.fn();
  const jobsIs = vi.fn();
  const jobsNot = vi.fn();
  const jobsEq = vi.fn();
  const jobsIn = vi.fn();
  const jobsSingle = vi.fn();
  const jobsQuery = {
    eq: jobsEq,
    in: jobsIn,
    is: jobsIs,
    not: jobsNot,
    order: jobsOrder,
    single: jobsSingle,
  };
  jobsOrder.mockImplementation(() => jobsQuery);
  jobsIs.mockImplementation(() => jobsQuery);
  jobsNot.mockImplementation(() => jobsQuery);
  jobsEq.mockImplementation(() => jobsQuery);
  jobsIn.mockImplementation(() => jobsQuery);
  const jobsSelect = vi.fn(() => jobsQuery);

  const partsOrder = vi.fn();
  const partsEq = vi.fn();
  const partsIn = vi.fn();
  const partsQuery = {
    eq: partsEq,
    in: partsIn,
    order: partsOrder,
  };
  partsEq.mockImplementation(() => partsQuery);
  partsIn.mockImplementation(() => partsQuery);
  const partsSelect = vi.fn(() => partsQuery);

  const jobFilesOrder = vi.fn();
  const jobFilesEq = vi.fn();
  const jobFilesIn = vi.fn();
  const jobFilesQuery = {
    eq: jobFilesEq,
    in: jobFilesIn,
    order: jobFilesOrder,
  };
  jobFilesEq.mockImplementation(() => jobFilesQuery);
  jobFilesIn.mockImplementation(() => jobFilesQuery);
  const jobFilesSelect = vi.fn((_columns?: string) => jobFilesQuery);

  const projectJobsOrder = vi.fn();
  const projectJobsEq = vi.fn();
  const projectJobsIn = vi.fn();
  const projectJobsQuery = {
    eq: projectJobsEq,
    in: projectJobsIn,
    order: projectJobsOrder,
  };
  projectJobsEq.mockImplementation(() => projectJobsQuery);
  projectJobsIn.mockImplementation(() => projectJobsQuery);
  const projectJobsSelect = vi.fn(() => projectJobsQuery);

  const quoteRequestsOrder = vi.fn();
  const quoteRequestsIn = vi.fn();
  const quoteRequestsQuery = {
    in: quoteRequestsIn,
    order: quoteRequestsOrder,
  };
  quoteRequestsIn.mockImplementation(() => quoteRequestsQuery);
  quoteRequestsOrder.mockImplementation(() => quoteRequestsQuery);
  const quoteRequestsSelect = vi.fn(() => quoteRequestsQuery);

  const serviceRequestLineItemsOrder = vi.fn();
  const serviceRequestLineItemsEqScope = vi.fn();
  const serviceRequestLineItemsEqServiceType = vi.fn(() => ({
    eq: serviceRequestLineItemsEqScope,
    order: serviceRequestLineItemsOrder,
  }));
  const serviceRequestLineItemsEqJobId = vi.fn(() => ({ order: serviceRequestLineItemsOrder }));
  const serviceRequestLineItemsIn = vi.fn(() => ({
    eq: serviceRequestLineItemsEqServiceType,
    order: serviceRequestLineItemsOrder,
  }));
  const serviceRequestLineItemsQuery = {
    eq: serviceRequestLineItemsEqJobId,
    in: serviceRequestLineItemsIn,
    order: serviceRequestLineItemsOrder,
  };
  serviceRequestLineItemsEqScope.mockImplementation(() => serviceRequestLineItemsQuery);
  serviceRequestLineItemsOrder.mockImplementation(() => serviceRequestLineItemsQuery);
  const serviceRequestLineItemsSelect = vi.fn(() => serviceRequestLineItemsQuery);

  const publishedPackagesOrder = vi.fn().mockResolvedValue({ data: [], error: null });
  const publishedPackagesIn = vi.fn(() => ({ order: publishedPackagesOrder }));
  const publishedPackagesSelect = vi.fn(() => ({ in: publishedPackagesIn }));

  const publishedOptionsOrder = vi.fn().mockResolvedValue({ data: [], error: null });
  const publishedOptionsIn = vi.fn(() => ({ order: publishedOptionsOrder }));
  const publishedOptionsSelect = vi.fn(() => ({ in: publishedOptionsIn }));

  const clientSelectionsOrder = vi.fn().mockResolvedValue({ data: [], error: null });
  const clientSelectionsIn = vi.fn(() => ({ order: clientSelectionsOrder }));
  const clientSelectionsSelect = vi.fn(() => ({ in: clientSelectionsIn }));

  const pinnedProjectsOrder = vi.fn();
  const pinnedProjectsEq = vi.fn(() => ({ order: pinnedProjectsOrder }));
  const pinnedProjectsSelect = vi.fn(() => ({ eq: pinnedProjectsEq }));

  const pinnedProjectsDeleteEqSecond = vi.fn();
  const pinnedProjectsDeleteEqFirst = vi.fn(() => ({ eq: pinnedProjectsDeleteEqSecond }));
  const pinnedProjectsDelete = vi.fn(() => ({ eq: pinnedProjectsDeleteEqFirst }));
  const pinnedProjectsUpsert = vi.fn();

  const pinnedJobsOrder = vi.fn();
  const pinnedJobsEq = vi.fn(() => ({ order: pinnedJobsOrder }));
  const pinnedJobsSelect = vi.fn(() => ({ eq: pinnedJobsEq }));

  const pinnedJobsDeleteEqSecond = vi.fn();
  const pinnedJobsDeleteEqFirst = vi.fn(() => ({ eq: pinnedJobsDeleteEqSecond }));
  const pinnedJobsDelete = vi.fn(() => ({ eq: pinnedJobsDeleteEqFirst }));
  const pinnedJobsUpsert = vi.fn();

  const vendorQuoteResultsMaybeSingle = vi.fn();
  const vendorQuoteResultsEqRequestedQuantity = vi.fn(() => ({
    maybeSingle: vendorQuoteResultsMaybeSingle,
  }));
  const vendorQuoteResultsEqVendor = vi.fn(() => ({ eq: vendorQuoteResultsEqRequestedQuantity }));
  const vendorQuoteResultsEqPartId = vi.fn(() => ({ eq: vendorQuoteResultsEqVendor }));
  const vendorQuoteResultsEqQuoteRunId = vi.fn(() => ({ eq: vendorQuoteResultsEqPartId }));
  const vendorQuoteResultsSelect = vi.fn(() => ({ eq: vendorQuoteResultsEqQuoteRunId }));

  const workQueueIn = vi.fn();
  const workQueueEqTaskType = vi.fn(() => ({ in: workQueueIn }));
  const workQueueEqPartId = vi.fn(() => ({ eq: workQueueEqTaskType }));
  const workQueueEqQuoteRunId = vi.fn(() => ({ eq: workQueueEqPartId }));
  const workQueueEqJobId = vi.fn(() => ({ eq: workQueueEqQuoteRunId }));
  const workQueueSelect = vi.fn(() => ({ eq: workQueueEqJobId }));
  const workQueueInsertSingle = vi.fn();
  const workQueueInsertSelect = vi.fn(() => ({ single: workQueueInsertSingle }));
  const workQueueInsert = vi.fn(() => ({ select: workQueueInsertSelect }));

  const from = vi.fn((table: string) => {
    if (table === "organization_memberships") {
      return {
        select: membershipsSelect,
      };
    }

    if (table === "projects") {
      return {
        select: projectsSelect,
      };
    }

    if (table === "jobs") {
      return {
        select: jobsSelect,
      };
    }

    if (table === "parts") {
      return {
        select: partsSelect,
      };
    }

    if (table === "job_files") {
      return {
        select: jobFilesSelect,
      };
    }

    if (table === "project_jobs") {
      return {
        select: projectJobsSelect,
      };
    }

    if (table === "quote_requests") {
      return {
        select: quoteRequestsSelect,
      };
    }

    if (table === "service_request_line_items") {
      return {
        select: serviceRequestLineItemsSelect,
      };
    }

    if (table === "published_quote_packages") {
      return {
        select: publishedPackagesSelect,
      };
    }

    if (table === "published_quote_options") {
      return {
        select: publishedOptionsSelect,
      };
    }

    if (table === "client_selections") {
      return {
        select: clientSelectionsSelect,
      };
    }

    if (table === "user_pinned_projects") {
      return {
        select: pinnedProjectsSelect,
        delete: pinnedProjectsDelete,
        upsert: pinnedProjectsUpsert,
      };
    }

    if (table === "user_pinned_jobs") {
      return {
        select: pinnedJobsSelect,
        delete: pinnedJobsDelete,
        upsert: pinnedJobsUpsert,
      };
    }

    if (table === "vendor_quote_results") {
      return {
        select: vendorQuoteResultsSelect,
      };
    }

    if (table === "work_queue") {
      return {
        select: workQueueSelect,
        insert: workQueueInsert,
      };
    }

    throw new Error(`Unexpected table: ${table}`);
  });

  return {
    authGetSession,
    authGetUser,
    from,
    membershipsEq,
    membershipsOrder,
    membershipsSelect,
    jobsEq,
    jobsIn,
    jobsIs,
    jobsNot,
    jobsOrder,
    jobsQuery,
    jobsSelect,
    jobsSingle,
    jobFilesEq,
    jobFilesIn,
    jobFilesOrder,
    jobFilesQuery,
    jobFilesSelect,
    partsEq,
    partsIn,
    partsOrder,
    partsQuery,
    partsSelect,
    projectsOrder,
    projectsEq,
    projectsIn,
    projectsIs,
    projectsNot,
    projectsQuery,
    projectsSelect,
    projectsMaybeSingle,
    projectsSingle,
    projectJobsEq,
    projectJobsIn,
    projectJobsOrder,
    projectJobsQuery,
    projectJobsSelect,
    publishedPackagesOrder,
    publishedOptionsIn,
    publishedOptionsOrder,
    clientSelectionsOrder,
    quoteRequestsIn,
    quoteRequestsOrder,
    quoteRequestsQuery,
    quoteRequestsSelect,
    serviceRequestLineItemsEqJobId,
    serviceRequestLineItemsEqScope,
    serviceRequestLineItemsEqServiceType,
    serviceRequestLineItemsIn,
    serviceRequestLineItemsOrder,
    serviceRequestLineItemsQuery,
    serviceRequestLineItemsSelect,
    pinnedJobsDelete,
    pinnedJobsDeleteEqFirst,
    pinnedJobsDeleteEqSecond,
    pinnedJobsEq,
    pinnedJobsOrder,
    pinnedJobsSelect,
    pinnedJobsUpsert,
    pinnedProjectsDelete,
    pinnedProjectsDeleteEqFirst,
    pinnedProjectsDeleteEqSecond,
    pinnedProjectsEq,
    pinnedProjectsOrder,
    pinnedProjectsSelect,
    pinnedProjectsUpsert,
    rpc,
    functionsInvoke,
    storageFrom,
    storageUpload,
    vendorQuoteResultsMaybeSingle,
    vendorQuoteResultsEqRequestedQuantity,
    vendorQuoteResultsEqVendor,
    vendorQuoteResultsEqPartId,
    vendorQuoteResultsEqQuoteRunId,
    vendorQuoteResultsSelect,
    workQueueEqJobId,
    workQueueEqQuoteRunId,
    workQueueEqPartId,
    workQueueEqTaskType,
    workQueueIn,
    workQueueSelect,
    workQueueInsert,
    workQueueInsertSelect,
    workQueueInsertSingle,
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: supabaseMock.authGetSession,
      getUser: supabaseMock.authGetUser,
    },
    from: supabaseMock.from,
    storage: {
      from: supabaseMock.storageFrom,
    },
    functions: {
      invoke: supabaseMock.functionsInvoke,
    },
    rpc: supabaseMock.rpc,
  },
}));

vi.mock("sonner", () => ({
  toast: toastMock,
}));

const cleanUploadDeclarationResponse = {
  data: {
    declarationId: "declaration-1",
    answer: "not_controlled",
    termsVersion: "ovd-beta-export-control.v1",
    uploadAllowed: true,
    reasonCode: null,
  },
  error: null,
};

const cleanUploadOptions = { exportControlAnswer: "not_controlled" as const, exportControlAnsweredAs: "user-1" };

function createMockFile(contents: string, name: string, options: { type?: string } = {}): File {
  const bytes = new TextEncoder().encode(contents);

  return {
    name,
    size: bytes.byteLength,
    type: options.type ?? "",
    lastModified: Date.now(),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
}

function createStorageMock() {
  const values = new Map<string, string>();

  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      values.delete(key);
    }),
    clear: vi.fn(() => {
      values.clear();
    }),
  };
}

import {
  ClientIntakeCompatibilityError,
  checkClientIntakeCompatibility,
  createClientDraft,
  createJob,
  createJobsFromUploadFiles,
  createProject,
  archiveJob,
  deleteArchivedJobs,
  deleteArchivedJob,
  enqueueDebugVendorQuote,
  fetchAccessibleProjects,
  fetchAccessibleJobs,
  fetchArchivedJobs,
  fetchAppSessionData,
  fetchClientQuoteWorkspaceByJobIds,
  fetchJobAggregate,
  fetchJobPartSummariesByJobIds,
  fetchProject,
  fetchWorkerReadiness,
  findDuplicateUploadSelections,
  fetchSidebarPins,
  getClientIntakeCompatibilityMessage,
  inferFileKind,
  pinJob,
  pinProject,
  persistClientQuoteSelection,
  getProviderDispatchScope,
  getXometryBetaDispatchScope,
  requestProviderDispatch,
  requestXometryBetaDispatch,
  requestDebugExtraction,
  requestManualQuote,
  requestManualQuotes,
  requestQuote,
  requestQuotes,
  resetClientPartPropertyOverrides,
  resetClientIntakeSchemaAvailabilityForTests,
  resetJobArchivingSchemaAvailabilityForTests,
  isProjectCollaborationSchemaUnavailable,
  resetProjectCollaborationSchemaAvailabilityForTests,
  updateClientPartRequest,
  unarchiveJob,
  unpinJob,
  unpinProject,
  uploadFilesToJob,
  uploadManualQuoteEvidence,
} from "./api";
import { fetchProjectAssigneeProfiles } from "./api/projects-api";
import type { ClientPartRequestUpdateInput } from "./types";

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    const stats = statSync(path);

    if (stats.isDirectory()) {
      return listSourceFiles(path);
    }

    if (!path.endsWith(".ts") && !path.endsWith(".tsx")) {
      return [];
    }

    if (path.endsWith(".test.ts") || path.endsWith(".test.tsx")) {
      return [];
    }

    return [path];
  });
}

function countRequestedServiceKindReads(content: string): number {
  const marker = 'from("jobs").select(';
  let count = 0;
  let index = content.indexOf(marker);

  while (index !== -1) {
    const window = content.slice(index, index + 500);

    if (window.includes("requested_service_kinds")) {
      count += 1;
    }

    index = content.indexOf(marker, index + marker.length);
  }

  return count;
}

function makeClientPartRequestUpdateInput(
  overrides: Partial<ClientPartRequestUpdateInput> = {},
): ClientPartRequestUpdateInput {
  return {
    jobId: "job-1",
    requestedServiceKinds: ["manufacturing_quote"],
    primaryServiceKind: "manufacturing_quote",
    serviceNotes: "Need this fast",
    description: "Bracket",
    partNumber: "1093-05589",
    revision: "A",
    material: "6061 aluminum",
    finish: "Clear anodize",
    threads: null,
    tightestToleranceInch: 0.005,
    process: "CNC milling",
    notes: "Deburr all edges",
    quantity: 10,
    requestedQuoteQuantities: [10, 25],
    requestedByDate: null,
    shipping: {
      requestedByDateOverride: null,
      packagingNotes: "Boxed",
      shippingNotes: null,
    },
    certifications: {
      requiredCertifications: [],
      materialCertificationRequired: true,
      certificateOfConformanceRequired: null,
      inspectionLevel: null,
      notes: null,
    },
    sourcing: {
      regionPreferenceOverride: null,
      preferredSuppliers: ["xometry"],
      materialProvisioning: null,
      notes: null,
    },
    release: {
      releaseStatus: null,
      reviewDisposition: null,
      quoteBlockedUntilRelease: null,
      notes: null,
    },
    ...overrides,
  };
}

function buildExpectedClientPartRequestRpcArgs(
  input: ClientPartRequestUpdateInput,
  includeThreads: boolean,
) {
  return {
    p_job_id: input.jobId,
    p_requested_service_kinds: input.requestedServiceKinds,
    p_primary_service_kind: input.primaryServiceKind ?? null,
    p_service_notes: input.serviceNotes ?? null,
    p_description: input.description ?? null,
    p_part_number: input.partNumber ?? null,
    p_revision: input.revision ?? null,
    p_material: input.material,
    p_finish: input.finish ?? null,
    ...(includeThreads ? { p_threads: input.threads ?? null } : {}),
    p_tightest_tolerance_inch: input.tightestToleranceInch ?? null,
    p_process: input.process ?? null,
    p_notes: input.notes ?? null,
    p_quantity: input.quantity,
    p_requested_quote_quantities: input.requestedQuoteQuantities,
    p_requested_by_date: input.requestedByDate ?? null,
    p_shipping: input.shipping,
    p_certifications: input.certifications,
    p_sourcing: input.sourcing,
    p_release: input.release,
  };
}

describe("quotes api helpers", () => {
  let storageMock: ReturnType<typeof createStorageMock>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-03T12:34:56.000Z"));
    storageMock = createStorageMock();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: storageMock,
    });
    resetStartupAuthBootstrapForTests();
    resetPlatformAdminRpcAvailabilityForTests();
    resetClientIntakeSchemaAvailabilityForTests();
    resetJobArchivingSchemaAvailabilityForTests();
    resetProjectCollaborationSchemaAvailabilityForTests();
    supabaseMock.projectsOrder.mockImplementation(() => supabaseMock.projectsQuery);
    supabaseMock.projectsIs.mockImplementation(() => supabaseMock.projectsQuery);
    supabaseMock.projectsNot.mockImplementation(() => supabaseMock.projectsQuery);
    supabaseMock.projectsEq.mockImplementation(() => supabaseMock.projectsQuery);
    supabaseMock.projectsIn.mockImplementation(() => supabaseMock.projectsQuery);
    supabaseMock.projectsSelect.mockImplementation(() => supabaseMock.projectsQuery);
    supabaseMock.jobsOrder.mockImplementation(() => supabaseMock.jobsQuery);
    supabaseMock.jobsIs.mockImplementation(() => supabaseMock.jobsQuery);
    supabaseMock.jobsNot.mockImplementation(() => supabaseMock.jobsQuery);
    supabaseMock.jobsEq.mockImplementation(() => supabaseMock.jobsQuery);
    supabaseMock.jobsIn.mockImplementation(() => supabaseMock.jobsQuery);
    supabaseMock.jobsSelect.mockImplementation(() => supabaseMock.jobsQuery);
    supabaseMock.partsEq.mockImplementation(() => supabaseMock.partsQuery);
    supabaseMock.partsIn.mockImplementation(() => supabaseMock.partsQuery);
    supabaseMock.partsSelect.mockImplementation(() => supabaseMock.partsQuery);
    supabaseMock.jobFilesEq.mockImplementation(() => supabaseMock.jobFilesQuery);
    supabaseMock.jobFilesIn.mockImplementation(() => supabaseMock.jobFilesQuery);
    supabaseMock.jobFilesSelect.mockImplementation(() => supabaseMock.jobFilesQuery);
    supabaseMock.projectJobsEq.mockImplementation(() => supabaseMock.projectJobsQuery);
    supabaseMock.projectJobsIn.mockImplementation(() => supabaseMock.projectJobsQuery);
    supabaseMock.projectJobsSelect.mockImplementation(() => supabaseMock.projectJobsQuery);
    supabaseMock.quoteRequestsIn.mockImplementation(() => supabaseMock.quoteRequestsQuery);
    supabaseMock.quoteRequestsOrder.mockImplementation(() => supabaseMock.quoteRequestsQuery);
    supabaseMock.quoteRequestsSelect.mockImplementation(() => supabaseMock.quoteRequestsQuery);
    supabaseMock.serviceRequestLineItemsEqScope.mockImplementation(() => supabaseMock.serviceRequestLineItemsQuery);
    supabaseMock.serviceRequestLineItemsEqServiceType.mockImplementation(() => ({
      eq: supabaseMock.serviceRequestLineItemsEqScope,
      order: supabaseMock.serviceRequestLineItemsOrder,
    }));
    supabaseMock.serviceRequestLineItemsEqJobId.mockImplementation(() => ({
      order: supabaseMock.serviceRequestLineItemsOrder,
    }));
    supabaseMock.serviceRequestLineItemsIn.mockImplementation(() => ({
      eq: supabaseMock.serviceRequestLineItemsEqServiceType,
      order: supabaseMock.serviceRequestLineItemsOrder,
    }));
    supabaseMock.serviceRequestLineItemsOrder.mockImplementation(() => supabaseMock.serviceRequestLineItemsQuery);
    supabaseMock.serviceRequestLineItemsSelect.mockImplementation(() => supabaseMock.serviceRequestLineItemsQuery);
    supabaseMock.publishedPackagesOrder.mockResolvedValue({ data: [], error: null });
    supabaseMock.publishedOptionsOrder.mockResolvedValue({ data: [], error: null });
    supabaseMock.clientSelectionsOrder.mockResolvedValue({ data: [], error: null });
    supabaseMock.authGetSession.mockResolvedValue({
      data: {
        session: {
          access_token: "token-1",
          user: {
            id: "user-1",
          },
        },
      },
      error: null,
    });
    supabaseMock.authGetUser.mockResolvedValue({
      data: {
        user: {
          id: "user-1",
        },
      },
      error: null,
    });
    supabaseMock.rpc.mockResolvedValue({
      data: false,
      error: null,
    });
    vi.stubGlobal("crypto", {
      randomUUID: vi.fn(() => "uuid-default"),
      subtle: {
        digest: vi.fn(async (_algorithm: string, data: BufferSource) => {
          const isArrayBuffer =
            Object.prototype.toString.call(data) === "[object ArrayBuffer]" ||
            data?.constructor?.name === "ArrayBuffer";
          const bytes =
            isArrayBuffer
              ? Buffer.from(new Uint8Array(data as ArrayBuffer))
              : ArrayBuffer.isView(data)
                ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
                : Buffer.alloc(0);
          const digest = createHash("sha256").update(Buffer.from(bytes)).digest();
          return Uint8Array.from(digest).buffer;
        }),
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    storageMock.clear();
    resetStartupAuthBootstrapForTests();
    resetPlatformAdminRpcAvailabilityForTests();
  });

  it("infers CAD, drawing, and other file kinds case-insensitively", () => {
    expect(inferFileKind("assembly.STEP")).toBe("cad");
    expect(inferFileKind("print.PDF")).toBe("drawing");
    expect(inferFileKind("notes.txt")).toBe("other");
  });

  it("unarchives a job through the dedicated RPC", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({ data: "job-123", error: null });

    await expect(unarchiveJob("job-123")).resolves.toBe("job-123");

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_unarchive_job", {
      p_job_id: "job-123",
    });
  });

  it("falls back to the archive edge function when the unarchive RPC is missing from schema cache", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "PGRST202",
        message: "Could not find the function public.api_unarchive_job(p_job_id) in the schema cache",
        details: null,
        hint: null,
      },
    });
    supabaseMock.functionsInvoke.mockResolvedValueOnce({
      data: {
        jobId: "job-123",
      },
      error: null,
    });

    await expect(unarchiveJob("job-123")).resolves.toBe("job-123");

    expect(supabaseMock.functionsInvoke).toHaveBeenCalledWith("job-archive-fallback", {
      body: {
        action: "unarchive",
        jobId: "job-123",
      },
    });
  });

  it("deletes archived jobs through the shared cleanup RPC", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        deletedJobIds: ["job-123", "job-456"],
        failures: [],
      },
      error: null,
    });

    await expect(deleteArchivedJobs(["job-123", "job-456"])).resolves.toEqual({
      deletedJobIds: ["job-123", "job-456"],
      failures: [],
    });

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_delete_archived_jobs", {
      p_job_ids: ["job-123", "job-456"],
    });
  });

  it("deletes a single archived job through the shared cleanup RPC", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        deletedJobIds: ["job-123"],
        failures: [],
      },
      error: null,
    });

    await expect(deleteArchivedJob("job-123")).resolves.toBe("job-123");

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_delete_archived_jobs", {
      p_job_ids: ["job-123"],
    });
  });

  it("falls back to edge-backed archived delete when hosted storage rejects direct table deletes", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "42501",
        message: "Direct deletion from storage tables is not allowed. Use the Storage API instead.",
        details: null,
        hint: null,
      },
    });
    supabaseMock.functionsInvoke
      .mockResolvedValueOnce({
        data: {
          jobId: "job-123",
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          jobId: "job-456",
        },
        error: null,
      });

    await expect(deleteArchivedJobs(["job-123", "job-456"])).resolves.toEqual({
      deletedJobIds: ["job-123", "job-456"],
      failures: [],
    });

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_delete_archived_jobs", {
      p_job_ids: ["job-123", "job-456"],
    });
    expect(supabaseMock.functionsInvoke).toHaveBeenNthCalledWith(1, "job-archive-fallback", {
      body: {
        action: "delete",
        jobId: "job-123",
      },
    });
    expect(supabaseMock.functionsInvoke).toHaveBeenNthCalledWith(2, "job-archive-fallback", {
      body: {
        action: "delete",
        jobId: "job-456",
      },
    });
  });

  it("returns partial results when edge-backed archived delete fallback fails for one job", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "42501",
        message: "Direct deletion from storage tables is not allowed. Use the Storage API instead.",
        details: null,
        hint: null,
      },
    });
    supabaseMock.functionsInvoke
      .mockResolvedValueOnce({
        data: {
          jobId: "job-123",
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: null,
        error: new FunctionsHttpError(
          new Response(
            JSON.stringify({
              error: "Part not found, not archived, or you do not have permission to delete it.",
            }),
            {
              status: 403,
              headers: {
                "Content-Type": "application/json",
              },
            },
          ),
        ),
      });

    await expect(deleteArchivedJobs(["job-123", "job-999"])).resolves.toMatchObject({
      deletedJobIds: ["job-123"],
      failures: [
        {
          jobId: "job-999",
          message: "Part not found, not archived, or you do not have permission to delete it.",
          reporting: {
            operation: "archived_delete",
            fallbackPath: "job-archive-fallback",
            failureCategory: "edge_http_error",
            httpStatus: 403,
            hasResponseBody: true,
          },
        },
      ],
    });
  });

  it("classifies not-deployed edge fallback failures for archived delete errors", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://previewref.supabase.co");

    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "42501",
        message: "Direct deletion from storage tables is not allowed. Use the Storage API instead.",
        details: null,
        hint: null,
      },
    });
    supabaseMock.functionsInvoke.mockResolvedValueOnce({
      data: null,
      error: new FunctionsHttpError(
        new Response(
          JSON.stringify({
            error: "cleanup service is not deployed in this environment.",
          }),
          {
            status: 404,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      ),
    });

    const result = await deleteArchivedJobs(["job-123"]);

    expect(result).toMatchObject({
      deletedJobIds: [],
      failures: [
        {
          jobId: "job-123",
          message:
            "Permanent deletion is unavailable in this environment because the cleanup service is not deployed.",
          reporting: {
            operation: "archived_delete",
            fallbackPath: "job-archive-fallback",
            failureCategory: "edge_not_deployed",
            httpStatus: 404,
            hasResponseBody: true,
            functionUrl: "https://previewref.supabase.co/functions/v1/job-archive-fallback",
          },
        },
      ],
    });
  });

  it("classifies edge fallback reachability failures for archived delete errors", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://previewref.supabase.co");

    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "42501",
        message: "Direct deletion from storage tables is not allowed. Use the Storage API instead.",
        details: null,
        hint: null,
      },
    });
    supabaseMock.functionsInvoke.mockResolvedValueOnce({
      data: null,
      error: new Error("Failed to send a request to the Edge Function"),
    });

    const result = await deleteArchivedJobs(["job-123"]);

    expect(result).toMatchObject({
      deletedJobIds: [],
      failures: [
        {
          jobId: "job-123",
          message:
            "Permanent deletion is temporarily unavailable because the cleanup service could not be reached. Please try again.",
          reporting: {
            operation: "archived_delete",
            fallbackPath: "job-archive-fallback",
            failureCategory: "edge_unreachable",
            supabaseOrigin: "https://previewref.supabase.co",
            supabaseProjectRef: "previewref",
            functionPath: "/functions/v1/job-archive-fallback",
            functionUrl: "https://previewref.supabase.co/functions/v1/job-archive-fallback",
            rawErrorName: "Error",
            rawErrorMessage: "Failed to send a request to the Edge Function",
            hasResponseBody: false,
          },
        },
      ],
    });
  });

  it("annotates misconfigured edge fallback errors with archived delete reporting metadata", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "42501",
        message: "Direct deletion from storage tables is not allowed. Use the Storage API instead.",
        details: null,
        hint: null,
      },
    });
    supabaseMock.functionsInvoke.mockResolvedValueOnce({
      data: null,
      error: new FunctionsHttpError(
        new Response(
          JSON.stringify({
            error: "Archived part deletion requires SUPABASE_SERVICE_ROLE_KEY for storage cleanup.",
          }),
          {
            status: 500,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      ),
    });

    try {
      await deleteArchivedJob("job-123");
      throw new Error("Expected archived delete to fail.");
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(
        "Archived part deletion requires SUPABASE_SERVICE_ROLE_KEY for storage cleanup.",
      );
      expect(getArchivedDeleteReporting(error)).toMatchObject({
        failureCategory: "edge_misconfigured",
        fallbackPath: "job-archive-fallback",
        httpStatus: 500,
        hasResponseBody: true,
        functionName: "job-archive-fallback",
      });
    }
  });

  it("surfaces storage cleanup rollback failures from the archived delete edge fallback", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "42501",
        message: "Direct deletion from storage tables is not allowed. Use the Storage API instead.",
        details: null,
        hint: null,
      },
    });
    supabaseMock.functionsInvoke.mockResolvedValueOnce({
      data: null,
      error: new FunctionsHttpError(
        new Response(
          JSON.stringify({
            error: "Archived part deletion failed during storage cleanup. No records were deleted. Please retry.",
          }),
          {
            status: 500,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      ),
    });

    const result = await deleteArchivedJobs(["job-123"]);

    expect(result).toMatchObject({
      deletedJobIds: [],
      failures: [
        {
          jobId: "job-123",
          message:
            "Archived part deletion failed during storage cleanup. No records were deleted. Please retry.",
          reporting: {
            operation: "archived_delete",
            fallbackPath: "job-archive-fallback",
            failureCategory: "edge_http_error",
            httpStatus: 500,
            hasResponseBody: true,
          },
        },
      ],
    });
  });

  it("falls back to the legacy single-delete RPC when the bulk delete RPC is unavailable", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "PGRST202",
        message: "Could not find the function public.api_delete_archived_jobs(p_job_ids) in the schema cache",
        details: null,
        hint: null,
      },
    });
    supabaseMock.rpc.mockResolvedValueOnce({
      data: "job-123",
      error: null,
    });

    await expect(deleteArchivedJob("job-123")).resolves.toBe("job-123");

    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(2, "api_delete_archived_job", {
      p_job_id: "job-123",
    });
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "Archived delete capability unavailable",
      expect.objectContaining({
        operation: "single",
        reason: "api_delete_archived_jobs unavailable; falling back to legacy single-delete contract",
      }),
    );
  });

  it("falls back from the legacy single-delete RPC to the edge function when hosted storage rejects direct table deletes", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_delete_archived_jobs(p_job_ids) in the schema cache",
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "42501",
          message: "Direct deletion from storage tables is not allowed. Use the Storage API instead.",
          details: null,
          hint: null,
        },
      });
    supabaseMock.functionsInvoke.mockResolvedValueOnce({
      data: {
        jobId: "job-123",
      },
      error: null,
    });

    await expect(deleteArchivedJob("job-123")).resolves.toBe("job-123");

    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(2, "api_delete_archived_job", {
      p_job_id: "job-123",
    });
    expect(supabaseMock.functionsInvoke).toHaveBeenCalledWith("job-archive-fallback", {
      body: {
        action: "delete",
        jobId: "job-123",
      },
    });
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "Archived delete capability unavailable",
      expect.objectContaining({
        operation: "single",
        reason: "api_delete_archived_jobs unavailable; falling back to legacy single-delete contract",
      }),
    );
  });

  it("falls back to the legacy single-delete contract for bulk deletes when the bulk RPC is unavailable", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "PGRST202",
        message: "Could not find the function public.api_delete_archived_jobs(p_job_ids) in the schema cache",
        details: null,
        hint: null,
      },
    });
    supabaseMock.rpc
      .mockResolvedValueOnce({ data: "job-123", error: null })
      .mockResolvedValueOnce({ data: "job-456", error: null });

    await expect(deleteArchivedJobs(["job-123", "job-456"])).resolves.toEqual({
      deletedJobIds: ["job-123", "job-456"],
      failures: [],
    });

    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(2, "api_delete_archived_job", {
      p_job_id: "job-123",
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(3, "api_delete_archived_job", {
      p_job_id: "job-456",
    });
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "Archived delete capability unavailable",
      expect.objectContaining({
        operation: "bulk",
        reason: "api_delete_archived_jobs unavailable; falling back to legacy single-delete contract",
      }),
    );
  });

  it("returns partial success results for bulk archived deletes", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        deletedJobIds: ["job-123"],
        failures: [
          {
            jobId: "job-999",
            message: "Part not found, not archived, or you do not have permission to delete it.",
          },
        ],
      },
      error: null,
    });

    await expect(deleteArchivedJobs(["job-123", "job-999"])).resolves.toEqual({
      deletedJobIds: ["job-123"],
      failures: [
        {
          jobId: "job-999",
          message: "Part not found, not archived, or you do not have permission to delete it.",
        },
      ],
    });

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_delete_archived_jobs", {
      p_job_ids: ["job-123", "job-999"],
    });
  });

  it("filters malformed archived delete payload entries while preserving valid reporting", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        deletedJobIds: ["job-123", 42, null],
        failures: [
          null,
          {
            jobId: "job-456",
            message: "Archived delete cleanup service missing.",
            reporting: {
              operation: "archived_delete",
              fallbackPath: "job-archive-fallback",
              failureCategory: "edge_not_deployed",
              failureSummary:
                "Permanent deletion is unavailable in this environment because the cleanup service is not deployed.",
              likelyCause:
                "The job-archive-fallback Edge Function is unavailable in the active Supabase project.",
              recommendedChecks: ["Verify that job-archive-fallback is deployed to the active Supabase project."],
              httpStatus: 404,
              hasResponseBody: true,
            },
          },
          {
            jobId: "job-789",
          },
          {
            message: "Missing job id",
          },
          {
            jobId: "job-999",
            message: 7,
          },
        ],
      },
      error: null,
    });

    await expect(deleteArchivedJobs(["job-123", "job-456"])).resolves.toEqual({
      deletedJobIds: ["job-123"],
      failures: [
        {
          jobId: "job-456",
          message: "Archived delete cleanup service missing.",
          reporting: {
            operation: "archived_delete",
            fallbackPath: "job-archive-fallback",
            failureCategory: "edge_not_deployed",
            failureSummary:
              "Permanent deletion is unavailable in this environment because the cleanup service is not deployed.",
            likelyCause:
              "The job-archive-fallback Edge Function is unavailable in the active Supabase project.",
            recommendedChecks: ["Verify that job-archive-fallback is deployed to the active Supabase project."],
            supabaseOrigin: null,
            supabaseProjectRef: null,
            functionName: null,
            functionPath: null,
            functionUrl: null,
            httpStatus: 404,
            hasResponseBody: true,
            rawErrorName: null,
            rawErrorMessage: null,
            rawErrorStatus: null,
            partIds: [],
            organizationId: null,
            userId: null,
          },
        },
      ],
    });
  });

  it("throws when the bulk delete RPC omits deletedJobIds", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        failures: [],
      },
      error: null,
    });

    await expect(deleteArchivedJobs(["job-123"])).rejects.toThrow(
      "api_delete_archived_jobs returned an invalid deletedJobIds field.",
    );
  });

  it("throws when the bulk delete RPC omits failures", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        deletedJobIds: ["job-123"],
      },
      error: null,
    });

    await expect(deleteArchivedJobs(["job-123"])).rejects.toThrow(
      "api_delete_archived_jobs returned an invalid failures field.",
    );
  });

  it("normalizes raw bulk delete RPC errors into readable messages", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "23503",
        message:
          'update or delete on table "vendor_quote_results" violates foreign key constraint "published_quote_options_source_vendor_quote_id_fkey" on table "published_quote_options"',
        details: 'Key (id)=(quote-result-1) is still referenced from table "published_quote_options".',
        hint: null,
      },
    });

    await expect(deleteArchivedJobs(["job-123"])).rejects.toThrow(
      "Failed to permanently delete part because related records still exist.",
    );
  });

  it("surfaces authorization failures from the bulk delete payload for single deletes", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        deletedJobIds: [],
        failures: [
          {
            jobId: "job-123",
            message: "Part not found, not archived, or you do not have permission to delete it.",
          },
        ],
      },
      error: null,
    });

    await expect(deleteArchivedJob("job-123")).rejects.toThrow(
      "Part not found, not archived, or you do not have permission to delete it.",
    );
  });

  it("throws a targeted migration error when both bulk and legacy delete RPCs are unavailable", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_delete_archived_jobs(p_job_ids) in the schema cache",
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_delete_archived_job(p_job_id) in the schema cache",
          details: null,
          hint: null,
        },
      });

    await expect(deleteArchivedJob("job-123")).rejects.toThrow(
      "Permanent deletion is unavailable until the latest deletion migrations are applied and the PostgREST schema cache is refreshed.",
    );

    expect(supabaseMock.functionsInvoke).not.toHaveBeenCalledWith("job-archive-fallback", expect.anything());
    expect(consoleErrorSpy).toHaveBeenNthCalledWith(
      1,
      "Archived delete capability unavailable",
      expect.objectContaining({
        operation: "single",
        reason: "api_delete_archived_jobs unavailable; falling back to legacy single-delete contract",
      }),
    );
    expect(consoleErrorSpy).toHaveBeenNthCalledWith(
      2,
      "Archived delete capability unavailable",
      expect.objectContaining({
        operation: "single",
        reason: "api_delete_archived_job unavailable; archive delete migrations missing or schema cache is stale",
      }),
    );
  });

  it("throws the same targeted migration error for bulk deletes when both delete RPCs are unavailable", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_delete_archived_jobs(p_job_ids) in the schema cache",
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_delete_archived_job(p_job_id) in the schema cache",
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_delete_archived_job(p_job_id) in the schema cache",
          details: null,
          hint: null,
        },
      });

    await expect(deleteArchivedJobs(["job-123", "job-456"])).rejects.toThrow(
      "Permanent deletion is unavailable until the latest deletion migrations are applied and the PostgREST schema cache is refreshed.",
    );

    expect(supabaseMock.functionsInvoke).not.toHaveBeenCalledWith("job-archive-fallback", expect.anything());
    expect(consoleErrorSpy).toHaveBeenNthCalledWith(
      1,
      "Archived delete capability unavailable",
      expect.objectContaining({
        operation: "bulk",
        reason: "api_delete_archived_jobs unavailable; falling back to legacy single-delete contract",
      }),
    );
    expect(consoleErrorSpy).toHaveBeenNthCalledWith(
      2,
      "Archived delete capability unavailable",
      expect.objectContaining({
        operation: "bulk",
        reason: "api_delete_archived_job unavailable; archive delete migrations missing or schema cache is stale",
      }),
    );
  });

  it("archives a job through the fallback when shared project tables are unavailable", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "42P01",
        message: 'relation "public.project_jobs" does not exist',
        details: null,
        hint: null,
      },
    });
    supabaseMock.functionsInvoke.mockResolvedValueOnce({
      data: {
        jobId: "job-123",
      },
      error: null,
    });

    await expect(archiveJob("job-123")).resolves.toBe("job-123");

    expect(supabaseMock.functionsInvoke).toHaveBeenCalledWith("job-archive-fallback", {
      body: {
        action: "archive",
        jobId: "job-123",
      },
    });
  });

  it("falls back to legacy job selection columns when service-intent fields are absent", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: [],
      error: null,
    });
    supabaseMock.jobsIn
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "42703",
          message: 'column jobs.requested_service_kinds does not exist',
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: [
          {
            id: "job-1",
            selected_vendor_quote_offer_id: null,
            requested_quote_quantities: [5],
            requested_by_date: "2026-04-01",
          },
        ],
        error: null,
      });
    supabaseMock.partsOrder.mockResolvedValueOnce({
      data: [
        {
          job_id: "job-1",
          quantity: 5,
          approved_part_requirements: null,
        },
      ],
      error: null,
    });
    supabaseMock.jobFilesOrder.mockResolvedValueOnce({
      data: [
        {
          job_id: "job-1",
          normalized_name: "1234-56789-A.step",
          original_name: "1234-56789-A.step",
          file_kind: "cad",
        },
      ],
      error: null,
    });

    await expect(fetchJobPartSummariesByJobIds(["job-1"])).resolves.toEqual([
      expect.objectContaining({
        jobId: "job-1",
        partNumber: "1234-56789",
        revision: null,
        requestedServiceKinds: ["manufacturing_quote"],
        primaryServiceKind: "manufacturing_quote",
        serviceNotes: null,
        requestedQuoteQuantities: [5],
        requestedByDate: "2026-04-01",
      }),
    ]);

    expect(supabaseMock.jobsSelect).toHaveBeenNthCalledWith(
      1,
      "id, selected_vendor_quote_offer_id, requested_service_kinds, primary_service_kind, service_notes, requested_quote_quantities, requested_by_date",
    );
    expect(supabaseMock.jobsSelect).toHaveBeenNthCalledWith(
      2,
      "id, selected_vendor_quote_offer_id, requested_quote_quantities, requested_by_date",
    );
  });

  it("uses the centralized selection accessor without fallback when service-intent columns are available", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: [],
      error: null,
    });
    supabaseMock.jobsIn.mockResolvedValueOnce({
      data: [
        {
          id: "job-1",
          selected_vendor_quote_offer_id: null,
          requested_service_kinds: ["manufacturing_quote"],
          primary_service_kind: "manufacturing_quote",
          service_notes: "Anodize after machining",
          requested_quote_quantities: [7],
          requested_by_date: "2026-04-03",
        },
      ],
      error: null,
    });
    supabaseMock.partsOrder.mockResolvedValueOnce({
      data: [
        {
          job_id: "job-1",
          quantity: 7,
          approved_part_requirements: null,
        },
      ],
      error: null,
    });
    supabaseMock.jobFilesOrder.mockResolvedValueOnce({
      data: [
        {
          job_id: "job-1",
          normalized_name: "1234-56789.step",
          original_name: "1234-56789.step",
          file_kind: "cad",
        },
      ],
      error: null,
    });

    await expect(fetchJobPartSummariesByJobIds(["job-1"])).resolves.toEqual([
      expect.objectContaining({
        jobId: "job-1",
        requestedServiceKinds: ["manufacturing_quote"],
        primaryServiceKind: "manufacturing_quote",
        serviceNotes: "Anodize after machining",
        requestedQuoteQuantities: [7],
        requestedByDate: "2026-04-03",
      }),
    ]);

    expect(supabaseMock.jobsSelect).toHaveBeenCalledTimes(1);
    expect(supabaseMock.jobsSelect).toHaveBeenCalledWith(
      "id, selected_vendor_quote_offer_id, requested_service_kinds, primary_service_kind, service_notes, requested_quote_quantities, requested_by_date",
    );
  });

  it("derives selected-offer summary data from the client quote workspace projection", async () => {
    supabaseMock.rpc.mockImplementation((fn: string) => {
      if (fn === "api_list_client_part_metadata") {
        return Promise.resolve({
          data: [
            {
              partId: "part-1",
              jobId: "job-1",
              organizationId: "org-1",
              hasCadFile: true,
              hasDrawingFile: false,
              description: "Bracket",
              partNumber: "1234-56789",
              revision: null,
              material: "6061-T6",
              finish: "Black anodize",
              tightestToleranceInch: 0.005,
              process: "CNC Machining",
              notes: null,
              quantity: 10,
              quoteQuantities: [10],
              requestedByDate: "2026-04-01",
              pageCount: 1,
              warningCount: 0,
              warnings: [],
              missingFields: [],
              reviewFields: [],
              lastFailureCode: null,
              lastFailureMessage: null,
              extractedAt: "2026-03-01T00:00:00Z",
              failedAt: null,
              updatedAt: "2026-03-01T00:00:00Z",
              lifecycle: "succeeded",
            },
          ],
          error: null,
        });
      }

      if (fn === "api_list_client_quote_workspace") {
        return Promise.resolve({
          data: [
            {
              jobId: "job-1",
              latestQuoteRun: null,
              selectedOffer: {
                id: "offer-1",
                vendor_quote_result_id: "quote-1",
                organization_id: "org-1",
                offer_key: "xometry-standard",
                supplier: "Xometry",
                lane_label: "USA / Standard",
                sourcing: "USA",
                tier: "Standard",
                quote_ref: "Q-1",
                quote_date: "2026-03-01",
                unit_price_usd: 10,
                total_price_usd: 100,
                lead_time_business_days: 7,
                ship_receive_by: "2026-03-10",
                due_date: "2026-04-01",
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
                created_at: "2026-03-01T00:00:00Z",
                updated_at: "2026-03-01T00:00:00Z",
              },
              vendorQuotes: [],
            },
          ],
          error: null,
        });
      }

      throw new Error(`Unexpected rpc: ${fn}`);
    });
    supabaseMock.jobsIn.mockResolvedValueOnce({
      data: [
        {
          id: "job-1",
          selected_vendor_quote_offer_id: "offer-1",
          requested_service_kinds: ["manufacturing_quote"],
          primary_service_kind: "manufacturing_quote",
          service_notes: null,
          requested_quote_quantities: [10],
          requested_by_date: "2026-04-01",
        },
      ],
      error: null,
    });
    supabaseMock.partsOrder.mockResolvedValueOnce({
      data: [
        {
          job_id: "job-1",
          quantity: 10,
          approved_part_requirements: null,
        },
      ],
      error: null,
    });
    supabaseMock.jobFilesOrder.mockResolvedValueOnce({
      data: [
        {
          job_id: "job-1",
          normalized_name: "1234-56789.step",
          original_name: "1234-56789.step",
          file_kind: "cad",
        },
      ],
      error: null,
    });

    await expect(fetchJobPartSummariesByJobIds(["job-1"])).resolves.toEqual([
      expect.objectContaining({
        jobId: "job-1",
        selectedSupplier: "Xometry",
        selectedPriceUsd: 100,
        selectedLeadTimeBusinessDays: 7,
      }),
    ]);
  });

  it("resets project-side part property overrides through the dedicated RPC", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: "job-1",
      error: null,
    });

    await expect(
      resetClientPartPropertyOverrides({
        jobId: "job-1",
        fields: ["description", "threads"],
      }),
    ).resolves.toBe("job-1");

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_reset_client_part_property_overrides", {
      p_job_id: "job-1",
      p_fields: ["description", "threads"],
    });
  });

  it("uses the newest quote request fallback when created_at ties by ordering on id", async () => {
    mockClientQuoteWorkspaceScaffolding();
    supabaseMock.quoteRequestsOrder
      .mockImplementationOnce(() => supabaseMock.quoteRequestsQuery)
      .mockResolvedValueOnce({
        data: [
          // Same-timestamp UUID ordering only makes the tie-break deterministic, not truly newer.
          buildQuoteRequestRecord({
            id: "9a6b0c6d-2d5f-4f77-9a15-222222222222",
          }),
          buildQuoteRequestRecord({
            id: "2f6e3c5c-0f6a-4b74-a7fa-111111111111",
            status: "failed",
            failure_reason: "Quote collection failed before a usable vendor response was received.",
            failed_at: "2026-03-02T10:00:00Z",
          }),
        ],
        error: null,
      });
    supabaseMock.serviceRequestLineItemsOrder
      .mockImplementationOnce(() => supabaseMock.serviceRequestLineItemsQuery)
      .mockResolvedValueOnce({
        data: [buildServiceRequestLineItemRecord()],
        error: null,
      });

    const [workspaceItem] = await fetchClientQuoteWorkspaceByJobIds(["job-1"]);
    const latestQuoteRequest = workspaceItem?.latestQuoteRequest ?? null;

    expect(latestQuoteRequest?.id).toBe("9a6b0c6d-2d5f-4f77-9a15-222222222222");
    expect(latestQuoteRequest?.status).toBe("queued");
    expect(workspaceItem?.serviceRequestLineItem?.id).toBe("line-item-1");
    expect(supabaseMock.quoteRequestsOrder).toHaveBeenNthCalledWith(1, "created_at", { ascending: false });
    expect(supabaseMock.quoteRequestsOrder).toHaveBeenNthCalledWith(2, "id", { ascending: false });
    expect(supabaseMock.serviceRequestLineItemsEqServiceType).toHaveBeenCalledWith("service_type", "manufacturing_quote");
    expect(supabaseMock.serviceRequestLineItemsEqScope).toHaveBeenCalledWith("scope", "part");
  });

  it("retains the latest package identity while its options and selection are empty", async () => {
    mockClientQuoteWorkspaceScaffolding([]);
    supabaseMock.quoteRequestsOrder
      .mockImplementationOnce(() => supabaseMock.quoteRequestsQuery)
      .mockResolvedValueOnce({ data: [], error: null });
    supabaseMock.serviceRequestLineItemsOrder
      .mockImplementationOnce(() => supabaseMock.serviceRequestLineItemsQuery)
      .mockResolvedValueOnce({ data: [], error: null });
    supabaseMock.publishedPackagesOrder.mockResolvedValueOnce({
      data: [{ id: "new-package", job_id: "job-1", published_at: "2026-03-03T11:00:00Z" }],
      error: null,
    });
    supabaseMock.publishedOptionsOrder.mockResolvedValueOnce({ data: [], error: null });
    supabaseMock.clientSelectionsOrder.mockResolvedValueOnce({ data: [], error: null });
    const [item] = await fetchClientQuoteWorkspaceByJobIds(["job-1"]);
    expect(item).toMatchObject({
      publishedQuotePackageId: "new-package", publishedQuoteOptions: [], publishedQuoteSelection: null,
    });
  });

  it("attaches the latest published options and counts only their total-only manual sources", async () => {
    mockClientQuoteWorkspaceScaffolding([{
      id: "quote-1", quote_run_id: "run-latest", organization_id: "org-1", part_id: "part-1",
      vendor: "rmfg", status: "official_quote_received", requested_quantity: 1,
      created_at: "2026-03-03T10:00:00Z", updated_at: "2026-03-03T10:00:00Z",
      raw_payload: { source: "manual-quote-intake" }, artifacts: [],
      offers: ["offer-1", "unpublished"].map((id) => ({
        id, vendor_quote_result_id: "quote-1", unit_price_usd: null, total_price_usd: 500,
        lead_time_business_days: 12,
      })),
    }]);
    supabaseMock.quoteRequestsOrder
      .mockImplementationOnce(() => supabaseMock.quoteRequestsQuery)
      .mockResolvedValueOnce({ data: [], error: null });
    supabaseMock.serviceRequestLineItemsOrder
      .mockImplementationOnce(() => supabaseMock.serviceRequestLineItemsQuery)
      .mockResolvedValueOnce({ data: [], error: null });
    supabaseMock.publishedPackagesOrder.mockResolvedValueOnce({
      data: [
        {
          id: "package-latest",
          organization_id: "org-1",
          job_id: "job-1",
          quote_run_id: "run-latest",
          pricing_policy_id: "policy-1",
          client_summary: null,
          auto_published: true,
          published_by: "user-1",
          published_at: "2026-03-03T11:00:00Z",
          created_at: "2026-03-03T11:00:00Z",
        },
        {
          id: "package-older",
          organization_id: "org-1",
          job_id: "job-1",
          quote_run_id: "run-older",
          pricing_policy_id: "policy-1",
          client_summary: null,
          auto_published: true,
          published_by: "user-1",
          published_at: "2026-03-02T11:00:00Z",
          created_at: "2026-03-02T11:00:00Z",
        },
      ],
      error: null,
    });
    supabaseMock.publishedOptionsOrder.mockResolvedValueOnce({
      data: [
        {
          id: "option-1",
          organization_id: "org-1",
          package_id: "package-latest",
          source_vendor_quote_id: "quote-1",
          source_vendor_quote_offer_id: "offer-1",
          option_kind: "balanced",
          label: "Best overall",
          comparison_summary: null,
          requested_quantity: 1,
          published_price_usd: 700.7,
          lead_time_business_days: 12,
          markup_policy_version: "v1_markup_20",
          created_at: "2026-03-03T11:00:00Z",
        },
      ],
      error: null,
    });
    supabaseMock.clientSelectionsOrder.mockResolvedValueOnce({
      data: [
        {
          id: "selection-1",
          package_id: "package-latest",
          option_id: "option-1",
          organization_id: "org-1",
          selected_by: "user-1",
          note: null,
          created_at: "2026-03-03T11:05:00Z",
        },
      ],
      error: null,
    });

    const [workspaceItem] = await fetchClientQuoteWorkspaceByJobIds(["job-1"]);

    expect(workspaceItem).toMatchObject({
      quoteDataStatus: "available",
      quoteDiagnostics: {
        plottableOfferCount: 1,
        excludedOffers: [{ offerId: "unpublished", reasons: ["missing_unit_price"] }],
      },
    });
    expect(supabaseMock.publishedOptionsIn).toHaveBeenCalledWith("package_id", ["package-latest"]);
    expect(workspaceItem?.publishedQuoteOptions).toEqual([
      expect.objectContaining({
        id: "option-1",
        package_id: "package-latest",
        published_price_usd: 700.7,
      }),
    ]);
    expect(workspaceItem?.publishedQuoteSelection).toEqual(
      expect.objectContaining({
        id: "selection-1",
        package_id: "package-latest",
        option_id: "option-1",
      }),
    );
  });

  it("keeps client lifecycle reads working when the service-request line-item table is unavailable", async () => {
    const missingLineItemsTableError = {
      code: "42P01",
      message: 'relation "public.service_request_line_items" does not exist',
      details: null,
      hint: null,
    };

    mockClientQuoteWorkspaceScaffolding();
    supabaseMock.quoteRequestsOrder
      .mockImplementationOnce(() => supabaseMock.quoteRequestsQuery)
      .mockResolvedValueOnce({
        data: [buildQuoteRequestRecord({ service_request_line_item_id: null })],
        error: null,
      });
    supabaseMock.serviceRequestLineItemsOrder
      .mockImplementationOnce(() => supabaseMock.serviceRequestLineItemsQuery)
      .mockResolvedValueOnce({
        data: null,
        error: missingLineItemsTableError,
      });

    await expect(fetchClientQuoteWorkspaceByJobIds(["job-1"])).resolves.toMatchObject([
      {
        latestQuoteRequest: expect.objectContaining({
          id: "11111111-1111-4111-8111-111111111111",
          status: "queued",
        }),
        serviceRequestLineItem: null,
      },
    ]);
  });

  it("falls back to unfiltered job reads when the archive column is missing", async () => {
    supabaseMock.jobsOrder
      .mockImplementationOnce(() => supabaseMock.jobsQuery)
      .mockResolvedValueOnce({
        data: [
          {
            id: "job-1",
            organization_id: "org-1",
            project_id: null,
            selected_vendor_quote_offer_id: null,
            created_by: "user-1",
            title: "Bracket",
            description: null,
            status: "uploaded",
            source: "client_home",
            active_pricing_policy_id: null,
            tags: [],
            requested_quote_quantities: [1],
            requested_by_date: null,
            archived_at: null,
            created_at: "2026-03-01T00:00:00Z",
            updated_at: "2026-03-01T00:00:00Z",
          },
        ],
        error: null,
      });
    supabaseMock.jobsIs.mockResolvedValueOnce({
      data: null,
      error: {
        code: "42703",
        message: 'column jobs.archived_at does not exist',
        details: null,
        hint: null,
      },
    });

    await expect(fetchAccessibleJobs()).resolves.toEqual([
      expect.objectContaining({
        id: "job-1",
        title: "Bracket",
      }),
    ]);
  });

  it("keeps archived job summaries renderable when project tables are unavailable", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: [],
      error: null,
    });
    supabaseMock.jobsOrder.mockImplementationOnce(() => supabaseMock.jobsQuery);
    supabaseMock.jobsNot.mockResolvedValueOnce({
      data: [
        {
          id: "job-1",
          organization_id: "org-1",
          project_id: null,
          selected_vendor_quote_offer_id: null,
          created_by: "user-1",
          title: "Bracket",
          description: null,
          status: "uploaded",
          source: "client_home",
          active_pricing_policy_id: null,
          tags: [],
          requested_quote_quantities: [5],
          requested_by_date: "2026-04-01",
          archived_at: "2026-03-02T00:00:00Z",
          created_at: "2026-03-01T00:00:00Z",
          updated_at: "2026-03-02T00:00:00Z",
        },
      ],
      error: null,
    });
    supabaseMock.jobsIn
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "42703",
          message: 'column jobs.requested_service_kinds does not exist',
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: [
          {
            id: "job-1",
            selected_vendor_quote_offer_id: null,
            requested_quote_quantities: [5],
            requested_by_date: "2026-04-01",
          },
        ],
        error: null,
      });
    supabaseMock.partsOrder.mockResolvedValueOnce({
      data: [
        {
          job_id: "job-1",
          quantity: 5,
          approved_part_requirements: null,
        },
      ],
      error: null,
    });
    supabaseMock.jobFilesOrder.mockResolvedValueOnce({
      data: [
        {
          job_id: "job-1",
          normalized_name: "1234-56789-A.step",
          original_name: "1234-56789-A.step",
          file_kind: "cad",
        },
      ],
      error: null,
    });
    supabaseMock.projectJobsIn.mockResolvedValueOnce({
      data: null,
      error: {
        code: "42P01",
        message: 'relation "public.project_jobs" does not exist',
        details: null,
        hint: null,
      },
    });

    await expect(fetchArchivedJobs()).resolves.toEqual([
      expect.objectContaining({
        job: expect.objectContaining({
          id: "job-1",
        }),
        summary: expect.objectContaining({
          jobId: "job-1",
          partNumber: "1234-56789",
          revision: null,
        }),
        projectNames: [],
      }),
    ]);
  });

  it.each([
    { code: "42703", fallback: true },
    { code: "PGRST204", fallback: true },
    { code: "42501", fallback: false },
  ])("handles archived file label errors with code $code", async ({ code, fallback }) => {
    supabaseMock.rpc.mockResolvedValueOnce({ data: [], error: null });
    supabaseMock.jobsNot.mockResolvedValueOnce({
      data: [buildClientWorkspaceJobRecord({ archived_at: "2026-03-02T00:00:00Z" })],
      error: null,
    });
    supabaseMock.jobsIn.mockResolvedValueOnce({ data: [buildClientWorkspaceRequestMetadata()], error: null });
    supabaseMock.partsOrder.mockResolvedValueOnce({ data: [], error: null });
    supabaseMock.jobFilesOrder.mockResolvedValueOnce({ data: [], error: null });
    supabaseMock.projectJobsIn.mockResolvedValueOnce({ data: [], error: null });

    const fullQuery = vi.fn().mockResolvedValue({
      data: null,
      error: { code, message: "Unable to read step_structure" },
    });
    const namesQuery = vi.fn().mockResolvedValue({
      data: [{ job_id: "job-1", original_name: "assembly.step" }],
      error: null,
    });
    supabaseMock.jobFilesSelect.mockImplementation((columns) => {
      if (columns === "job_id, original_name, step_structure") return { ...supabaseMock.jobFilesQuery, in: fullQuery };
      if (columns === "job_id, original_name") return { ...supabaseMock.jobFilesQuery, in: namesQuery };
      return supabaseMock.jobFilesQuery;
    });

    await expect(fetchArchivedJobs()).resolves.toEqual([
      expect.objectContaining({
        job: expect.objectContaining({ id: "job-1" }),
        fileNames: fallback ? ["assembly.step"] : [],
        stepStructures: fallback ? [null] : [],
      }),
    ]);
    expect(fullQuery).toHaveBeenCalledOnce();
    expect(fullQuery).toHaveBeenCalledWith("job_id", ["job-1"]);
    expect(namesQuery).toHaveBeenCalledTimes(fallback ? 1 : 0);
    if (fallback) expect(namesQuery).toHaveBeenCalledWith("job_id", ["job-1"]);
  });

  it("uploads job files through prepare/finalize RPCs and returns a summary", async () => {
    supabaseMock.rpc.mockResolvedValueOnce(cleanUploadDeclarationResponse);
    supabaseMock.storageUpload.mockResolvedValue({ error: null });
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: {
          status: "upload_required",
          storageBucket: "job-files",
          storagePath: "org-sha256/org-1/hash-a/bracket.step",
        },
        error: null,
      })
      .mockResolvedValueOnce({ data: "file-1", error: null })
      .mockResolvedValueOnce({
        data: {
          status: "upload_required",
          storageBucket: "job-files",
          storagePath: "org-sha256/org-1/hash-b/bracket.pdf",
        },
        error: null,
      })
      .mockResolvedValueOnce({ data: "file-2", error: null });

    const files = [
      createMockFile("step", "bracket.step", { type: "model/step" }),
      createMockFile("drawing", "bracket.pdf", { type: "application/pdf" }),
    ];

    await expect(uploadFilesToJob("job-123", files, cleanUploadOptions)).resolves.toEqual({
      uploadedCount: 2,
      reusedCount: 0,
      duplicateNames: [],
    });

    expect(supabaseMock.storageFrom).toHaveBeenNthCalledWith(1, "job-files");
    expect(supabaseMock.storageFrom).toHaveBeenNthCalledWith(2, "job-files");
    expect(supabaseMock.storageUpload).toHaveBeenNthCalledWith(
      1,
      "org-sha256/org-1/hash-a/bracket.step",
      files[0],
      { upsert: false },
    );
    expect(supabaseMock.storageUpload).toHaveBeenNthCalledWith(
      2,
      "org-sha256/org-1/hash-b/bracket.pdf",
      files[1],
      { upsert: false },
    );
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(2, "api_prepare_job_file_upload", {
      p_job_id: "job-123",
      p_original_name: "bracket.step",
      p_file_kind: "cad",
      p_mime_type: "model/step",
      p_size_bytes: files[0].size,
      p_content_sha256: expect.any(String),
      p_export_declaration_id: "declaration-1",
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(3, "api_finalize_job_file_upload", {
      p_job_id: "job-123",
      p_storage_bucket: "job-files",
      p_storage_path: "org-sha256/org-1/hash-a/bracket.step",
      p_original_name: "bracket.step",
      p_file_kind: "cad",
      p_mime_type: "model/step",
      p_size_bytes: files[0].size,
      p_content_sha256: expect.any(String),
      p_export_declaration_id: "declaration-1",
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(4, "api_prepare_job_file_upload", {
      p_job_id: "job-123",
      p_original_name: "bracket.pdf",
      p_file_kind: "drawing",
      p_mime_type: "application/pdf",
      p_size_bytes: files[1].size,
      p_content_sha256: expect.any(String),
      p_export_declaration_id: "declaration-1",
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(5, "api_finalize_job_file_upload", {
      p_job_id: "job-123",
      p_storage_bucket: "job-files",
      p_storage_path: "org-sha256/org-1/hash-b/bracket.pdf",
      p_original_name: "bracket.pdf",
      p_file_kind: "drawing",
      p_mime_type: "application/pdf",
      p_size_bytes: files[1].size,
      p_content_sha256: expect.any(String),
      p_export_declaration_id: "declaration-1",
    });
  });

  it("stops when file storage upload fails", async () => {
    supabaseMock.rpc.mockResolvedValueOnce(cleanUploadDeclarationResponse);
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        status: "upload_required",
        storageBucket: "job-files",
        storagePath: "org-sha256/org-1/hash-a/bad.step",
      },
      error: null,
    });
    supabaseMock.storageUpload.mockResolvedValueOnce({
      error: new Error("Storage down"),
    });

    await expect(
      uploadFilesToJob("job-123", [createMockFile("x", "bad.step", { type: "model/step" })], cleanUploadOptions),
    ).rejects.toThrow("Storage down");

    expect(supabaseMock.rpc).toHaveBeenCalledTimes(2);
  });

  it("skips same-job duplicates reported by the prepare RPC", async () => {
    supabaseMock.rpc.mockResolvedValueOnce(cleanUploadDeclarationResponse);
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        status: "duplicate_in_job",
      },
      error: null,
    });

    await expect(
      uploadFilesToJob("job-123", [createMockFile("x", "duplicate.step", { type: "model/step" })], cleanUploadOptions),
    ).resolves.toEqual({
      uploadedCount: 0,
      reusedCount: 0,
      duplicateNames: ["duplicate.step"],
    });

    expect(supabaseMock.storageUpload).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledWith("duplicate.step is already attached to this part.");
  });

  it("reuses org-scoped duplicates without uploading the blob again", async () => {
    supabaseMock.rpc.mockResolvedValueOnce(cleanUploadDeclarationResponse);
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        status: "reused",
        fileId: "file-reused-1",
      },
      error: null,
    });

    await expect(
      uploadFilesToJob("job-123", [createMockFile("x", "reused.step", { type: "model/step" })], cleanUploadOptions),
    ).resolves.toEqual({
      uploadedCount: 0,
      reusedCount: 1,
      duplicateNames: [],
    });

    expect(supabaseMock.storageUpload).not.toHaveBeenCalled();
    expect(toastMock.success).toHaveBeenCalledWith("Reused 1 existing file from your workspace.");
  });

  it("skips duplicate content within a selected batch before hitting the network twice", async () => {
    supabaseMock.rpc.mockResolvedValueOnce(cleanUploadDeclarationResponse);
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: {
          status: "upload_required",
          storageBucket: "job-files",
          storagePath: "org-sha256/org-1/hash-a/first.step",
        },
        error: null,
      })
      .mockResolvedValueOnce({ data: "file-1", error: null });
    supabaseMock.storageUpload.mockResolvedValue({ error: null });

    const duplicateContent = "same-content";
    await expect(
      uploadFilesToJob("job-123", [
        createMockFile(duplicateContent, "first.step", { type: "model/step" }),
        createMockFile(duplicateContent, "second.step", { type: "model/step" }),
      ], cleanUploadOptions),
    ).resolves.toEqual({
      uploadedCount: 1,
      reusedCount: 0,
      duplicateNames: ["second.step"],
    });

    expect(supabaseMock.rpc).toHaveBeenCalledTimes(3);
    expect(toastMock.error).toHaveBeenCalledWith("second.step is duplicated in this upload batch and was skipped.");
  });

  it("finds duplicate file selections by content hash", async () => {
    await expect(
      findDuplicateUploadSelections([
        createMockFile("a", "first.step", { type: "model/step" }),
        createMockFile("b", "second.step", { type: "model/step" }),
        createMockFile("a", "third.step", { type: "model/step" }),
      ]),
    ).resolves.toEqual(["third.step"]);
  });

  it("uploads manual quote evidence with sanitized artifact paths and metadata", async () => {
    supabaseMock.storageUpload.mockResolvedValue({ error: null });
    vi.stubGlobal("crypto", {
      randomUUID: vi.fn(() => "uuid-123"),
    });

    const file = createMockFile("quote", "RFQ #12.PDF", { type: "application/pdf" });
    const now = Date.now();
    const uploadedAt = new Date(now).toISOString();

    await expect(uploadManualQuoteEvidence("job-321", [file])).resolves.toEqual([
      {
        artifactType: "uploaded_evidence",
        storageBucket: "quote-artifacts",
        storagePath: `manual-quotes/job-321/${now}-uuid-123-rfq-12.pdf`,
        metadata: {
          originalName: "RFQ #12.PDF",
          mimeType: "application/pdf",
          sizeBytes: file.size,
          uploadedAt,
        },
      },
    ]);

    expect(supabaseMock.storageFrom).toHaveBeenCalledWith("quote-artifacts");
    expect(supabaseMock.storageUpload).toHaveBeenCalledWith(
      `manual-quotes/job-321/${now}-uuid-123-rfq-12.pdf`,
      file,
      {
        upsert: false,
        contentType: "application/pdf",
      },
    );
  });

  it("enqueues a single debug vendor quote task via the server-side RPC", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: { taskId: "task-1", created: true, reason: null },
      error: null,
    });

    await expect(
      enqueueDebugVendorQuote({
        jobId: "job-1",
        quoteRunId: "run-1",
        partId: "part-1",
        vendor: "xometry",
        requestedQuantity: 25,
      }),
    ).resolves.toBe("task-1");

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_enqueue_debug_vendor_quote", {
      p_quote_run_id: "run-1",
      p_part_id: "part-1",
      p_vendor: "xometry",
      p_requested_quantity: 25,
    });
  });

  it("throws when the RPC reports a duplicate queued or running debug task", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        taskId: "task-queued",
        created: false,
        reason: "A debug quote task is already queued or running for this lane.",
      },
      error: null,
    });

    await expect(
      enqueueDebugVendorQuote({
        jobId: "job-1",
        quoteRunId: "run-1",
        partId: "part-1",
        vendor: "xometry",
        requestedQuantity: 10,
      }),
    ).rejects.toThrow("A debug quote task is already queued or running for this lane.");
  });

  it("returns worker readiness data when the probe is configured", async () => {
    vi.stubEnv("VITE_WORKER_BASE_URL", "https://worker.example.com");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          ready: true,
          workerName: "worker-1",
          workerBuildVersion: "build-123",
          workerMode: "live",
          drawingExtractionModel: "gpt-5.4",
          drawingExtractionDebugAllowedModels: ["gpt-5.4", "gpt-5.4-mini"],
          drawingExtractionModelFallbackEnabled: true,
          status: "running",
          readinessIssues: [],
        }),
      }),
    );

    await expect(fetchWorkerReadiness()).resolves.toEqual({
      reachable: true,
      ready: true,
      workerName: "worker-1",
      workerBuildVersion: "build-123",
      workerMode: "live",
      drawingExtractionModel: "gpt-5.4",
      drawingExtractionDebugAllowedModels: ["gpt-5.4", "gpt-5.4-mini"],
      drawingExtractionModelFallbackEnabled: true,
      status: "running",
      readinessIssues: [],
      message: null,
      url: "https://worker.example.com/readyz",
    });
  });

  it("returns a disabled worker readiness snapshot when the probe base url is unset", async () => {
    await expect(fetchWorkerReadiness()).resolves.toEqual({
      reachable: false,
      ready: null,
      workerName: null,
      workerBuildVersion: null,
      workerMode: null,
      drawingExtractionModel: null,
      drawingExtractionDebugAllowedModels: [],
      drawingExtractionModelFallbackEnabled: false,
      status: null,
      readinessIssues: [],
      message: "Set VITE_WORKER_BASE_URL to enable the worker readiness probe.",
      url: null,
    });
  });

  it("keeps payload-derived worker readiness fields when the probe returns a non-OK response", async () => {
    vi.stubEnv("VITE_WORKER_BASE_URL", "https://worker.example.com/root/");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        json: async () => ({
          ready: false,
          workerName: "worker-1",
          workerBuildVersion: "build-456",
          workerMode: "live",
          drawingExtractionModel: "gpt-5.4-mini",
          drawingExtractionDebugAllowedModels: ["gpt-5.4-mini"],
          drawingExtractionModelFallbackEnabled: false,
          status: "degraded",
          readinessIssues: ["vendor adapter unavailable"],
        }),
      }),
    );

    await expect(fetchWorkerReadiness()).resolves.toEqual({
      reachable: true,
      ready: false,
      workerName: "worker-1",
      workerBuildVersion: "build-456",
      workerMode: "live",
      drawingExtractionModel: "gpt-5.4-mini",
      drawingExtractionDebugAllowedModels: ["gpt-5.4-mini"],
      drawingExtractionModelFallbackEnabled: false,
      status: "degraded",
      readinessIssues: ["vendor adapter unavailable"],
      message: "Worker readiness probe returned HTTP 503.",
      url: "https://worker.example.com/readyz",
    });
  });

  it("returns an unreachable worker readiness snapshot when the probe request fails", async () => {
    vi.stubEnv("VITE_WORKER_BASE_URL", "https://worker.example.com");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Failed to fetch")));

    await expect(fetchWorkerReadiness()).resolves.toEqual({
      reachable: false,
      ready: null,
      workerName: null,
      workerBuildVersion: null,
      workerMode: null,
      drawingExtractionModel: null,
      drawingExtractionDebugAllowedModels: [],
      drawingExtractionModelFallbackEnabled: false,
      status: null,
      readinessIssues: [],
      message: "Failed to fetch",
      url: "https://worker.example.com/readyz",
    });
  });

  it("requests a preview-only debug extraction run for a part", async () => {
    supabaseMock.rpc.mockResolvedValue({
      data: "debug-run-1",
      error: null,
    });

    await expect(requestDebugExtraction("part-1", "gpt-5.4-mini")).resolves.toBe("debug-run-1");

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_request_debug_extraction", {
      p_part_id: "part-1",
      p_model: "gpt-5.4-mini",
    });
  });

  it("treats extraction lab tables as optional when fetching a job aggregate", async () => {
    const jobRecord = {
      id: "job-1",
      organization_id: "org-1",
      title: "Example Job",
      active_pricing_policy_id: "policy-1",
      requested_service_kinds: ["manufacturing_quote"],
      primary_service_kind: "manufacturing_quote",
      service_notes: null,
      requested_quote_quantities: [3],
      requested_by_date: null,
    };
    const partRecord = {
      id: "part-1",
      job_id: "job-1",
      organization_id: "org-1",
      name: "Bracket",
      normalized_key: "bracket",
      cad_file_id: null,
      drawing_file_id: null,
      quantity: 3,
      created_at: "2026-03-03T00:00:00Z",
      updated_at: "2026-03-03T00:00:00Z",
    };
    const pricingPolicy = {
      id: "policy-1",
      organization_id: "org-1",
      name: "Default policy",
      is_active: true,
      created_at: "2026-03-03T00:00:00Z",
      updated_at: "2026-03-03T00:00:00Z",
      rules: {},
    };
    const missingPreviewTableError = {
      code: "42P01",
      message: 'relation "public.drawing_preview_assets" does not exist',
      details: null,
      hint: null,
    };
    const missingDebugRunTableError = {
      code: "42P01",
      message: 'relation "public.debug_extraction_runs" does not exist',
      details: null,
      hint: null,
    };

    supabaseMock.from.mockImplementation(((table: string) => {
      switch (table) {
        case "jobs":
          return {
            select: () => ({
              eq: () => ({
                single: () => Promise.resolve({ data: jobRecord, error: null }),
              }),
            }),
          };
        case "job_files":
          return {
            select: () => ({
              eq: () => ({
                order: () => Promise.resolve({ data: [], error: null }),
              }),
            }),
          };
        case "parts":
          return {
            select: () => ({
              eq: () => ({
                order: () => Promise.resolve({ data: [partRecord], error: null }),
              }),
            }),
          };
        case "quote_requests":
          return {
            select: () => ({
              eq: () => ({
                order: () =>
                  Promise.resolve({
                    data: [
                      {
                        id: "request-1",
                        organization_id: "org-1",
                        job_id: "job-1",
                        requested_by: "user-1",
                        requested_vendors: ["xometry"],
                        service_request_line_item_id: "line-item-1",
                        status: "queued",
                        failure_reason: null,
                        received_at: null,
                        failed_at: null,
                        canceled_at: null,
                        created_at: "2026-03-03T00:00:00Z",
                        updated_at: "2026-03-03T00:00:00Z",
                      },
                    ],
                    error: null,
                  }),
              }),
            }),
          };
        case "quote_runs":
          return {
            select: () => ({
              eq: () => ({
                order: () =>
                  Promise.resolve({
                    data: [
                      {
                        id: "quote-run-1",
                        quote_request_id: "request-1",
                        job_id: "job-1",
                        organization_id: "org-1",
                        initiated_by: "user-1",
                        status: "queued",
                        requested_auto_publish: false,
                        created_at: "2026-03-03T00:00:00Z",
                        updated_at: "2026-03-03T00:00:00Z",
                      },
                    ],
                    error: null,
                  }),
              }),
            }),
          };
        case "service_request_line_items":
          return {
            select: () => ({
              eq: () => ({
                order: () =>
                  Promise.resolve({
                    data: [
                      {
                        id: "line-item-1",
                        organization_id: "org-1",
                        project_id: null,
                        job_id: "job-1",
                        service_type: "manufacturing_quote",
                        scope: "part",
                        status: "queued",
                        service_detail: {},
                        created_at: "2026-03-03T00:00:00Z",
                        updated_at: "2026-03-03T00:00:00Z",
                      },
                    ],
                    error: null,
                  }),
              }),
            }),
          };
        case "vendor_quote_results":
        case "vendor_quote_artifacts":
        case "vendor_quote_offers":
          return {
            select: () => ({
              in: () => Promise.resolve({ data: [], error: null }),
            }),
          };
        case "published_quote_packages":
        case "work_queue":
          return {
            select: () => ({
              eq: () => ({
                order: () => Promise.resolve({ data: [], error: null }),
              }),
            }),
          };
        case "drawing_extractions":
        case "approved_part_requirements":
          return {
            select: () => ({
              in: () => Promise.resolve({ data: [], error: null }),
            }),
          };
        case "drawing_preview_assets":
          return {
            select: () => ({
              in: () => Promise.resolve({ data: null, error: missingPreviewTableError }),
            }),
          };
        case "debug_extraction_runs":
          return {
            select: () => ({
              in: () => ({
                order: () => Promise.resolve({ data: null, error: missingDebugRunTableError }),
              }),
            }),
          };
        case "pricing_policies":
          return {
            select: () => ({
              eq: () => ({
                single: () => Promise.resolve({ data: pricingPolicy, error: null }),
              }),
            }),
          };
        default:
          throw new Error(`Unexpected table: ${table}`);
      }
    }) as typeof supabaseMock.from.getMockImplementation extends () => infer T ? T : never);

    await expect(fetchJobAggregate("job-1")).resolves.toMatchObject({
      job: {
        id: "job-1",
      },
      parts: [
        expect.objectContaining({
          id: "part-1",
        }),
      ],
      quoteRequests: [
        expect.objectContaining({
          id: "request-1",
          service_request_line_item_id: "line-item-1",
        }),
      ],
      serviceRequestLineItems: [
        expect.objectContaining({
          id: "line-item-1",
          service_type: "manufacturing_quote",
        }),
      ],
      quoteRuns: [
        expect.objectContaining({
          id: "quote-run-1",
          quoteRequest: expect.objectContaining({
            id: "request-1",
          }),
          serviceRequestLineItem: expect.objectContaining({
            id: "line-item-1",
          }),
        }),
      ],
      drawingPreviewAssets: [],
      debugExtractionRuns: [],
    });
  });

  it("falls back to api_create_job when api_create_client_draft is unavailable", async () => {
    supabaseMock.rpc.mockImplementation((fn: string) => {
      if (fn === "api_create_client_draft") {
        const attempt = supabaseMock.rpc.mock.calls.filter(([name]) => name === "api_create_client_draft").length;

        if (attempt === 1) {
          return Promise.resolve({
            data: null,
            error: {
              code: "42883",
              message: "function public.api_create_client_draft does not exist",
              details: null,
              hint: null,
            },
          });
        }

        return Promise.resolve({
          data: null,
          error: {
            code: "42883",
            message: "function public.api_create_client_draft does not exist",
            details: null,
            hint: null,
          },
        });
      }

      if (fn === "api_prepare_part_intake") {
        return Promise.resolve({
          data: { result: "new_identity", partVersionId: null },
          error: null,
        });
      }

      if (fn === "api_create_job") {
        return Promise.resolve({
          data: "job-fallback-1",
          error: null,
        });
      }

      return Promise.resolve({ data: null, error: null });
    });

    supabaseMock.membershipsOrder.mockResolvedValue({
      data: [
        {
          id: "membership-1",
          organization_id: "org-123",
          role: "client",
          organizations: {
            id: "org-123",
            name: "Acme",
            slug: "acme",
          },
        },
      ],
      error: null,
    });

    await expect(
      createClientDraft({
        title: "Bracket",
        description: "Upload test",
        tags: [],
      }),
    ).resolves.toBe("job-fallback-1");

    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(1, "api_create_client_draft", {
      p_title: "Bracket",
      p_description: "Upload test",
      p_project_id: null,
      p_tags: [],
      p_requested_service_kinds: [],
      p_primary_service_kind: null,
      p_service_notes: null,
      p_requested_quote_quantities: [],
      p_requested_by_date: null,
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(2, "api_create_client_draft", {
      p_title: "Bracket",
      p_description: "Upload test",
      p_project_id: null,
      p_tags: [],
      p_requested_quote_quantities: [],
      p_requested_by_date: null,
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(3, "api_create_client_draft", {
      p_title: "Bracket",
      p_description: "Upload test",
      p_project_id: null,
      p_tags: [],
    });
    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_create_job", {
      p_organization_id: "org-123",
      p_title: "Bracket",
      p_description: "Upload test",
      p_source: "client_home",
      p_tags: [],
      p_requested_service_kinds: [],
      p_primary_service_kind: null,
      p_service_notes: null,
      p_requested_quote_quantities: [],
      p_requested_by_date: null,
    });
  });

  it("does not fall back to api_create_job for project-scoped client drafts", async () => {
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "42883",
          message: "function public.api_create_client_draft does not exist",
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "42883",
          message: "function public.api_create_client_draft does not exist",
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "42883",
          message: "function public.api_create_client_draft does not exist",
          details: null,
          hint: null,
        },
      });

    await expect(
      createClientDraft({
        projectId: "project-1",
        title: "Bracket",
        description: "Upload test",
        tags: [],
      }),
    ).rejects.toBeInstanceOf(ClientIntakeCompatibilityError);

    expect(supabaseMock.rpc).not.toHaveBeenCalledWith("api_create_job", expect.anything());
    expect(supabaseMock.membershipsSelect).not.toHaveBeenCalled();
  });

  it("reports legacy intake compatibility when the probe RPC is missing", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "42883",
        message: "function public.api_get_client_intake_compatibility does not exist",
        details: null,
        hint: null,
      },
    });

    await expect(checkClientIntakeCompatibility()).resolves.toBe("legacy");
    expect(getClientIntakeCompatibilityMessage()).toContain("20260313143000_add_request_service_intent.sql");
  });

  it("reports legacy intake compatibility when only legacy create paths are available", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        supportsCurrentCreateJob: false,
        supportsLegacyCreateJobV2: true,
        supportsLegacyCreateJobV1: false,
        supportsLegacyCreateJobV0: false,
        supportsCurrentCreateClientDraft: false,
        supportsLegacyCreateClientDraftV1: true,
        supportsLegacyCreateClientDraftV0: false,
        hasRequestedServiceKindsColumn: false,
        hasPrimaryServiceKindColumn: false,
        hasServiceNotesColumn: false,
        missing: ["requested_service_kinds", "primary_service_kind", "service_notes"],
      },
      error: null,
    });

    await expect(checkClientIntakeCompatibility()).resolves.toBe("legacy");
    expect(getClientIntakeCompatibilityMessage()).toContain(
      "Missing: requested_service_kinds, primary_service_kind, service_notes.",
    );
  });

  it("reports available intake compatibility when the probe RPC confirms the current schema", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        supportsCurrentCreateJob: true,
        supportsLegacyCreateJobV2: true,
        supportsLegacyCreateJobV1: true,
        supportsLegacyCreateJobV0: true,
        supportsCurrentCreateClientDraft: true,
        supportsLegacyCreateClientDraftV1: true,
        supportsLegacyCreateClientDraftV0: true,
        hasRequestedServiceKindsColumn: true,
        hasPrimaryServiceKindColumn: true,
        hasServiceNotesColumn: true,
        missing: [],
      },
      error: null,
    });

    await expect(checkClientIntakeCompatibility()).resolves.toBe("available");
    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_get_client_intake_compatibility", undefined);
  });

  it("throws a compatibility error when the probe confirms neither current nor legacy intake support", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        supportsCurrentCreateJob: false,
        supportsLegacyCreateJobV2: false,
        supportsLegacyCreateJobV1: false,
        supportsLegacyCreateJobV0: false,
        supportsCurrentCreateClientDraft: false,
        supportsLegacyCreateClientDraftV1: false,
        supportsLegacyCreateClientDraftV0: false,
        hasRequestedServiceKindsColumn: false,
        hasPrimaryServiceKindColumn: false,
        hasServiceNotesColumn: false,
        missing: ["api_create_job", "api_create_client_draft"],
      },
      error: null,
    });

    await expect(checkClientIntakeCompatibility()).rejects.toBeInstanceOf(ClientIntakeCompatibilityError);
    expect(getClientIntakeCompatibilityMessage()).toContain(
      "Missing: api_create_job, api_create_client_draft.",
    );
  });

  it("throws a compatibility error when job creation is blocked by client intake schema drift", async () => {
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message:
            "Could not find the function public.api_create_job(p_description, p_organization_id, p_primary_service_kind, p_requested_by_date, p_requested_quote_quantities, p_requested_service_kinds, p_service_notes, p_source, p_tags, p_title) in the schema cache",
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "42703",
          message: 'column "primary_service_kind" of relation "jobs" does not exist',
          details: null,
          hint: null,
        },
      });

    const promise = createJob({
      organizationId: "org-123",
      title: "Bracket",
      description: "Upload test",
      source: "client_home",
      tags: [],
      requestedServiceKinds: ["manufacturing_quote"],
      primaryServiceKind: "manufacturing_quote",
      serviceNotes: "Need options",
      requestedQuoteQuantities: [1, 10],
      requestedByDate: "2026-04-15",
    });

    await expect(promise).rejects.toBeInstanceOf(ClientIntakeCompatibilityError);
    await expect(promise).rejects.toMatchObject({
      message: expect.stringContaining("20260313143000_add_request_service_intent.sql"),
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(1, "api_create_job", {
      p_organization_id: "org-123",
      p_title: "Bracket",
      p_description: "Upload test",
      p_source: "client_home",
      p_tags: [],
      p_requested_service_kinds: ["manufacturing_quote"],
      p_primary_service_kind: "manufacturing_quote",
      p_service_notes: "Need options",
      p_requested_quote_quantities: [1, 10],
      p_requested_by_date: "2026-04-15",
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(2, "api_create_job", {
      p_organization_id: "org-123",
      p_title: "Bracket",
      p_description: "Upload test",
      p_source: "client_home",
      p_tags: [],
      p_requested_quote_quantities: [1, 10],
      p_requested_by_date: "2026-04-15",
    });
  });

  it("passes structured request fields to api_create_client_draft", async () => {
    supabaseMock.rpc.mockResolvedValue({
      data: "job-structured-1",
      error: null,
    });

    await expect(
      createClientDraft({
        title: "Bracket",
        description: "I need 10 of these by April 15",
        tags: [],
        requestedQuoteQuantities: [10],
        requestedByDate: "2026-04-15",
      }),
    ).resolves.toBe("job-structured-1");

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_create_client_draft", {
      p_title: "Bracket",
      p_description: "I need 10 of these by April 15",
      p_project_id: null,
      p_tags: [],
      p_requested_service_kinds: [],
      p_primary_service_kind: null,
      p_service_notes: null,
      p_requested_quote_quantities: [10],
      p_requested_by_date: "2026-04-15",
    });
  });

  it("retries client part request updates without p_threads when the schema cache still exposes the legacy RPC signature", async () => {
    const requestUpdate = makeClientPartRequestUpdateInput();
    const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      supabaseMock.rpc
        .mockResolvedValueOnce({
          data: null,
          error: {
            code: "PGRST202",
            message:
              "Could not find the function public.api_update_client_part_request(p_certifications, p_description, p_finish, p_job_id, p_material, p_notes, p_part_number, p_primary_service_kind, p_process, p_quantity, p_release, p_requested_by_date, p_requested_quote_quantities, p_requested_service_kinds, p_revision, p_service_notes, p_shipping, p_sourcing, p_threads, p_tightest_tolerance_inch) in the schema cache",
            details: null,
            hint: null,
          },
        })
        .mockResolvedValueOnce({
          data: "job-1",
          error: null,
        });

      await expect(updateClientPartRequest(requestUpdate)).resolves.toBe("job-1");

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        "updateClientPartRequest: falling back to legacy RPC signature",
        expect.objectContaining({
          jobId: "job-1",
          partNumber: "1093-05589",
          requestedServiceKinds: ["manufacturing_quote"],
          functionName: "api_update_client_part_request",
        }),
      );
      expect(supabaseMock.rpc).toHaveBeenNthCalledWith(
        1,
        "api_update_client_part_request",
        buildExpectedClientPartRequestRpcArgs(requestUpdate, true),
      );
      expect(supabaseMock.rpc).toHaveBeenNthCalledWith(
        2,
        "api_update_client_part_request",
        buildExpectedClientPartRequestRpcArgs(requestUpdate, false),
      );
    } finally {
      consoleWarnSpy.mockRestore();
    }
  });

  it("creates upload drafts from file stems and reuses parsed request metadata for each upload group", async () => {
    supabaseMock.storageUpload.mockResolvedValue({ error: null });
    supabaseMock.rpc.mockImplementation((fn: string) => {
      if (fn === "api_create_project") {
        return Promise.resolve({ data: "project-1", error: null });
      }

      if (fn === "api_create_client_draft") {
        const jobId = supabaseMock.rpc.mock.calls.filter(([name]) => name === "api_create_client_draft").length;
        return Promise.resolve({ data: `job-${jobId}`, error: null });
      }

      if (fn === "api_prepare_job_file_upload") {
        const originalName = supabaseMock.rpc.mock.calls.at(-1)?.[1]?.p_original_name;
        return Promise.resolve({
          data: {
            status: "upload_required",
            storageBucket: "job-files",
            storagePath: `org-sha256/project-1/${originalName}`,
          },
          error: null,
        });
      }

      if (fn === "api_declare_job_export_status") {
        return Promise.resolve(cleanUploadDeclarationResponse);
      }

      if (fn === "api_finalize_job_file_upload") {
        return Promise.resolve({ data: "file-1", error: null });
      }

      if (fn === "api_reconcile_job_parts") {
        return Promise.resolve({ data: {}, error: null });
      }

      if (fn === "api_request_extraction") {
        return Promise.resolve({ data: 1, error: null });
      }

      return Promise.resolve({ data: null, error: null });
    });

    const files = [
      createMockFile("a", "alpha.step", { type: "model/step" }),
      createMockFile("b", "beta.step", { type: "model/step" }),
    ];

    await expect(
      createJobsFromUploadFiles({
        files,
        prompt: "I need 10 of these by April 15",
        exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
      }),
    ).resolves.toEqual({
      jobIds: ["job-1", "job-2"],
      projectId: "project-1",
      failed: [],
      warnings: [],
    });

    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(1, "api_create_project", {
      p_name: "alpha + 1 parts",
      p_description: null,
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(2, "api_prepare_part_intake", {
      p_cad_content_sha256: createHash("sha256").update("a").digest("hex"),
      p_drawing_content_sha256: null,
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(3, "api_create_client_draft", {
      p_title: "alpha",
      p_description: "I need 10 of these by April 15",
      p_project_id: "project-1",
      p_tags: [],
      p_requested_service_kinds: ["manufacturing_quote"],
      p_primary_service_kind: "manufacturing_quote",
      p_service_notes: null,
      p_requested_quote_quantities: [10],
      // OVD-992: the "by April 15" in the prompt is a display filter, not a saved request date.
      p_requested_by_date: null,
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(9, "api_prepare_part_intake", {
      p_cad_content_sha256: createHash("sha256").update("b").digest("hex"),
      p_drawing_content_sha256: null,
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(10, "api_create_client_draft", {
      p_title: "beta",
      p_description: "I need 10 of these by April 15",
      p_project_id: "project-1",
      p_tags: [],
      p_requested_service_kinds: ["manufacturing_quote"],
      p_primary_service_kind: "manufacturing_quote",
      p_service_notes: null,
      p_requested_quote_quantities: [10],
      p_requested_by_date: null,
    });
  });

  it("retries project creation against the legacy one-argument RPC signature", async () => {
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_create_project(p_description, p_name) in the schema cache",
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: "project-fallback-1",
        error: null,
      });

    await expect(createProject({ name: "Fixture project" })).resolves.toBe("project-fallback-1");

    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(1, "api_create_project", {
      p_name: "Fixture project",
      p_description: null,
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(2, "api_create_project", {
      p_name: "Fixture project",
    });
  });

  it("falls back to the edge function when project creation RPCs are unavailable", async () => {
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_create_project(p_description, p_name) in the schema cache",
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_create_project(p_name) in the schema cache",
          details: null,
          hint: null,
        },
      });
    supabaseMock.functionsInvoke.mockResolvedValue({
      data: {
        projectId: "project-edge-1",
      },
      error: null,
    });

    await expect(createProject({ name: "Fixture project" })).resolves.toBe("project-edge-1");

    expect(supabaseMock.functionsInvoke).toHaveBeenCalledWith("create-project-fallback", {
      body: {
        name: "Fixture project",
        description: null,
      },
    });
  });

  it("surfaces a compatibility message when the project schema is unavailable", async () => {
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_create_project(p_description, p_name) in the schema cache",
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_create_project(p_name) in the schema cache",
          details: null,
          hint: null,
        },
      });
    supabaseMock.functionsInvoke.mockResolvedValue({
      data: null,
      error: new Error('relation "public.projects" does not exist'),
    });

    await expect(createProject({ name: "Fixture project" })).rejects.toThrow(
      "Projects are unavailable in this environment until the shared workspace schema is applied.",
    );
  });

  it("returns an empty assignee list when project collaboration schema is unavailable", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "PGRST202",
        message:
          "Could not find the function public.api_list_project_assignee_profiles(p_project_id) in the schema cache",
        details: null,
        hint: null,
      },
    });

    await expect(fetchProjectAssigneeProfiles("project-123")).resolves.toEqual([]);
    expect(isProjectCollaborationSchemaUnavailable()).toBe(true);
  });

  it("surfaces edge function error bodies during project creation fallback", async () => {
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_create_project(p_description, p_name) in the schema cache",
          details: null,
          hint: null,
        },
      })
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.api_create_project(p_name) in the schema cache",
          details: null,
          hint: null,
        },
      });
    supabaseMock.functionsInvoke.mockResolvedValue({
      data: null,
      error: new FunctionsHttpError(
        new Response(JSON.stringify({ error: "A home workspace is still being prepared for this account." }), {
          status: 400,
          headers: {
            "Content-Type": "application/json",
          },
        }),
      ),
    });

    await expect(createProject({ name: "Fixture project" })).rejects.toThrow(
      "A home workspace is still being prepared for this account.",
    );
  });

  it("fetches pinned project and job ids for the current user", async () => {
    supabaseMock.pinnedProjectsOrder.mockResolvedValue({
      data: [
        {
          id: "pin-project-1",
          user_id: "user-1",
          project_id: "project-1",
          created_at: "2026-03-03T00:00:00.000Z",
        },
      ],
      error: null,
    });
    supabaseMock.pinnedJobsOrder.mockResolvedValue({
      data: [
        {
          id: "pin-job-1",
          user_id: "user-1",
          job_id: "job-1",
          created_at: "2026-03-03T00:00:00.000Z",
        },
        {
          id: "pin-job-2",
          user_id: "user-1",
          job_id: "job-2",
          created_at: "2026-03-03T00:00:01.000Z",
        },
      ],
      error: null,
    });

    await expect(fetchSidebarPins()).resolves.toEqual({
      projectIds: ["project-1"],
      jobIds: ["job-1", "job-2"],
    });

    expect(supabaseMock.from).toHaveBeenCalledWith("user_pinned_projects");
    expect(supabaseMock.from).toHaveBeenCalledWith("user_pinned_jobs");
    expect(supabaseMock.pinnedProjectsEq).toHaveBeenCalledWith("user_id", "user-1");
    expect(supabaseMock.pinnedJobsEq).toHaveBeenCalledWith("user_id", "user-1");
  });

  it("returns an empty project list when the project schema has not been applied", async () => {
    supabaseMock.projectsOrder.mockResolvedValue({
      data: null,
      error: {
        code: "PGRST205",
        message: "Could not find the table 'public.projects' in the schema cache",
        details: null,
        hint: null,
      },
    });

    await expect(fetchAccessibleProjects()).resolves.toEqual([]);

    expect(supabaseMock.from).toHaveBeenCalledWith("projects");
  });

  it("returns an anonymous app session when the stored JWT references a deleted user", async () => {
    supabaseMock.authGetUser.mockResolvedValue({
      data: { user: null },
      error: {
        code: "user_not_found",
        message: "User from sub claim in JWT does not exist",
        name: "AuthApiError",
      },
    });

    await expect(fetchAppSessionData()).resolves.toEqual({
      user: null,
      memberships: [],
      isVerifiedAuth: false,
      authState: "invalid_session",
    });
  });

  it("returns an anonymous app session without invalid-session state when no auth session exists", async () => {
    supabaseMock.authGetSession.mockResolvedValue({
      data: { session: null },
      error: null,
    });

    await expect(fetchAppSessionData()).resolves.toEqual({
      user: null,
      memberships: [],
      isVerifiedAuth: false,
      authState: "anonymous",
    });
  });

  it.each(["unchanged", "switched", "signed out"])("uses the current account inside the startup reuse window: %s", async (state) => {
    const key = getSupabaseAuthStorageKey();
    storageMock.setItem(key, JSON.stringify({ access_token: "token-1" }));
    await readStartupSupabaseBootstrap();
    const user = state === "signed out" ? null : { id: state === "switched" ? "user-2" : "user-1" };
    if (state === "signed out") {
      storageMock.removeItem(key);
    } else {
      storageMock.setItem(key, JSON.stringify({ access_token: state === "switched" ? "token-2" : "token-1" }));
    }
    supabaseMock.authGetSession.mockResolvedValue({
      data: { session: user ? { access_token: state === "switched" ? "token-2" : "token-1", user } : null }, error: null,
    });
    supabaseMock.authGetUser.mockResolvedValue({ data: { user }, error: null });
    supabaseMock.membershipsOrder.mockResolvedValue({ data: [], error: null });

    await expect(fetchAppSessionData()).resolves.toMatchObject({
      user,
      authState: user ? "authenticated" : "anonymous",
    });
    expect(supabaseMock.authGetSession).toHaveBeenCalledTimes(state === "unchanged" ? 1 : 2);
    if (user) expect(supabaseMock.membershipsEq).toHaveBeenCalledWith("user_id", user.id);
    else expect(supabaseMock.membershipsEq).not.toHaveBeenCalled();
  });

  it("re-checks the user over the network when Retry follows a failed startup read inside the reuse window", async () => {
    storageMock.setItem(getSupabaseAuthStorageKey(), JSON.stringify({ access_token: "token-1" }));
    supabaseMock.authGetUser.mockResolvedValueOnce({
      data: { user: null },
      error: { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 },
    });
    await expect(readStartupSupabaseBootstrap()).resolves.toMatchObject({ authState: "session_error" });
    expect(supabaseMock.authGetUser).toHaveBeenCalledTimes(1);

    // Retry lands well inside the 2 s startup reuse window.
    vi.advanceTimersByTime(500);
    supabaseMock.membershipsOrder.mockResolvedValue({ data: [], error: null });
    await expect(fetchAppSessionData()).resolves.toMatchObject({
      user: { id: "user-1" },
      authState: "authenticated",
    });
    // The failed snapshot does not answer Retry: the user is read again.
    expect(supabaseMock.authGetUser).toHaveBeenCalledTimes(2);
  });

  it("reads live auth state on later app-session fetches instead of reusing the startup snapshot", async () => {
    supabaseMock.authGetSession
      .mockResolvedValueOnce({
        data: { session: null },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          session: {
            access_token: "token-2",
            user: {
              id: "user-2",
              email: "client@example.com",
            },
          },
        },
        error: null,
      });
    supabaseMock.authGetUser
      // First call (parallel with no-session getSession) returns null — no session yet.
      .mockResolvedValueOnce({ data: { user: null }, error: null })
      // Second call returns the authenticated user.
      .mockResolvedValueOnce({
        data: {
          user: {
            id: "user-2",
            email: "client@example.com",
          },
        },
        error: null,
      });
    supabaseMock.membershipsOrder.mockResolvedValueOnce({
      data: [
        {
          id: "membership-1",
          organization_id: "org-1",
          role: "client",
          organizations: {
            id: "org-1",
            name: "Client Org",
            slug: "client-org",
          },
        },
      ],
      error: null,
    });

    await expect(fetchAppSessionData()).resolves.toEqual({
      user: null,
      memberships: [],
      isVerifiedAuth: false,
      authState: "anonymous",
    });

    await expect(fetchAppSessionData()).resolves.toEqual({
      user: {
        id: "user-2",
        email: "client@example.com",
      },
      memberships: [
        {
          id: "membership-1",
          role: "client",
          organizationId: "org-1",
          organizationName: "Client Org",
          organizationSlug: "client-org",
        },
      ],
      isVerifiedAuth: false,
      isPlatformAdmin: false,
      authState: "authenticated",
    });
  });

  it("does not treat a stored-token startup getSession timeout as invalid_session", async () => {
    window.localStorage.setItem(
      getSupabaseAuthStorageKey(),
      JSON.stringify({ access_token: "token-1" }),
    );
    supabaseMock.authGetSession.mockReturnValueOnce(new Promise(() => undefined));

    const sessionPromise = fetchAppSessionData();
    await vi.advanceTimersByTimeAsync(STARTUP_AUTH_TIMEOUT_MS);

    await expect(sessionPromise).resolves.toEqual({
      user: null,
      memberships: [],
      isVerifiedAuth: false,
      authState: "session_error",
    });
  });

  it("returns an anonymous app session when startup getSession times out without a stored access token", async () => {
    supabaseMock.authGetSession.mockReturnValueOnce(new Promise(() => undefined));

    const sessionPromise = fetchAppSessionData();
    await vi.advanceTimersByTimeAsync(STARTUP_AUTH_TIMEOUT_MS);

    await expect(sessionPromise).resolves.toEqual({
      user: null,
      memberships: [],
      isVerifiedAuth: false,
      authState: "anonymous",
    });
  });

  it("preserves authenticated context when getUser fails while a local session is present", async () => {
    supabaseMock.membershipsOrder.mockResolvedValueOnce({
      data: [
        {
          id: "membership-1",
          organization_id: "org-123",
          role: "client",
          organizations: {
            id: "org-123",
            name: "Acme",
            slug: "acme",
          },
        },
      ],
      error: null,
    });
    supabaseMock.authGetUser.mockResolvedValue({
      data: { user: null },
      error: {
        name: "AuthSessionMissingError",
        message: "Auth session missing!",
      },
    });

    await expect(fetchAppSessionData()).resolves.toEqual({
      user: {
        id: "user-1",
      },
      memberships: [
        {
          id: "membership-1",
          role: "client",
          organizationId: "org-123",
          organizationName: "Acme",
          organizationSlug: "acme",
        },
      ],
      isVerifiedAuth: false,
      isPlatformAdmin: false,
      authState: "authenticated",
    });
  });

  it("preserves authenticated context when getUser stalls after getSession succeeds", async () => {
    supabaseMock.membershipsOrder.mockResolvedValueOnce({
      data: [
        {
          id: "membership-1",
          organization_id: "org-123",
          role: "client",
          organizations: {
            id: "org-123",
            name: "Acme",
            slug: "acme",
          },
        },
      ],
      error: null,
    });
    supabaseMock.authGetUser.mockReturnValueOnce(new Promise(() => undefined));

    const sessionPromise = fetchAppSessionData();
    await vi.advanceTimersByTimeAsync(STARTUP_AUTH_TIMEOUT_MS);

    await expect(sessionPromise).resolves.toEqual({
      user: {
        id: "user-1",
      },
      memberships: [
        {
          id: "membership-1",
          role: "client",
          organizationId: "org-123",
          organizationName: "Acme",
          organizationSlug: "acme",
        },
      ],
      isVerifiedAuth: false,
      isPlatformAdmin: false,
      authState: "authenticated",
    });
  });

  it("returns an invalid session when Supabase reports an invalid refresh token", async () => {
    supabaseMock.authGetUser.mockResolvedValue({
      data: { user: null },
      error: {
        name: "AuthApiError",
        message: "Invalid Refresh Token: Refresh Token Not Found",
      },
    });

    await expect(fetchAppSessionData()).resolves.toEqual({
      user: null,
      memberships: [],
      isVerifiedAuth: false,
      authState: "invalid_session",
    });
  });

  it("returns the authenticated user with membershipError when membership lookup fails", async () => {
    supabaseMock.membershipsOrder.mockResolvedValue({
      data: null,
      error: {
        message: "temporary membership lookup failure",
      },
    });

    await expect(fetchAppSessionData()).resolves.toEqual({
      user: {
        id: "user-1",
      },
      memberships: [],
      isVerifiedAuth: false,
      isPlatformAdmin: false,
      authState: "authenticated",
      membershipError: "temporary membership lookup failure",
    });
  });

  it("surfaces platform admin status in the authenticated app session", async () => {
    supabaseMock.membershipsOrder.mockResolvedValueOnce({
      data: [
        {
          id: "membership-1",
          organization_id: "org-123",
          role: "internal_admin",
          organizations: {
            id: "org-123",
            name: "Acme",
            slug: "acme",
          },
        },
      ],
      error: null,
    });
    supabaseMock.rpc.mockResolvedValueOnce({
      data: true,
      error: null,
    });

    await expect(fetchAppSessionData()).resolves.toEqual({
      user: {
        id: "user-1",
      },
      memberships: [
        {
          id: "membership-1",
          role: "internal_admin",
          organizationId: "org-123",
          organizationName: "Acme",
          organizationSlug: "acme",
        },
      ],
      isVerifiedAuth: false,
      isPlatformAdmin: true,
      authState: "authenticated",
    });

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_get_is_platform_admin", undefined);
  });

  it("preserves memberships when platform admin lookup is unavailable", async () => {
    supabaseMock.membershipsOrder.mockResolvedValueOnce({
      data: [
        {
          id: "membership-1",
          organization_id: "org-123",
          role: "internal_admin",
          organizations: {
            id: "org-123",
            name: "Acme",
            slug: "acme",
          },
        },
      ],
      error: null,
    });
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "PGRST202",
        details: null,
        hint: null,
        message: "Could not find the function public.api_get_is_platform_admin() in the schema cache",
      },
    });

    await expect(fetchAppSessionData()).resolves.toEqual({
      user: {
        id: "user-1",
      },
      memberships: [
        {
          id: "membership-1",
          role: "internal_admin",
          organizationId: "org-123",
          organizationName: "Acme",
          organizationSlug: "acme",
        },
      ],
      isVerifiedAuth: false,
      isPlatformAdmin: false,
      authState: "authenticated",
    });
  });

  it("stops retrying platform admin lookup after a missing-rpc failure in the same browser session", async () => {
    supabaseMock.membershipsOrder.mockResolvedValue({
      data: [
        {
          id: "membership-1",
          organization_id: "org-123",
          role: "internal_admin",
          organizations: {
            id: "org-123",
            name: "Acme",
            slug: "acme",
          },
        },
      ],
      error: null,
    });
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST202",
          details: null,
          hint: null,
          message: "Could not find the function public.api_get_is_platform_admin() in the schema cache",
        },
      })
      .mockResolvedValue({
        data: true,
        error: null,
      });

    await expect(fetchAppSessionData()).resolves.toMatchObject({
      memberships: [
        {
          id: "membership-1",
          role: "internal_admin",
          organizationId: "org-123",
          organizationName: "Acme",
          organizationSlug: "acme",
        },
      ],
      isPlatformAdmin: false,
      authState: "authenticated",
    });

    await expect(fetchAppSessionData()).resolves.toMatchObject({
      memberships: [
        {
          id: "membership-1",
          role: "internal_admin",
          organizationId: "org-123",
          organizationName: "Acme",
          organizationSlug: "acme",
        },
      ],
      isPlatformAdmin: false,
      authState: "authenticated",
    });

    expect(supabaseMock.rpc).toHaveBeenCalledTimes(1);
  });

  it("shares one in-flight platform admin lookup across concurrent app-session fetches", async () => {
    supabaseMock.membershipsOrder.mockResolvedValue({
      data: [
        {
          id: "membership-1",
          organization_id: "org-123",
          role: "internal_admin",
          organizations: {
            id: "org-123",
            name: "Acme",
            slug: "acme",
          },
        },
      ],
      error: null,
    });

    let resolveRpc!: (value: {
      data: null;
      error: {
        code: string;
        details: null;
        hint: null;
        message: string;
      };
    }) => void;
    supabaseMock.rpc.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRpc = resolve;
      }),
    );

    const first = fetchAppSessionData();
    const second = fetchAppSessionData();

    resolveRpc({
      data: null,
      error: {
        code: "PGRST202",
        details: null,
        hint: null,
        message: "Could not find the function public.api_get_is_platform_admin() in the schema cache",
      },
    });

    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({
        memberships: [
          {
            id: "membership-1",
            role: "internal_admin",
            organizationId: "org-123",
            organizationName: "Acme",
            organizationSlug: "acme",
          },
        ],
        isPlatformAdmin: false,
        authState: "authenticated",
      }),
      expect.objectContaining({
        memberships: [
          {
            id: "membership-1",
            role: "internal_admin",
            organizationId: "org-123",
            organizationName: "Acme",
            organizationSlug: "acme",
          },
        ],
        isPlatformAdmin: false,
        authState: "authenticated",
      }),
    ]);

    expect(supabaseMock.rpc).toHaveBeenCalledTimes(1);
  });

  it("retries platform admin lookup after a transient failure", async () => {
    supabaseMock.membershipsOrder.mockResolvedValue({
      data: [
        {
          id: "membership-1",
          organization_id: "org-123",
          role: "internal_admin",
          organizations: {
            id: "org-123",
            name: "Acme",
            slug: "acme",
          },
        },
      ],
      error: null,
    });
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "57014",
          details: null,
          hint: null,
          message: "statement timeout",
        },
      })
      .mockResolvedValueOnce({
        data: true,
        error: null,
      });

    await expect(fetchAppSessionData()).resolves.toMatchObject({
      memberships: [
        {
          id: "membership-1",
          role: "internal_admin",
          organizationId: "org-123",
          organizationName: "Acme",
          organizationSlug: "acme",
        },
      ],
      isPlatformAdmin: false,
      authState: "authenticated",
    });

    await expect(fetchAppSessionData()).resolves.toMatchObject({
      memberships: [
        {
          id: "membership-1",
          role: "internal_admin",
          organizationId: "org-123",
          organizationName: "Acme",
          organizationSlug: "acme",
        },
      ],
      isPlatformAdmin: true,
      authState: "authenticated",
    });

    expect(supabaseMock.rpc).toHaveBeenCalledTimes(2);
  });

  it("asks again after a platform admin lookup that ran without a signed in session was denied (OVD-736 R2)", async () => {
    supabaseMock.membershipsOrder.mockResolvedValue({
      data: [
        {
          id: "membership-1",
          organization_id: "org-123",
          role: "internal_admin",
          organizations: {
            id: "org-123",
            name: "Acme",
            slug: "acme",
          },
        },
      ],
      error: null,
    });
    // First lookup reaches PostgREST as anon (stored session whose refresh failed)
    // and gets 42501 once anon EXECUTE is revoked; the next fetch runs signed in.
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "42501",
          details: null,
          hint: null,
          message: "permission denied for function api_get_is_platform_admin",
        },
        status: 401,
      })
      .mockResolvedValueOnce({
        data: true,
        error: null,
        status: 200,
      });

    await expect(fetchAppSessionData()).resolves.toMatchObject({
      isPlatformAdmin: false,
      authState: "authenticated",
    });

    await expect(fetchAppSessionData()).resolves.toMatchObject({
      isPlatformAdmin: true,
      authState: "authenticated",
    });

    expect(supabaseMock.rpc).toHaveBeenCalledTimes(2);
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(2, "api_get_is_platform_admin", undefined);
  });

  it("asks again after a platform admin lookup denied with 403 for a signed in role", async () => {
    supabaseMock.membershipsOrder.mockResolvedValue({
      data: [
        {
          id: "membership-1",
          organization_id: "org-123",
          role: "internal_admin",
          organizations: {
            id: "org-123",
            name: "Acme",
            slug: "acme",
          },
        },
      ],
      error: null,
    });
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: "42501",
          details: null,
          hint: null,
          message: "permission denied for function api_get_is_platform_admin",
        },
        status: 403,
      })
      .mockResolvedValueOnce({
        data: true,
        error: null,
        status: 200,
      });

    await expect(fetchAppSessionData()).resolves.toMatchObject({ isPlatformAdmin: false });
    await expect(fetchAppSessionData()).resolves.toMatchObject({ isPlatformAdmin: true });
    expect(supabaseMock.rpc).toHaveBeenCalledTimes(2);
  });

  it("surfaces a clean not-found error when a project row is missing", async () => {
    supabaseMock.projectsMaybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });

    await expect(fetchProject("project-missing")).rejects.toThrow("Project not found.");
  });

  it("still returns pinned jobs when project pin tables are unavailable", async () => {
    supabaseMock.pinnedProjectsOrder.mockResolvedValue({
      data: null,
      error: {
        code: "PGRST205",
        message: "Could not find the table 'public.user_pinned_projects' in the schema cache",
        details: null,
        hint: null,
      },
    });
    supabaseMock.pinnedJobsOrder.mockResolvedValue({
      data: [
        {
          id: "pin-job-1",
          user_id: "user-1",
          job_id: "job-1",
          created_at: "2026-03-03T00:00:00.000Z",
        },
      ],
      error: null,
    });
    storageMock.setItem("workspace-sidebar-project-pins-v1:user-1", JSON.stringify(["project-local"]));

    await expect(fetchSidebarPins()).resolves.toEqual({
      projectIds: ["project-local"],
      jobIds: ["job-1"],
    });
  });

  it("pins and unpins projects for the current user", async () => {
    supabaseMock.pinnedProjectsUpsert.mockResolvedValue({ error: null });
    supabaseMock.pinnedProjectsDeleteEqSecond.mockResolvedValue({ error: null });

    await pinProject("project-123");
    await unpinProject("project-123");

    expect(supabaseMock.pinnedProjectsUpsert).toHaveBeenCalledWith(
      {
        user_id: "user-1",
        project_id: "project-123",
      },
      {
        onConflict: "user_id,project_id",
        ignoreDuplicates: true,
      },
    );

    expect(supabaseMock.pinnedProjectsDelete).toHaveBeenCalled();
    expect(supabaseMock.pinnedProjectsDeleteEqFirst).toHaveBeenCalledWith("user_id", "user-1");
    expect(supabaseMock.pinnedProjectsDeleteEqSecond).toHaveBeenCalledWith("project_id", "project-123");
  });

  it("falls back to local project pins when the shared project pin table is unavailable", async () => {
    supabaseMock.pinnedProjectsUpsert.mockResolvedValue({
      error: {
        code: "PGRST205",
        message: "Could not find the table 'public.user_pinned_projects' in the schema cache",
        details: null,
        hint: null,
      },
    });
    supabaseMock.pinnedProjectsDeleteEqSecond.mockResolvedValue({
      error: {
        code: "PGRST205",
        message: "Could not find the table 'public.user_pinned_projects' in the schema cache",
        details: null,
        hint: null,
      },
    });

    await expect(pinProject("project-fallback")).resolves.toBeUndefined();
    expect(storageMock.getItem("workspace-sidebar-project-pins-v1:user-1")).toBe(JSON.stringify(["project-fallback"]));

    await expect(unpinProject("project-fallback")).resolves.toBeUndefined();
    expect(storageMock.getItem("workspace-sidebar-project-pins-v1:user-1")).toBe(JSON.stringify([]));
    expect(isProjectCollaborationSchemaUnavailable()).toBe(true);
  });

  it("pins and unpins jobs for the current user", async () => {
    supabaseMock.pinnedJobsUpsert.mockResolvedValue({ error: null });
    supabaseMock.pinnedJobsDeleteEqSecond.mockResolvedValue({ error: null });

    await pinJob("job-123");
    await unpinJob("job-123");

    expect(supabaseMock.pinnedJobsUpsert).toHaveBeenCalledWith(
      {
        user_id: "user-1",
        job_id: "job-123",
      },
      {
        onConflict: "user_id,job_id",
        ignoreDuplicates: true,
      },
    );

    expect(supabaseMock.pinnedJobsDelete).toHaveBeenCalled();
    expect(supabaseMock.pinnedJobsDeleteEqFirst).toHaveBeenCalledWith("user_id", "user-1");
    expect(supabaseMock.pinnedJobsDeleteEqSecond).toHaveBeenCalledWith("job_id", "job-123");
  });

  it("requests a quote for a single job through the new RPC", async () => {
    supabaseMock.rpc.mockResolvedValue({
      data: buildQuoteRequestRpcResult(),
      error: null,
    });

    await expect(requestQuote("job-1")).resolves.toMatchObject({
      jobId: "job-1",
      status: "queued",
      quoteRequestId: "request-1",
      serviceRequestLineItemId: "line-item-1",
    });

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_request_quote_scoped", {
      p_job_id: "job-1",
      p_selected_vendors: [],
    });
  });

  it("loads the exact server-authored Xometry confirmation scope", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        organizationId: "org-1",
        jobId: "job-1",
        partId: "part-1",
        provider: "xometry",
        requestedQuantity: 1,
        scopeVersion: 1,
        scopeFingerprint: "a".repeat(64),
        declaredModelUnits: "inch",
        policyRevision: "founding-beta-2026-08-15",
        envelopeRevision: "xometry-controlled-beta-envelope.v1",
        scope: {
          schema: "quote-lane-scope.v1",
          vendor: "xometry",
          quantity: 1,
          destination: { confirmationRevision: "1", street: "123 Test Ave", city: "Tucson", region: "AZ", postalCode: "85701", country: "US", state: "confirmed" },
          part: {
            id: "part-1",
            cad: {
              fileId: "cad-1",
              sha256: "b".repeat(64),
              name: "validation.step",
              mimeType: "application/step",
              sizeBytes: 1024,
            },
            drawing: null,
          },
          requirements: {
            id: "requirements-1",
            capturedAt: "2026-08-15T00:00:00Z",
            description: "Validation bracket",
            partNumber: "VALIDATION-001",
            revision: "A",
            material: "6061-T6",
            finish: null,
            tightestToleranceInch: 0.005,
            requestedDeliveryDate: null,
            specification: {},
          },
        },
      },
      error: null,
    });

    await expect(getXometryBetaDispatchScope("job-1", "inch")).resolves.toMatchObject({
      provider: "xometry",
      scopeFingerprint: "a".repeat(64),
      declaredModelUnits: "inch",
    });
    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_get_xometry_beta_dispatch_scope", {
      p_job_id: "job-1",
      p_declared_model_units: "inch",
    });
  });

  it("submits all three Xometry confirmations to the atomic permit RPC", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        accepted: true,
        created: true,
        deduplicated: false,
        permitId: "permit-1",
        quoteRequestId: "request-1",
        quoteRunId: "run-1",
        scopeFingerprint: "a".repeat(64),
        status: "queued",
      },
      error: null,
    });

    await expect(requestXometryBetaDispatch({
      jobId: "job-1",
      declaredModelUnits: "millimeter",
      expectedScopeFingerprint: "a".repeat(64),
      policyRevision: "founding-beta-2026-08-15",
      approvalReference: "approval-1",
    })).resolves.toMatchObject({ accepted: true, status: "queued" });

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_request_xometry_beta_dispatch", {
      p_job_id: "job-1",
      p_declared_model_units: "millimeter",
      p_expected_scope_fingerprint: "a".repeat(64),
      p_policy_revision: "founding-beta-2026-08-15",
      p_approval_reference: "approval-1",
      p_authority_to_share: true,
      p_non_export_controlled: true,
      p_quote_only: true,
    });
  });

  it("sends a Xometry fan out request with its marker to the fan out RPC (OVD-762)", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        accepted: true,
        created: true,
        deduplicated: false,
        permitId: "permit-1",
        quoteRequestId: "request-1",
        quoteRunId: "run-1",
        scopeFingerprint: "a".repeat(64),
        status: "queued",
      },
      error: null,
    });

    await expect(requestXometryBetaDispatch({
      jobId: "job-1",
      declaredModelUnits: "inch",
      expectedScopeFingerprint: "a".repeat(64),
      policyRevision: "founding-beta-2026-08-15",
      approvalReference: "approval-1",
      fanout: { confirmationReference: "confirmation-1", vendors: ["fictiv", "xometry"] },
    })).resolves.toMatchObject({ accepted: true, status: "queued" });

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_request_xometry_beta_fanout_dispatch", {
      p_job_id: "job-1",
      p_declared_model_units: "inch",
      p_expected_scope_fingerprint: "a".repeat(64),
      p_policy_revision: "founding-beta-2026-08-15",
      p_approval_reference: "approval-1",
      p_fanout_confirmation_reference: "confirmation-1",
      p_fanout_vendors: ["fictiv", "xometry"],
      p_authority_to_share: true,
      p_non_export_controlled: true,
      p_quote_only: true,
    });
  });

  it("reads a Xometry fan out scope with its marker from the fan out RPC (OVD-762)", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({ data: null, error: { message: "xometry_beta_exact_provider_set_required" } });

    await expect(getXometryBetaDispatchScope("job-1", "inch", ["fictiv", "xometry"])).rejects.toBeTruthy();
    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_get_xometry_beta_fanout_dispatch_scope", {
      p_job_id: "job-1",
      p_declared_model_units: "inch",
      p_fanout_vendors: ["fictiv", "xometry"],
    });
  });

  it("loads and confirms a Fictiv scope only through the generic provider RPCs (OVD-673)", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        schema: "provider-dispatch-scope.v1",
        organizationId: "org-1",
        jobId: "job-1",
        partId: "part-1",
        provider: "fictiv",
        requestedQuantity: 1,
        scopeVersion: 1,
        scopeFingerprint: "a".repeat(64),
        declaredModelUnits: "inch",
        noticeRevision: "founding-beta-2026-08-15",
        envelopeRevision: "fictiv-quote-envelope.v1",
        scope: {
          schema: "quote-lane-scope.v1",
          vendor: "fictiv",
          quantity: 1,
          destination: { confirmationRevision: "1", state: "confirmed", street: "123 Test Ave", city: "Tucson", region: "AZ", postalCode: "85701", country: "US" },
          part: {
            id: "part-1",
            cad: { fileId: "cad-1", sha256: "b".repeat(64), name: "validation.step", mimeType: "application/step", sizeBytes: 1024 },
            drawing: null,
          },
          requirements: {
            id: "requirements-1",
            capturedAt: "2026-08-15T00:00:00Z",
            description: "Validation bracket",
            partNumber: "VALIDATION-001",
            revision: "A",
            material: "6061-T6",
            finish: null,
            tightestToleranceInch: 0.005,
            requestedDeliveryDate: null,
            specification: {},
          },
        },
      },
      error: null,
    });

    await expect(getProviderDispatchScope("job-1", "fictiv", "inch")).resolves.toMatchObject({
      provider: "fictiv",
      policyRevision: "founding-beta-2026-08-15",
      envelopeRevision: "fictiv-quote-envelope.v1",
    });
    expect(supabaseMock.rpc).toHaveBeenLastCalledWith("api_get_provider_dispatch_scope", {
      p_job_id: "job-1",
      p_provider: "fictiv",
      p_declared_model_units: "inch",
    });

    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        accepted: true,
        created: true,
        deduplicated: false,
        permitId: "permit-1",
        provider: "fictiv",
        quoteRequestId: "request-1",
        quoteRunId: "run-1",
        scopeFingerprint: "a".repeat(64),
        status: "queued",
      },
      error: null,
    });

    await expect(requestProviderDispatch({
      jobId: "job-1",
      provider: "fictiv",
      declaredModelUnits: "inch",
      expectedScopeFingerprint: "a".repeat(64),
      noticeRevision: "founding-beta-2026-08-15",
      expectedEnvelopeRevision: "fictiv-quote-envelope.v1",
      approvalReference: "approval-1",
    })).resolves.toMatchObject({ accepted: true, status: "queued", permitId: "permit-1" });
    expect(supabaseMock.rpc).toHaveBeenLastCalledWith("api_request_provider_dispatch", {
      p_job_id: "job-1",
      p_provider: "fictiv",
      p_declared_model_units: "inch",
      p_expected_scope_fingerprint: "a".repeat(64),
      p_notice_revision: "founding-beta-2026-08-15",
      p_expected_envelope_revision: "fictiv-quote-envelope.v1",
      p_approval_reference: "approval-1",
      p_authority_to_share: true,
      p_non_export_controlled: true,
      p_quote_only: true,
    });
    expect(supabaseMock.rpc).not.toHaveBeenCalledWith("api_request_xometry_beta_dispatch", expect.anything());
  });

  it("accepts the authoritative idempotent Xometry dispatch result", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: {
        accepted: true,
        created: false,
        deduplicated: true,
        permitId: "permit-1",
        quoteRequestId: "request-1",
        quoteRunId: "run-1",
        scopeFingerprint: "a".repeat(64),
        status: "queued",
      },
      error: null,
    });

    await expect(requestXometryBetaDispatch({
      jobId: "job-1",
      declaredModelUnits: "millimeter",
      expectedScopeFingerprint: "a".repeat(64),
      policyRevision: "founding-beta-2026-08-15",
      approvalReference: "approval-1",
    })).resolves.toEqual({
      accepted: true,
      created: false,
      deduplicated: true,
      permitId: "permit-1",
      quoteRequestId: "request-1",
      quoteRunId: "run-1",
      scopeFingerprint: "a".repeat(64),
      status: "queued",
    });
  });

  it("persists published comparison choices against the published option only", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({ data: "35000000-0000-4000-8000-000000000012", error: null, status: 200 });

    await expect(
      persistClientQuoteSelection({
        jobId: "35000000-0000-4000-8000-000000000011",
        target: {
          kind: "published_quote_option",
          packageId: "package-1",
          optionId: "option-1",
        },
      }),
    ).resolves.toBe("35000000-0000-4000-8000-000000000012");

    expect(supabaseMock.rpc).toHaveBeenCalledTimes(1);
    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_select_quote_option", {
      p_package_id: "package-1",
      p_option_id: "option-1",
      p_note: null,
    });
  });

  it("keeps pre-publication comparison choices on the trusted offer path", async () => {
    supabaseMock.rpc.mockResolvedValueOnce({ data: "35000000-0000-4000-8000-000000000011", error: null, status: 200 });

    await expect(
      persistClientQuoteSelection({
        jobId: "35000000-0000-4000-8000-000000000011",
        target: { kind: "vendor_quote_offer", offerId: "offer-1" },
      }),
    ).resolves.toBe("35000000-0000-4000-8000-000000000011");

    expect(supabaseMock.rpc).toHaveBeenCalledTimes(1);
    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_set_job_selected_vendor_quote_offer", {
      p_job_id: "35000000-0000-4000-8000-000000000011",
      p_vendor_quote_offer_id: "offer-1",
    });
  });

  it("preserves the manual vendor returned by the manual quote RPC", async () => {
    supabaseMock.rpc.mockResolvedValue({
      data: buildQuoteRequestRpcResult({
        quoteMode: "manual",
        requestedVendors: ["emachineshop"],
      }),
      error: null,
    });

    await expect(requestManualQuote("job-1")).resolves.toMatchObject({
      jobId: "job-1",
      quoteMode: "manual",
      requestedVendors: ["emachineshop"],
    });

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_request_manual_quote", {
      p_job_id: "job-1",
      p_force_retry: false,
    });
  });

  it("accepts user-rate-limited quote request responses from the rpc", async () => {
    supabaseMock.rpc.mockResolvedValue({
      data: buildQuoteRequestRpcResult({
        accepted: false,
        created: false,
        quoteRequestId: null,
        quoteRunId: null,
        serviceRequestLineItemId: null,
        status: "not_requested",
        reasonCode: "rate_limited_user",
        reason: "You have reached the quote request limit for now. Try again later or contact your estimator.",
      }),
      error: null,
    });

    await expect(requestQuote("job-1")).resolves.toMatchObject({
      jobId: "job-1",
      accepted: false,
      reasonCode: "rate_limited_user",
    });
  });

  it("accepts no-enabled-vendors blockers from the rpc", async () => {
    supabaseMock.rpc.mockResolvedValue({
      data: buildQuoteRequestRpcResult({
        accepted: false,
        created: false,
        quoteRequestId: null,
        quoteRunId: null,
        serviceRequestLineItemId: null,
        status: "not_requested",
        reasonCode: "no_enabled_vendors",
        reason: "No enabled vendors are available for this part in its current package state.",
        requestedVendors: [],
      }),
      error: null,
    });

    await expect(requestQuote("job-1")).resolves.toMatchObject({
      jobId: "job-1",
      accepted: false,
      reasonCode: "no_enabled_vendors",
      requestedVendors: [],
    });
  });

  it("requests quotes in bulk and normalizes the array response", async () => {
    supabaseMock.rpc.mockResolvedValue({
      data: [
        buildQuoteRequestRpcResult(),
        buildQuoteRequestRpcResult({
          jobId: "job-2",
          accepted: false,
          created: false,
          quoteRequestId: null,
          quoteRunId: null,
          serviceRequestLineItemId: null,
          status: "not_requested",
          reasonCode: "missing_cad",
          reason: "Upload a CAD model before requesting a quote.",
        }),
      ],
      error: null,
    });

    await expect(requestQuotes(["job-1", "job-2", "job-1"])).resolves.toEqual([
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
        quoteMode: "automatic",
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
        reasonCode: "missing_cad",
        reason: "Upload a CAD model before requesting a quote.",
        quoteMode: "automatic",
        requestedVendors: ["xometry", "fictiv", "protolabs"],
      },
    ]);

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_request_quotes", {
      p_job_ids: ["job-1", "job-2"],
      p_force_retry: false,
    });
  });

  it("accepts org cost ceiling blockers in bulk quote request responses", async () => {
    supabaseMock.rpc.mockResolvedValue({
      data: [
        buildQuoteRequestRpcResult({
          accepted: false,
          created: false,
          quoteRequestId: null,
          quoteRunId: null,
          serviceRequestLineItemId: null,
          status: "not_requested",
          reasonCode: "org_cost_ceiling_reached",
          reason: "Quote requests are temporarily paused for this workspace while current vendor quote requests are still in flight.",
        }),
      ],
      error: null,
    });

    await expect(requestQuotes(["job-1"])).resolves.toEqual([
      {
        jobId: "job-1",
        accepted: false,
        created: false,
        deduplicated: false,
        quoteRequestId: null,
        quoteRunId: null,
        serviceRequestLineItemId: null,
        status: "not_requested",
        reasonCode: "org_cost_ceiling_reached",
        reason: "Quote requests are temporarily paused for this workspace while current vendor quote requests are still in flight.",
        quoteMode: "automatic",
        requestedVendors: ["xometry", "fictiv", "protolabs"],
      },
    ]);
  });

  it("requests manual quotes in bulk and removes duplicate job ids", async () => {
    supabaseMock.rpc.mockResolvedValue({
      data: [
        buildQuoteRequestRpcResult({
          quoteMode: "manual",
          requestedVendors: [],
        }),
        buildQuoteRequestRpcResult({
          jobId: "job-2",
          quoteMode: "manual",
          requestedVendors: [],
        }),
      ],
      error: null,
    });

    await expect(requestManualQuotes(["job-1", "job-2", "job-1"])).resolves.toEqual([
      expect.objectContaining({
        jobId: "job-1",
        quoteMode: "manual",
        requestedVendors: [],
      }),
      expect.objectContaining({
        jobId: "job-2",
        quoteMode: "manual",
        requestedVendors: [],
      }),
    ]);

    expect(supabaseMock.rpc).toHaveBeenCalledWith("api_request_manual_quotes", {
      p_job_ids: ["job-1", "job-2"],
      p_force_retry: false,
    });
  });

  it("short-circuits empty bulk quote requests without calling the rpc", async () => {
    await expect(requestQuotes([])).resolves.toEqual([]);
    expect(supabaseMock.rpc).not.toHaveBeenCalledWith("api_request_quotes", expect.anything());
  });

  it("short-circuits empty manual bulk requests without calling the rpc", async () => {
    await expect(requestManualQuotes([])).resolves.toEqual([]);
    expect(supabaseMock.rpc).not.toHaveBeenCalledWith("api_request_manual_quotes", expect.anything());
  });

  it("keeps raw requested_service_kinds reads confined to the compatibility accessor", () => {
    const quotesDir = join(process.cwd(), "src/features/quotes");
    const sourceFiles = listSourceFiles(quotesDir);
    const allowedFile = join(quotesDir, "api.ts");
    const violations: string[] = [];

    for (const path of sourceFiles) {
      const content = readFileSync(path, "utf8");
      const count = countRequestedServiceKindReads(content);

      if (count === 0) {
        continue;
      }

      if (path !== allowedFile) {
        violations.push(path);
        continue;
      }

      if (count !== 1) {
        violations.push(`${path} (expected 1 compatibility accessor, found ${count})`);
      }
    }

    expect(violations).toEqual([]);
  });
});
