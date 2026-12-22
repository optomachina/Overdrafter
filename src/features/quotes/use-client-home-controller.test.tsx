import { createClientQuoteWorkspaceItemFixture } from "@/features/quotes/client-workspace-fixtures";
import "@testing-library/jest-dom/vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSessionData } from "@/features/quotes/types";
import { MISSING_WORKSPACE_MEMBERSHIP_ERROR_MESSAGE } from "@/hooks/workspace-readiness";
import type { Session } from "@supabase/supabase-js";
import { createClientDraft } from "@/features/quotes/api/jobs-api";
import { parseRequestIntake } from "@/features/quotes/request-intake";
import { useClientHomeController } from "./use-client-home-controller";

const fetchClientQuoteWorkspaceMock = vi.fn();
const fetchAppSessionDataMock = vi.fn<() => Promise<AppSessionData>>();
const createSelfServiceOrganizationMock = vi.fn();
const createJobsFromUploadFilesMock = vi.fn();
const invalidateClientWorkspaceQueriesMock = vi.fn();
const onAuthStateChangeMock = vi.fn();
const getSessionMock = vi.fn();
const adminSignOutMock = vi.fn();
const getUserMock = vi.fn();
const useClientWorkspaceDataMock = vi.fn();
const useWarmClientWorkspaceNavigationMock = vi.fn();
let authStateChangeCallbacks: Array<(event: string, session: Session | null) => void> = [];

function deferredPromise<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

vi.mock("@/features/quotes/api/session-access", () => ({
  fetchAppSessionData: () => fetchAppSessionDataMock(),
  createSelfServiceOrganization: (...args: unknown[]) => createSelfServiceOrganizationMock(...args),
  resendSignupConfirmation: vi.fn(),
}));

vi.mock("@/features/quotes/api/archive-api", () => ({
  archiveJob: vi.fn(),
  deleteArchivedJobs: vi.fn(),
  isArchivedDeleteCapabilityError: vi.fn(() => false),
  unarchiveJob: vi.fn(),
}));

vi.mock("@/features/quotes/api/compatibility-api", () => ({
  checkClientIntakeCompatibility: vi.fn(async () => "available"),
}));

vi.mock("@/features/quotes/api/workspace-access", () => ({
  fetchClientQuoteWorkspaceByJobIds: (...args: unknown[]) => fetchClientQuoteWorkspaceMock(...args),
}));

vi.mock("@/features/quotes/api/jobs-api", () => ({
  createClientDraft: vi.fn(),
}));

vi.mock("@/features/quotes/api/projects-api", () => ({
  archiveProject: vi.fn(),
  assignJobToProject: vi.fn(),
  createProject: vi.fn(),
  dissolveProject: vi.fn(),
  pinJob: vi.fn(),
  pinProject: vi.fn(),
  removeJobFromProject: vi.fn(),
  unarchiveProject: vi.fn(),
  unpinJob: vi.fn(),
  unpinProject: vi.fn(),
  updateProject: vi.fn(),
}));

vi.mock("@/features/quotes/api/shared/schema-runtime", () => ({
  isProjectCollaborationSchemaUnavailable: vi.fn(() => false),
}));

vi.mock("@/features/quotes/api/uploads-api", () => ({
  createJobsFromUploadFiles: (...args: unknown[]) => createJobsFromUploadFilesMock(...args),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: (...args: unknown[]) => getSessionMock(...args),
      getUser: (...args: unknown[]) => getUserMock(...args),
      onAuthStateChange: (...args: unknown[]) => onAuthStateChangeMock(...args),
      admin: {
        signOut: (...args: unknown[]) => adminSignOutMock(...args),
      },
    },
  },
}));

vi.mock("@/features/quotes/archive-undo", () => ({
  useArchiveUndo: () => vi.fn(),
}));

vi.mock("@/features/quotes/client-presentation", () => ({
  getClientItemPresentation: vi.fn(() => ({ title: "Mock Part" })),
}));

vi.mock("@/features/quotes/client-workspace", () => ({
  PROJECT_STORAGE_PREFIX: "test-project-storage",
  buildSidebarProjectIdsByJobId: vi.fn(() => new Map()),
  buildSidebarProjects: vi.fn(() => ({ remoteProjects: [], sidebarProjects: [] })),
  resolveWorkspaceProjectIdsForJob: vi.fn(() => []),
}));

vi.mock("@/features/quotes/archive-delete-errors", () => ({
  logArchivedDeleteFailure: vi.fn(),
  toArchivedDeleteError: vi.fn((error: Error) => error),
  withArchivedDeleteReporting: vi.fn((error: Error) => error),
}));

vi.mock("@/features/quotes/use-client-workspace-data", () => ({
  invalidateClientWorkspaceQueries: (...args: unknown[]) => invalidateClientWorkspaceQueriesMock(...args),
  useClientWorkspaceData: (...args: unknown[]) => useClientWorkspaceDataMock(...args),
  useWarmClientWorkspaceNavigation: (...args: unknown[]) => useWarmClientWorkspaceNavigationMock(...args),
}));

function createWorkspaceDataResult() {
  return {
    accessibleJobs: [],
    accessibleProjectsQuery: { data: [], isLoading: false },
    accessibleJobsQuery: { data: [], isLoading: false },
    accessibleJobIds: [],
    accessibleJobsById: new Map(),
    partSummariesQuery: { data: [], isLoading: false },
    projectJobMembershipsQuery: { data: [], isLoading: false },
    sidebarPinsQuery: { data: { projectIds: [], jobIds: [] }, isLoading: false },
    archivedProjectsQuery: { data: [], isLoading: false },
    archivedJobsQuery: { data: [], isLoading: false },
    summariesByJobId: new Map(),
  };
}

vi.mock("@/features/quotes/workspace-navigation", () => ({
  WORKSPACE_SHARED_STALE_TIME_MS: 30_000,
  stableJobIds: (ids: string[]) => [...new Set(ids)].sort((left, right) => left.localeCompare(right)),
  workspaceQueryKeys: { clientQuoteWorkspace: (ids: string[], scope: string) => ["client-quote-workspace", scope, ids] },
  createWorkspaceAccessScope: ({
    userId,
    organizationId,
    role,
  }: {
    userId?: string | null;
    organizationId?: string | null;
    role?: string | null;
  }) => JSON.stringify([userId ?? null, organizationId ?? null, role ?? null]),
  prefetchPartPage: vi.fn(),
  prefetchProjectPage: vi.fn(),
}));

vi.mock("@/features/quotes/request-intake", () => ({
  parseRequestIntake: vi.fn(() => ({
    requestedQuoteQuantities: [],
    requestedByDate: null,
  })),
}));

vi.mock("@/features/quotes/upload-groups", () => ({
  buildProjectNameFromLabels: vi.fn(() => "Recovered Project"),
}));

function createSessionData(input: {
  memberships?: AppSessionData["memberships"];
  authState?: AppSessionData["authState"];
  isVerifiedAuth?: boolean;
  isPlatformAdmin?: boolean;
  membershipError?: string;
}): AppSessionData {
  return {
    user: {
      id: "user-1",
      email: "client@example.com",
    } as AppSessionData["user"],
    memberships: input.memberships ?? [],
    isVerifiedAuth: input.isVerifiedAuth ?? true,
    isPlatformAdmin: input.isPlatformAdmin ?? false,
    authState: input.authState ?? "authenticated",
    membershipError: input.membershipError,
  };
}

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
      mutations: {
        retry: false,
      },
    },
  });

  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/"]}>{children}</MemoryRouter>
      </QueryClientProvider>
    );
  };
}

function emitSignedInAuthEvent() {
  act(() => {
    authStateChangeCallbacks.forEach((callback) =>
      callback("SIGNED_IN", {
        access_token: "token-1",
        refresh_token: "refresh-token-1",
        expires_in: 3600,
        token_type: "bearer",
        user: {
          id: "user-1",
          email: "client@example.com",
          email_confirmed_at: "2026-03-11T00:00:00.000Z",
          app_metadata: {},
          user_metadata: {},
          aud: "authenticated",
          created_at: "2026-03-11T00:00:00.000Z",
        },
      } as Session),
    );
  });
}


function syntheticCadFile(name: string, contents: string): File {
  const file = new File([contents], name);
  const bytes = new TextEncoder().encode(contents);
  Object.defineProperty(file, "slice", { value: (start: number, end: number) => ({
    text: async () => contents.slice(start, end),
    arrayBuffer: async () => bytes.slice(start, end).buffer,
  }) });
  return file;
}

describe("useClientHomeController membership recovery", () => {
  beforeEach(() => {
    authStateChangeCallbacks = [];
    fetchClientQuoteWorkspaceMock.mockResolvedValue([]);
    useClientWorkspaceDataMock.mockImplementation(() => createWorkspaceDataResult());
    useWarmClientWorkspaceNavigationMock.mockImplementation(() => undefined);
    getSessionMock.mockResolvedValue({
      data: {
        session: {
          access_token: "token-1",
          refresh_token: "refresh-token-1",
          expires_in: 3600,
          token_type: "bearer",
          user: {
            id: "user-1",
            email: "client@example.com",
            app_metadata: {},
            user_metadata: {},
            aud: "authenticated",
            created_at: "2026-03-11T00:00:00.000Z",
          },
        },
      },
      error: null,
    });
    getUserMock.mockResolvedValue({
      data: {
        user: {
          id: "user-1",
          email: "client@example.com",
          app_metadata: {},
          user_metadata: {},
          aud: "authenticated",
          created_at: "2026-03-11T00:00:00.000Z",
        },
      },
      error: null,
    });
    onAuthStateChangeMock.mockImplementation((callback: (event: string, session: Session | null) => void) => {
      authStateChangeCallbacks.push(callback);

      return {
        data: {
          subscription: {
            unsubscribe: vi.fn(),
          },
        },
      };
    });
    createJobsFromUploadFilesMock.mockResolvedValue({
      projectId: null,
      jobIds: ["job-1"],
    });
    invalidateClientWorkspaceQueriesMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["1", "assembly.zip", "PK\u0003\u0004zip", "packgo_zip"],
    ["1", "assembly.step", "DATA;#1=PRODUCT();#2=PRODUCT();#3=NEXT_ASSEMBLY_USAGE_OCCURRENCE();ENDSEC;", "step_assembly"],
    ["1", "part.step", "DATA;#1=PRODUCT();ENDSEC;", null],
    ["0", "assembly.zip", "PK\u0003\u0004zip", null],
  ] as const)("classifies home composer raw file with flag %s: %s", async (flag, name, content, kind) => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", flag);
    const membership = { id: "membership-1", role: "client" as const, organizationId: "org-1", organizationName: "Client Org", organizationSlug: "client-org" };
    fetchAppSessionDataMock.mockResolvedValue(createSessionData({ memberships: [membership] }));
    const { result, unmount } = renderHook(() => useClientHomeController(), { wrapper: createWrapper() });
    emitSignedInAuthEvent();
    await waitFor(() => expect(result.current.workspaceReadiness.status).toBe("ready"));
    const file = syntheticCadFile(name, content);
    await act(async () => result.current.handleComposerSubmit({ prompt: "", files: [file], clear: vi.fn() }));
    expect(createJobsFromUploadFilesMock).toHaveBeenCalledWith(expect.objectContaining({
      files: kind ? [] : [file], cadPackages: kind ? [{ file, kind }] : [],
    }));
    unmount();
    vi.unstubAllEnvs();
  });

  it("loads package selection data for published jobs", async () => {
    const item = createClientQuoteWorkspaceItemFixture();
    item.job.status = "published";
    const workspace = createWorkspaceDataResult();
    useClientWorkspaceDataMock.mockReturnValue({
      ...workspace,
      accessibleJobs: [item.job, { ...item.job, id: "quoting-job", status: "quoting" }],
    });
    fetchAppSessionDataMock.mockResolvedValue(createSessionData({}));
    fetchClientQuoteWorkspaceMock.mockResolvedValue([item]);
    const { result, unmount } = renderHook(() => useClientHomeController({ loadPublishedWorkspace: true }), { wrapper: createWrapper() });
    emitSignedInAuthEvent();
    await waitFor(() => expect(result.current.workspaceItemsByJobId.get(item.job.id)).toEqual(item));
    expect(fetchClientQuoteWorkspaceMock).toHaveBeenCalledWith([item.job.id]);
    unmount();
  });

  it.each([undefined, false])("does not load published workspace when opt-in is %s", async (loadPublishedWorkspace) => {
    const item = createClientQuoteWorkspaceItemFixture();
    item.job.status = "published";
    useClientWorkspaceDataMock.mockReturnValue({
      ...createWorkspaceDataResult(), accessibleJobs: [item.job],
    });
    fetchAppSessionDataMock.mockResolvedValue(createSessionData({}));
    const { result, unmount } = renderHook(
      () => useClientHomeController(loadPublishedWorkspace === undefined ? undefined : { loadPublishedWorkspace }),
      { wrapper: createWrapper() },
    );
    emitSignedInAuthEvent();
    await waitFor(() => expect(result.current.user).toBeTruthy());
    expect(fetchClientQuoteWorkspaceMock).not.toHaveBeenCalled();
    unmount();
  });

  // OVD-1033 P2-11: the parts list prefetches on row hover, so it opts out of eager warming.
  it("keeps eager navigation warming off when a page opts out", async () => {
    const membership = {
      id: "membership-1",
      role: "client" as const,
      organizationId: "org-1",
      organizationName: "Client Org",
      organizationSlug: "client-org",
    };
    fetchAppSessionDataMock.mockResolvedValue(createSessionData({ memberships: [membership] }));

    const optedIn = renderHook(() => useClientHomeController(), { wrapper: createWrapper() });
    emitSignedInAuthEvent();
    await waitFor(() =>
      expect(useWarmClientWorkspaceNavigationMock).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true })),
    );
    optedIn.unmount();
    useWarmClientWorkspaceNavigationMock.mockClear();

    const optedOut = renderHook(() => useClientHomeController({ warmWorkspaceNavigation: false }), {
      wrapper: createWrapper(),
    });
    emitSignedInAuthEvent();
    await waitFor(() => expect(optedOut.result.current.activeMembership?.organizationId).toBe("org-1"));

    expect(useWarmClientWorkspaceNavigationMock).toHaveBeenCalled();
    expect(useWarmClientWorkspaceNavigationMock).not.toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
    optedOut.unmount();
  });

  // OVD-1033 P2-11: new callback or array identities on every render re-armed the warm timer.
  it("passes stable warm-navigation inputs across re-renders", async () => {
    const workspace = { ...createWorkspaceDataResult(), sidebarPinsQuery: { data: undefined, isLoading: true } };
    useClientWorkspaceDataMock.mockReturnValue(workspace);
    fetchAppSessionDataMock.mockResolvedValue(createSessionData({}));

    const { result, rerender, unmount } = renderHook(() => useClientHomeController(), { wrapper: createWrapper() });
    emitSignedInAuthEvent();
    await waitFor(() => expect(result.current.user).toBeTruthy());
    const before = useWarmClientWorkspaceNavigationMock.mock.lastCall?.[0];
    rerender();
    const after = useWarmClientWorkspaceNavigationMock.mock.lastCall?.[0];

    expect(after).not.toBe(before);
    expect(after.resolveProjectIdsForJob).toBe(before.resolveProjectIdsForJob);
    expect(after.pinnedJobIds).toBe(before.pinnedJobIds);
    expect(after.pinnedProjectIds).toBe(before.pinnedProjectIds);
    unmount();
  });

  it("allows uploads after delayed membership recovery for an existing user", async () => {
    const recoveredSession = createSessionData({
      memberships: [
        {
          id: "membership-1",
          role: "client",
          organizationId: "org-1",
          organizationName: "Client Org",
          organizationSlug: "client-org",
        },
      ],
    });
    const empty = createSessionData({ memberships: [] });
    const recovery = deferredPromise<AppSessionData>();
    const readRecovery = vi.fn(() => recovery.promise);
    getSessionMock.mockResolvedValue({ data: { session: null }, error: null });
    fetchAppSessionDataMock.mockResolvedValueOnce({
      user: null, memberships: [], isVerifiedAuth: false, authState: "anonymous",
    }).mockResolvedValue(empty);
    createSelfServiceOrganizationMock.mockImplementationOnce(async () => {
      // The bootstrap error invalidates the session once. Leave that read empty
      // so the controller enters its recovery loop, then hold the next read.
      fetchAppSessionDataMock.mockResolvedValueOnce(empty).mockImplementation(readRecovery);
      throw new Error("Your account already has an organization membership.");
    });

    const { result, unmount } = renderHook(() => useClientHomeController(), {
      wrapper: createWrapper(),
    });
    await waitFor(() => {
      expect(result.current.user).toBeNull();
      expect(result.current.isAuthInitializing).toBe(false);
    });
    getSessionMock.mockResolvedValue({ data: { session: {
      user: { ...recoveredSession.user, email_confirmed_at: "2026-03-11T00:00:00.000Z" },
    } }, error: null });
    emitSignedInAuthEvent();

    await waitFor(() => expect(readRecovery).toHaveBeenCalled());
    expect(result.current.workspaceReadiness.status).toBe("provisioning");
    const uploadState: { status: string; organizationId?: string }[] = [];
    createJobsFromUploadFilesMock.mockImplementationOnce(async () => {
      uploadState.push({
        status: result.current.workspaceReadiness.status,
        organizationId: result.current.activeMembership?.organizationId,
      });
      return { projectId: null, jobIds: ["job-1"] };
    });
    const file = new File(["solid"], "part.step");
    const clear = vi.fn();
    const submitPromise = result.current.handleComposerSubmit({
      prompt: "Upload these parts",
      files: [file],
      clear,
    });
    await act(async () => { await Promise.resolve(); });
    expect(createJobsFromUploadFilesMock).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();

    await act(async () => recovery.resolve(recoveredSession));
    await waitFor(() => expect(result.current.workspaceReadiness.status).toBe("ready"));
    await submitPromise;
    expect(result.current.activeMembership?.organizationId).toBe("org-1");
    expect(createSelfServiceOrganizationMock).toHaveBeenCalledTimes(1);
    expect(createJobsFromUploadFilesMock).toHaveBeenCalledTimes(1);
    expect(uploadState).toEqual([{ status: "ready", organizationId: "org-1" }]);
    expect(createJobsFromUploadFilesMock).toHaveBeenCalledWith(expect.objectContaining({ files: [file] }));
    expect(clear).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("bootstraps a clean verified zero-membership session exactly once", async () => {
    const emptySession = createSessionData({
      memberships: [],
    });
    const bootstrappedSession = createSessionData({
      memberships: [
        {
          id: "membership-1",
          role: "client",
          organizationId: "org-1",
          organizationName: "Client Org",
          organizationSlug: "client-org",
        },
      ],
    });
    const sessionResponses = [
      {
        user: null,
        memberships: [],
        isVerifiedAuth: false,
        authState: "anonymous" as const,
      },
      emptySession,
      bootstrappedSession,
    ];

    fetchAppSessionDataMock.mockImplementation(async () => {
      return sessionResponses.shift() ?? bootstrappedSession;
    });
    createSelfServiceOrganizationMock.mockResolvedValueOnce("org-1");

    const { result, unmount } = renderHook(() => useClientHomeController(), {
      wrapper: createWrapper(),
    });

    emitSignedInAuthEvent();

    await waitFor(() => {
      expect(result.current.user?.id).toBe("user-1");
      expect(result.current.isAuthInitializing).toBe(false);
    });

    await waitFor(() => {
      expect(createSelfServiceOrganizationMock).toHaveBeenCalledTimes(1);
    });

    expect(createSelfServiceOrganizationMock).toHaveBeenCalledWith("Client");
    expect(fetchAppSessionDataMock).toHaveBeenCalledTimes(3);
    unmount();
  });

  it("blocks bootstrap solely on unresolved memberships after auth initialization", async () => {
    fetchAppSessionDataMock.mockResolvedValue({ ...createSessionData({}), membershipsResolved: false });
    const { result, unmount } = renderHook(() => useClientHomeController(), { wrapper: createWrapper() });
    emitSignedInAuthEvent();
    await waitFor(() => expect(result.current.isVerifiedAuth).toBe(true));
    await waitFor(() => expect(result.current.isAuthInitializing).toBe(false));
    expect(result.current.workspaceReadiness.status).toBe("loading");
    expect(createSelfServiceOrganizationMock).not.toHaveBeenCalled();
    unmount();
  });

  it("does not bootstrap when the session is not yet stable", async () => {
    fetchAppSessionDataMock.mockResolvedValue(
      createSessionData({
        memberships: [],
        authState: "session_error",
      }),
    );

    const { unmount } = renderHook(() => useClientHomeController(), {
      wrapper: createWrapper(),
    });

    emitSignedInAuthEvent();

    await waitFor(() => {
      expect(fetchAppSessionDataMock).toHaveBeenCalled();
    });

    expect(createSelfServiceOrganizationMock).not.toHaveBeenCalled();
    unmount();
  });

  it.each(["existing-org", "platform-admin", "new-user"] as const)(
    "waits for resolved memberships after anonymous sign-in for %s",
    async (account) => {
      getSessionMock.mockResolvedValue({ data: { session: null }, error: null });
      const deferredSession = deferredPromise<AppSessionData>();
      const membership = {
        id: "membership-1", role: "client" as const, organizationId: "org-1",
        organizationName: "Client Org", organizationSlug: "client-org",
      };
      const resolvedSession = createSessionData({
        memberships: account === "existing-org" ? [membership] : [],
        isPlatformAdmin: account === "platform-admin",
      });
      fetchAppSessionDataMock.mockResolvedValueOnce({
        user: null, memberships: [], isVerifiedAuth: false, authState: "anonymous",
      }).mockReturnValueOnce(deferredSession.promise).mockResolvedValue(resolvedSession);
      createSelfServiceOrganizationMock.mockResolvedValue({ outcome: "created" });
      const statuses: string[] = [];
      const { result, unmount } = renderHook(() => {
        const controller = useClientHomeController();
        statuses.push(controller.workspaceReadiness.status);
        return controller;
      }, { wrapper: createWrapper() });
      await waitFor(() => {
        expect(result.current.user).toBeNull();
        expect(result.current.isAuthInitializing).toBe(false);
      });
      getSessionMock.mockResolvedValue({ data: { session: {
        user: { ...resolvedSession.user, email_confirmed_at: "2026-03-11T00:00:00.000Z" },
      } }, error: null });
      emitSignedInAuthEvent();
      await waitFor(() => {
        expect(result.current.user?.id).toBe("user-1");
        expect(fetchAppSessionDataMock).toHaveBeenCalledTimes(2);
      });
      expect(createSelfServiceOrganizationMock).not.toHaveBeenCalled();
      expect(result.current.workspaceReadiness.status).toBe("loading");
      await act(async () => deferredSession.resolve(resolvedSession));
      if (account === "existing-org") {
        await waitFor(() => expect(result.current.activeMembership?.organizationId).toBe("org-1"));
        expect(statuses).not.toContain("provisioning");
      } else if (account === "platform-admin") {
        await waitFor(() => expect(result.current.isPlatformAdmin).toBe(true));
      } else {
        await waitFor(() => expect(createSelfServiceOrganizationMock).toHaveBeenCalledTimes(1));
      }
      if (account !== "new-user") expect(createSelfServiceOrganizationMock).not.toHaveBeenCalled();
      unmount();
    },
  );

  it("does not bootstrap when membership resolution is degraded", async () => {
    fetchAppSessionDataMock.mockResolvedValue(
      createSessionData({
        memberships: [],
        membershipError: "temporary membership lookup failure",
      }),
    );

    const { unmount } = renderHook(() => useClientHomeController(), {
      wrapper: createWrapper(),
    });

    emitSignedInAuthEvent();

    await waitFor(() => {
      expect(fetchAppSessionDataMock).toHaveBeenCalled();
    });

    expect(createSelfServiceOrganizationMock).not.toHaveBeenCalled();
    unmount();
  });

  it("does not bootstrap a zero-membership platform admin", async () => {
    fetchAppSessionDataMock.mockResolvedValue(
      createSessionData({
        memberships: [],
        isPlatformAdmin: true,
      }),
    );

    const { unmount } = renderHook(() => useClientHomeController(), {
      wrapper: createWrapper(),
    });

    emitSignedInAuthEvent();

    await waitFor(() => {
      expect(fetchAppSessionDataMock).toHaveBeenCalled();
    });

    expect(createSelfServiceOrganizationMock).not.toHaveBeenCalled();
    unmount();
  });

  it("fails fast with a precise error when membership recovery exhausts", async () => {
    const sessionResponses = [
      {
        user: null,
        memberships: [],
        isVerifiedAuth: false,
        authState: "anonymous" as const,
      },
      createSessionData({ memberships: [] }),
    ];
    fetchAppSessionDataMock.mockImplementation(async () => {
      return sessionResponses.shift() ?? createSessionData({ memberships: [] });
    });
    createSelfServiceOrganizationMock.mockRejectedValueOnce(
      new Error("Your account already has an organization membership."),
    );

    const { result, unmount } = renderHook(() => useClientHomeController(), {
      wrapper: createWrapper(),
    });

    emitSignedInAuthEvent();

    await waitFor(() => {
      expect(["provisioning", "provisioning_failed"]).toContain(result.current.workspaceReadiness.status);
    });

    const submitPromise = result.current.handleComposerSubmit({
      prompt: "Upload these parts",
      files: [new File(["solid"], "part.step")],
      clear: vi.fn(),
    });

    await expect(submitPromise).rejects.toMatchObject({
      message: MISSING_WORKSPACE_MEMBERSHIP_ERROR_MESSAGE,
    });
    await waitFor(() => {
      expect(result.current.workspaceReadiness.status).toBe("provisioning_failed");
    });
    expect(createJobsFromUploadFilesMock).not.toHaveBeenCalled();
    unmount();
  }, 10_000);

  it("keeps workspace queries enabled while a signed-in session is retried through session_error", async () => {
    const localSession = createSessionData({
      memberships: [
        {
          id: "membership-1",
          role: "client",
          organizationId: "org-1",
          organizationName: "Client Org",
          organizationSlug: "client-org",
        },
      ],
    });

    fetchAppSessionDataMock
      .mockResolvedValueOnce({
        user: null,
        memberships: [],
        isVerifiedAuth: false,
        authState: "anonymous",
      })
      .mockResolvedValueOnce({
        user: null,
        memberships: [],
        isVerifiedAuth: false,
        authState: "session_error",
      })
      .mockResolvedValueOnce(localSession);

    const { unmount } = renderHook(() => useClientHomeController(), {
      wrapper: createWrapper(),
    });

    emitSignedInAuthEvent();

    await waitFor(() => {
      expect(useClientWorkspaceDataMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          accessScope: JSON.stringify(["user-1", "org-1", "client"]),
          enabled: true,
        }),
      );
    });

    expect(useWarmClientWorkspaceNavigationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: false,
      }),
    );

    await waitFor(() => {
      expect(useWarmClientWorkspaceNavigationMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          enabled: true,
        }),
      );
    });

    unmount();
  });

  // OVD-992: a need-by date typed in the prompt is a display filter only. The draft created without
  // files must not carry it, because the approved requirement copies it and every controlled
  // dispatch denies the request. The real parser runs here (the module is mocked for the other
  // tests), so each prompt below really yields a date for the call site to drop.
  describe("prompt without files (OVD-992)", () => {
    const FIXED_NOW = new Date("2026-10-19T12:00:00.000Z");
    const readyMembership = createSessionData({
      memberships: [
        { id: "m-need-by", role: "client", organizationId: "org-9", organizationName: "Acme", organizationSlug: "acme" },
      ],
    });

    // [label, prompt, quantities the call site must keep]
    const PROMPTS_WITH_A_DATE: Array<[string, string, number[]]> = [
      ["relative weekday", "Please quote 25 of these, need by next Friday", [25]],
      ["slash date", "Need 50 of these, needed by 11/20", [50]],
      ["month name", "Quote qty 10/50/100, deliver by Dec 5", [10, 50, 100]],
    ];

    it.each(PROMPTS_WITH_A_DATE)("does not save a %s need-by date but keeps the quantities", async (_label, prompt, quantities) => {
      const actualIntake = await vi.importActual<typeof import("@/features/quotes/request-intake")>(
        "@/features/quotes/request-intake",
      );
      // The real parser reads a date from every prompt above, so the call site is what drops it.
      expect(actualIntake.parseRequestIntake(prompt, FIXED_NOW).requestedByDate).toMatch(/^2026-\d\d-\d\d$/);
      vi.mocked(parseRequestIntake).mockImplementationOnce((value) =>
        actualIntake.parseRequestIntake(value, FIXED_NOW),
      );
      fetchAppSessionDataMock.mockResolvedValue(readyMembership);
      vi.mocked(createClientDraft).mockResolvedValue("job-9");

      const { result, unmount } = renderHook(() => useClientHomeController(), {
        wrapper: createWrapper(),
      });
      emitSignedInAuthEvent();
      await waitFor(() => {
        expect(result.current.workspaceReadiness.status).toBe("ready");
      });

      await act(async () => {
        await result.current.handleComposerSubmit({ prompt, files: [], clear: vi.fn() });
      });

      expect(createClientDraft).toHaveBeenCalledTimes(1);
      const draft = vi.mocked(createClientDraft).mock.calls[0]?.[0];
      expect(draft).toEqual({
        title: prompt,
        description: prompt,
        tags: [],
        requestedQuoteQuantities: quantities,
      });
      expect(draft?.requestedByDate ?? null).toBeNull();
      unmount();
    });
  });
});
