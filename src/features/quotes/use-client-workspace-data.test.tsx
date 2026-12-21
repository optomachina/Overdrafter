import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { type PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  invalidateClientWorkspaceQueries,
  useClientWorkspaceData,
  useWarmClientWorkspaceNavigation,
} from "@/features/quotes/use-client-workspace-data";
import { createWorkspaceAccessScope, workspaceQueryKeys } from "@/features/quotes/workspace-navigation";

const USER_ONE_SCOPE = createWorkspaceAccessScope({
  userId: "user-1",
  organizationId: "org-1",
  role: "client",
});

const {
  fetchAccessibleJobs,
  fetchAccessibleProjects,
  fetchArchivedJobs,
  fetchArchivedProjects,
  fetchJobPartSummariesByJobIds,
  fetchProjectJobMembershipsByJobIds,
  fetchSidebarPins,
  prefetchPartPage,
  prefetchProjectPage,
} = vi.hoisted(() => ({
  fetchAccessibleJobs: vi.fn(),
  fetchAccessibleProjects: vi.fn(),
  fetchArchivedJobs: vi.fn(),
  fetchArchivedProjects: vi.fn(),
  fetchJobPartSummariesByJobIds: vi.fn(),
  fetchProjectJobMembershipsByJobIds: vi.fn(),
  fetchSidebarPins: vi.fn(),
  prefetchPartPage: vi.fn(),
  prefetchProjectPage: vi.fn(),
}));

vi.mock("@/features/quotes/api/workspace-access", () => ({
  fetchAccessibleJobs,
  fetchAccessibleProjects,
  fetchArchivedJobs,
  fetchArchivedProjects,
  fetchJobPartSummariesByJobIds,
  fetchProjectJobMembershipsByJobIds,
  fetchSidebarPins,
}));

vi.mock("@/features/quotes/workspace-navigation", async () => {
  const actual = await vi.importActual<typeof import("@/features/quotes/workspace-navigation")>(
    "@/features/quotes/workspace-navigation",
  );

  return {
    ...actual,
    prefetchPartPage,
    prefetchProjectPage,
  };
});

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

function QueryProvider({ children, queryClient = createQueryClient() }: PropsWithChildren<{ queryClient?: QueryClient }>) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function deferredPromise<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function makeJob(id: string, title: string) {
  return {
    id,
    organization_id: "org-1",
    project_id: null,
    selected_vendor_quote_offer_id: null,
    created_by: "user-1",
    title,
    description: null,
    status: "uploaded",
    source: "client",
    active_pricing_policy_id: null,
    tags: [],
    requested_service_kinds: ["manufacturing_quote"],
    primary_service_kind: "manufacturing_quote",
    service_notes: null,
    requested_quote_quantities: [1],
    requested_by_date: null,
    archived_at: null,
    created_at: "2026-03-05T12:00:00.000Z",
    updated_at: "2026-03-05T12:30:00.000Z",
  } satisfies Parameters<typeof useWarmClientWorkspaceNavigation>[0]["jobs"][number];
}

function makeAccessibleProject(id: string, name: string) {
  return {
    project: {
      id,
      organization_id: "org-1",
      name,
      created_at: "2026-03-01T00:00:00.000Z",
      updated_at: "2026-03-05T00:00:00.000Z",
    },
    partCount: 1,
    inviteCount: 0,
    currentUserRole: "owner",
  };
}

function WarmNavigationProbe() {
  useWarmClientWorkspaceNavigation({
    enabled: true,
    accessScope: USER_ONE_SCOPE,
    canPrefetchProjects: false,
    projects: [{ id: "project-1" }, { id: "seed-qb00001" }],
    jobs: [
      {
        id: "job-1",
        organization_id: "org-1",
        project_id: null,
        selected_vendor_quote_offer_id: null,
        created_by: "user-1",
        title: "Standalone part",
        description: null,
        status: "uploaded",
        source: "client_home",
        active_pricing_policy_id: null,
        tags: [],
        requested_service_kinds: ["manufacturing_quote"],
        primary_service_kind: "manufacturing_quote",
        service_notes: null,
        requested_quote_quantities: [1],
        requested_by_date: null,
        archived_at: null,
        created_at: "2026-03-05T12:00:00.000Z",
        updated_at: "2026-03-05T12:30:00.000Z",
      },
    ],
  });

  return null;
}

function WarmNavigationWithStalePinsProbe() {
  useWarmClientWorkspaceNavigation({
    enabled: true,
    accessScope: USER_ONE_SCOPE,
    canPrefetchProjects: true,
    projects: [{ id: "project-1" }],
    pinnedProjectIds: ["project-1", "project-missing"],
    jobs: [],
  });

  return null;
}

describe("useWarmClientWorkspaceNavigation", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("skips project warming when remote project prefetch is disabled", () => {
    vi.useFakeTimers();

    render(<WarmNavigationProbe />, { wrapper: QueryProvider });
    vi.advanceTimersByTime(200);

    expect(prefetchProjectPage).not.toHaveBeenCalled();
    expect(prefetchPartPage).toHaveBeenCalledWith(expect.anything(), "job-1", {
      accessScope: USER_ONE_SCOPE,
    });
  });

  it("ignores pinned project ids that are not in the accessible project list", () => {
    vi.useFakeTimers();

    render(<WarmNavigationWithStalePinsProbe />, { wrapper: QueryProvider });
    vi.advanceTimersByTime(200);

    expect(prefetchProjectPage).toHaveBeenCalledTimes(1);
    expect(prefetchProjectPage).toHaveBeenCalledWith(
      expect.anything(),
      "project-1",
      { accessScope: USER_ONE_SCOPE },
    );
  });
});

describe("useClientWorkspaceData", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("refreshes jobs and membership query keys when client jobs are invalidated", async () => {
    const queryClient = createQueryClient();
    let jobsResponse = [
      {
        id: "job-1",
        organization_id: "org-1",
        project_id: null,
        selected_vendor_quote_offer_id: null,
        created_by: "user-1",
        title: "Bracket",
        description: null,
        status: "uploaded",
        source: "client",
        active_pricing_policy_id: null,
        tags: [],
        requested_service_kinds: ["manufacturing_quote"],
        primary_service_kind: "manufacturing_quote",
        service_notes: null,
        requested_quote_quantities: [1],
        requested_by_date: null,
        archived_at: null,
        created_at: "2026-03-05T12:00:00.000Z",
        updated_at: "2026-03-05T12:30:00.000Z",
      },
    ];
    let resolveMemberships: ((value: Array<{ job_id: string; project_id: string }>) => void) | null = null;

    fetchAccessibleProjects.mockResolvedValue([]);
    fetchArchivedJobs.mockResolvedValue([]);
    fetchArchivedProjects.mockResolvedValue([]);
    fetchJobPartSummariesByJobIds.mockResolvedValue([]);
    fetchSidebarPins.mockResolvedValue({ projectIds: [], jobIds: [] });
    fetchAccessibleJobs.mockImplementation(async () => jobsResponse);
    fetchProjectJobMembershipsByJobIds.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveMemberships = resolve;
        }),
    );

    const { result } = renderHook(
      () =>
        useClientWorkspaceData({
          enabled: true,
          accessScope: USER_ONE_SCOPE,
          projectCollaborationUnavailable: false,
        }),
      {
        wrapper: ({ children }) => <QueryProvider queryClient={queryClient}>{children}</QueryProvider>,
      },
    );

    await waitFor(() => {
      expect(fetchProjectJobMembershipsByJobIds).toHaveBeenCalledWith(["job-1"]);
    });

    await act(async () => {
      resolveMemberships?.([{ job_id: "job-1", project_id: "project-1" }]);
    });

    await waitFor(() => {
      expect(result.current.accessibleJobs.map((job) => job.id)).toEqual(["job-1"]);
      expect(result.current.projectJobMemberships).toEqual([{ job_id: "job-1", project_id: "project-1" }]);
    });

    jobsResponse = [
      ...jobsResponse,
      {
        ...jobsResponse[0],
        id: "job-2",
        title: "Plate",
      },
    ];

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["client-jobs"] });
    });

    await waitFor(() => {
      expect(fetchProjectJobMembershipsByJobIds).toHaveBeenCalledWith(["job-1", "job-2"]);
    });
    await act(async () => {
      resolveMemberships?.([
        { job_id: "job-1", project_id: "project-1" },
        { job_id: "job-2", project_id: "project-1" },
      ]);
    });

    await waitFor(() => {
      expect(result.current.accessibleJobs.map((job) => job.id)).toEqual(["job-1", "job-2"]);
      expect(result.current.projectJobMemberships).toEqual([
        { job_id: "job-1", project_id: "project-1" },
        { job_id: "job-2", project_id: "project-1" },
      ]);
    });
  });

  it("preserves the last renderable workspace lists while refetch churn is unresolved", async () => {
    const queryClient = createQueryClient();
    const initialJobs = [makeJob("job-1", "Bracket")];
    const initialProjects = [makeAccessibleProject("project-1", "Project One")];
    const nextJobs = deferredPromise<typeof initialJobs>();
    const nextProjects = deferredPromise<typeof initialProjects>();
    const nextMemberships = deferredPromise<Array<{ job_id: string; project_id: string }>>();
    let jobsCallCount = 0;
    let projectsCallCount = 0;
    let membershipsCallCount = 0;

    fetchArchivedJobs.mockResolvedValue([]);
    fetchArchivedProjects.mockResolvedValue([]);
    fetchJobPartSummariesByJobIds.mockResolvedValue([]);
    fetchSidebarPins.mockResolvedValue({ projectIds: [], jobIds: [] });
    fetchAccessibleJobs.mockImplementation(() => {
      jobsCallCount += 1;
      return jobsCallCount === 1 ? Promise.resolve(initialJobs) : nextJobs.promise;
    });
    fetchAccessibleProjects.mockImplementation(() => {
      projectsCallCount += 1;
      return projectsCallCount === 1 ? Promise.resolve(initialProjects) : nextProjects.promise;
    });
    fetchProjectJobMembershipsByJobIds.mockImplementation(() => {
      membershipsCallCount += 1;
      return membershipsCallCount === 1
        ? Promise.resolve([{ job_id: "job-1", project_id: "project-1" }])
        : nextMemberships.promise;
    });

    const { result } = renderHook(
      () =>
        useClientWorkspaceData({
          enabled: true,
          accessScope: USER_ONE_SCOPE,
          projectCollaborationUnavailable: false,
        }),
      {
        wrapper: ({ children }) => <QueryProvider queryClient={queryClient}>{children}</QueryProvider>,
      },
    );

    await waitFor(() => {
      expect(result.current.accessibleJobs.map((job) => job.id)).toEqual(["job-1"]);
      expect(result.current.accessibleProjects.map((project) => project.project.id)).toEqual(["project-1"]);
      expect(result.current.projectJobMemberships).toEqual([{ job_id: "job-1", project_id: "project-1" }]);
    });

    await act(async () => {
      void queryClient.refetchQueries({ queryKey: ["client-jobs"] });
      void queryClient.refetchQueries({ queryKey: ["client-projects"] });
      void queryClient.refetchQueries({ queryKey: ["client-project-job-memberships"] });
    });

    await waitFor(() => {
      expect(fetchAccessibleJobs).toHaveBeenCalledTimes(2);
      expect(fetchAccessibleProjects).toHaveBeenCalledTimes(2);
      expect(fetchProjectJobMembershipsByJobIds).toHaveBeenCalledTimes(2);
      expect(result.current.accessibleJobs.map((job) => job.id)).toEqual(["job-1"]);
      expect(result.current.accessibleProjects.map((project) => project.project.id)).toEqual(["project-1"]);
      expect(result.current.projectJobMemberships).toEqual([{ job_id: "job-1", project_id: "project-1" }]);
    });

    await act(async () => {
      nextJobs.resolve([makeJob("job-1", "Bracket"), makeJob("job-2", "Plate")]);
      nextProjects.resolve(initialProjects);
      nextMemberships.resolve([
        { job_id: "job-1", project_id: "project-1" },
        { job_id: "job-2", project_id: "project-1" },
      ]);
    });

    await waitFor(() => {
      expect(result.current.accessibleJobs.map((job) => job.id)).toEqual(["job-1", "job-2"]);
      expect(result.current.projectJobMemberships).toEqual([
        { job_id: "job-1", project_id: "project-1" },
        { job_id: "job-2", project_id: "project-1" },
      ]);
    });
  });

  it("clears stable workspace lists synchronously when the access scope changes", async () => {
    const queryClient = createQueryClient();
    const userTwoScope = createWorkspaceAccessScope({
      userId: "user-2",
      organizationId: "org-2",
      role: "client",
    });
    const userTwoJobs = deferredPromise<ReturnType<typeof makeJob>[]>();
    const userTwoProjects = deferredPromise<
      ReturnType<typeof makeAccessibleProject>[]
    >();
    let jobsCallCount = 0;
    let projectsCallCount = 0;

    fetchArchivedJobs.mockResolvedValue([]);
    fetchArchivedProjects.mockResolvedValue([]);
    fetchJobPartSummariesByJobIds.mockResolvedValue([]);
    fetchSidebarPins.mockResolvedValue({ projectIds: [], jobIds: [] });
    fetchProjectJobMembershipsByJobIds.mockResolvedValue([
      { job_id: "job-a", project_id: "project-a" },
    ]);
    fetchAccessibleJobs.mockImplementation(() => {
      jobsCallCount += 1;
      return jobsCallCount === 1
        ? Promise.resolve([makeJob("job-a", "User A bracket")])
        : userTwoJobs.promise;
    });
    fetchAccessibleProjects.mockImplementation(() => {
      projectsCallCount += 1;
      return projectsCallCount === 1
        ? Promise.resolve([makeAccessibleProject("project-a", "User A project")])
        : userTwoProjects.promise;
    });

    const { result, rerender } = renderHook(
      ({ accessScope }) =>
        useClientWorkspaceData({
          enabled: true,
          accessScope,
          projectCollaborationUnavailable: false,
        }),
      {
        initialProps: { accessScope: USER_ONE_SCOPE },
        wrapper: ({ children }) => (
          <QueryProvider queryClient={queryClient}>{children}</QueryProvider>
        ),
      },
    );

    await waitFor(() => {
      expect(result.current.accessibleJobs.map((job) => job.id)).toEqual([
        "job-a",
      ]);
      expect(
        result.current.accessibleProjects.map((project) => project.project.id),
      ).toEqual(["project-a"]);
      expect(result.current.projectJobMemberships).toEqual([
        { job_id: "job-a", project_id: "project-a" },
      ]);
    });

    rerender({ accessScope: userTwoScope });

    expect(result.current.accessibleJobs).toEqual([]);
    expect(result.current.accessibleProjects).toEqual([]);
    expect(result.current.projectJobMemberships).toEqual([]);

    await act(async () => {
      userTwoJobs.resolve([makeJob("job-b", "User B plate")]);
      userTwoProjects.resolve([
        makeAccessibleProject("project-b", "User B project"),
      ]);
    });

    await waitFor(() => {
      expect(result.current.accessibleJobs.map((job) => job.id)).toEqual([
        "job-b",
      ]);
      expect(
        result.current.accessibleProjects.map((project) => project.project.id),
      ).toEqual(["project-b"]);
    });
  });
});

describe("invalidateClientWorkspaceQueries", () => {
  it("discards an inactive pre-save read without invalidating a different buyer or part", async () => {
    const client = new QueryClient();
    const saved = workspaceQueryKeys.partDetail("job-1", USER_ONE_SCOPE);
    const unrelated = [
      workspaceQueryKeys.partDetail("job-2", USER_ONE_SCOPE),
      workspaceQueryKeys.partDetail("job-1", "another-workspace"),
    ];
    for (const key of unrelated) client.setQueryData(key, "confirmed");
    let release!: (value: string) => void;
    const oldRead = new Promise<string>((resolve) => { release = resolve; });
    const pending = client.prefetchQuery({ queryKey: saved, queryFn: () => oldRead });
    await invalidateClientWorkspaceQueries(client, {
      jobId: "job-1",
      selectionAccessScope: USER_ONE_SCOPE,
      clientQuoteWorkspaceJobIds: ["job-1"],
    });
    release("stale");
    await pending;
    expect(client.getQueryData(saved)).toBeUndefined();
    expect(client.getQueryState(saved)?.isInvalidated).toBe(true);
    for (const key of unrelated) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    client.clear();
  });

  it("includes project membership and invite keys when requested", async () => {
    const queryClient = new QueryClient();
    const invalidateSpy = vi
      .spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue(undefined as never);

    await invalidateClientWorkspaceQueries(queryClient, {
      projectId: "project-1",
      jobId: "job-2",
      clientQuoteWorkspaceJobIds: ["job-2", "job-1"],
      includeProjectMemberships: true,
      includeProjectInvites: true,
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["project-memberships", "project-1"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["project-invites", "project-1"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["part-detail", "job-2"] });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["client-quote-workspace"],
    });
  });

  it("invalidates the persisted part deadline so a request save reseeds the comparison", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["part-deadline", "part-1"], { activeDate: "2026-10-22", state: "confirmed" });
    await invalidateClientWorkspaceQueries(queryClient, { jobId: "job-1" });
    expect(queryClient.getQueryState(["part-deadline", "part-1"])?.isInvalidated).toBe(true);
  });
});
