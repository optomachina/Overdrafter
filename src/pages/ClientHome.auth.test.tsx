import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Session } from "@supabase/supabase-js";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSessionData } from "@/features/quotes/types";
import {
  resetStartupAuthBootstrapForTests,
  STARTUP_AUTH_TIMEOUT_MS,
} from "@/features/quotes/api/shared/startup-auth";
import { getSupabaseAuthStorageKey } from "@/hooks/use-app-session";
import ClientHome from "./ClientHome";

const guestLandingHeading = /^cad in\s+parts out$/i;

vi.mock("@/components/quotes/ClientQuoteComparisonChart", () => ({
  ClientQuoteComparisonChart: () => <div data-testid="anonymous-quote-chart" />,
}));

const fetchAppSessionDataMock = vi.fn<() => Promise<AppSessionData>>();
const requestPasswordResetMock = vi.fn();
const resendSignupConfirmationMock = vi.fn();
const updateCurrentUserPasswordMock = vi.fn();
const signInWithPasswordMock = vi.fn();
const signUpMock = vi.fn();
const authGetUserMock = vi.fn();
const authGetSessionMock = vi.fn();
const signOutMock = vi.fn();
const navigateMock = vi.fn();
const checkClientIntakeCompatibilityMock = vi.fn();
const getClientIntakeCompatibilityMessageMock = vi.fn();
const openFilePickerMock = vi.fn();
let authStateChangeCallbacks: Array<(event: string, session: Session | null) => void> = [];

vi.mock("@/features/quotes/api", () => ({
  checkClientIntakeCompatibility: (...args: unknown[]) => checkClientIntakeCompatibilityMock(...args),
  fetchAppSessionData: () => fetchAppSessionDataMock(),
  getClientIntakeCompatibilityMessage: (...args: unknown[]) => getClientIntakeCompatibilityMessageMock(...args),
  requestPasswordReset: (...args: unknown[]) => requestPasswordResetMock(...args),
  resendSignupConfirmation: (...args: unknown[]) => resendSignupConfirmationMock(...args),
  updateCurrentUserPassword: (...args: unknown[]) => updateCurrentUserPasswordMock(...args),
}));
vi.mock("@/features/quotes/api/compatibility-api", () => ({
  checkClientIntakeCompatibility: (...args: unknown[]) => checkClientIntakeCompatibilityMock(...args),
  getClientIntakeCompatibilityMessage: (...args: unknown[]) => getClientIntakeCompatibilityMessageMock(...args),
}));
vi.mock("@/features/quotes/api/session-access", () => ({
  fetchAppSessionData: () => fetchAppSessionDataMock(),
  requestPasswordReset: (...args: unknown[]) => requestPasswordResetMock(...args),
  resendSignupConfirmation: (...args: unknown[]) => resendSignupConfirmationMock(...args),
  updateCurrentUserPassword: (...args: unknown[]) => updateCurrentUserPasswordMock(...args),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      onAuthStateChange: (callback: (event: string, session: Session | null) => void) => {
        authStateChangeCallbacks.push(callback);

        return {
          data: {
            subscription: {
              unsubscribe: vi.fn(),
            },
          },
        };
      },
      signInWithPassword: (...args: unknown[]) => signInWithPasswordMock(...args),
      signUp: (...args: unknown[]) => signUpMock(...args),
      getSession: (...args: unknown[]) => authGetSessionMock(...args),
      getUser: (...args: unknown[]) => authGetUserMock(...args),
      signOut: (...args: unknown[]) => signOutMock(...args),
    },
  },
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();

  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

vi.mock("@/components/workspace/ClientWorkspaceShell", () => ({
  ClientWorkspaceShell: ({
    showSidebar = true,
    topRightContent,
    sidebarContent,
    sidebarFooter,
    children,
  }: {
    showSidebar?: boolean;
    topRightContent?: React.ReactNode;
    sidebarContent?: React.ReactNode;
    sidebarFooter?: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <div>
      <div data-testid="top-right">{topRightContent}</div>
      {showSidebar ? <div data-testid="sidebar">{sidebarContent}</div> : null}
      <div data-testid="content">{children}</div>
      {showSidebar ? <div data-testid="sidebar-footer">{sidebarFooter}</div> : null}
    </div>
  ),
}));

vi.mock("@/components/chat/PromptComposer", () => ({
  PromptComposer: React.forwardRef(function PromptComposerMock(
    _props: Record<string, unknown>,
    _ref: React.ForwardedRef<{ focus: () => void }>,
  ) {
    return <div>Prompt composer</div>;
  }),
}));

vi.mock("@/components/chat/SearchPartsDialog", () => ({
  SearchPartsDialog: () => null,
}));

vi.mock("@/components/quote-intelligence/QuoteIntelligenceShell", () => ({
  QuoteIntelligenceShell: ({
    children,
    uploadSlot,
    accountSlot,
  }: {
    children?: React.ReactNode;
    uploadSlot?: React.ReactNode;
    accountSlot?: React.ReactNode;
  }) => (
    <div>
      <div data-testid="shared-sidebar-slots">{uploadSlot}{accountSlot}</div>
      <div>{children}</div>
    </div>
  ),
}));

vi.mock("@/components/chat/WorkspaceAccountMenu", () => ({
  WorkspaceAccountMenu: ({ onSignOut }: { onSignOut: () => Promise<void> | void }) => (
    <div>
      <div>Account menu</div>
      <button type="button" onClick={() => void onSignOut()}>
        Log out
      </button>
    </div>
  ),
}));

vi.mock("@/components/chat/GuestSidebarCta", () => ({
  GuestSidebarCta: ({ onLogIn }: { onLogIn: () => void }) => (
    <button type="button" onClick={onLogIn}>
      Log in
    </button>
  ),
}));

vi.mock("@/features/quotes/use-client-home-controller", async () => {
  const ReactModule = await import("react");
  const { useAppSession } = await import("@/hooks/use-app-session");

  return {
    useClientHomeController: () => {
      const session = useAppSession();
      const [isAuthDialogOpen, setIsAuthDialogOpen] = ReactModule.useState(false);
      const [authDialogMode, setAuthDialogMode] = ReactModule.useState<"sign-in" | "sign-up">("sign-in");
      const [isSearchOpen, setIsSearchOpen] = ReactModule.useState(false);
      const inputRef = ReactModule.useRef<HTMLInputElement>(null);

      return {
        activeMembership: session.activeMembership,
        archivedJobsQuery: { data: [], isLoading: false },
        archivedProjectsQuery: { data: [], isLoading: false },
        authDialogMode,
        composerRef: ReactModule.createRef(),
        handleAssignPartToProject: vi.fn(),
        handleArchivePart: vi.fn(),
        handleArchiveProject: vi.fn(),
        handleComposerSubmit: vi.fn(),
        handleCreateProjectFromSelection: vi.fn(),
        handleDeleteArchivedParts: vi.fn(),
        handleDissolveProject: vi.fn(),
        handlePinPart: vi.fn(),
        handlePinProject: vi.fn(),
        handleRemovePartFromProject: vi.fn(),
        handleRenameProject: vi.fn(),
        handleUnarchivePart: vi.fn(),
        handleUnpinPart: vi.fn(),
        handleUnpinProject: vi.fn(),
        isAuthDialogOpen,
        isAuthInitializing: session.isAuthInitializing,
        isSearchOpen,
        navigate: navigateMock,
        newJobFilePicker: {
          accept: "",
          handleFileInputChange: vi.fn(),
          inputRef,
          openFilePicker: openFilePickerMock,
        },
        openAuth: (mode: "signin" | "signup") => {
          setAuthDialogMode(mode === "signup" ? "sign-up" : "sign-in");
          setIsAuthDialogOpen(true);
        },
        prefetchPart: vi.fn(),
        prefetchProject: vi.fn(),
        projectCollaborationUnavailable: false,
        resolveSidebarProjectIdsForJob: vi.fn(() => []),
        setIsAuthDialogOpen,
        setIsSearchOpen,
        sidebarPinsQuery: { data: { projectIds: [], jobIds: [] } },
        sidebarProjects: [],
        signOut: session.signOut,
        summariesByJobId: new Map(),
        user: session.user,
        accessibleJobs: [],
        accessibleJobsQuery: { data: [], isLoading: false },
      };
    },
  };
});

function deferredPromise<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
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

function renderClientHome() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/"]}>
        <ClientHome />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function createSupabaseSession(email: string): Session {
  return {
    access_token: `token:${email}`,
    refresh_token: `refresh:${email}`,
    expires_in: 3600,
    token_type: "bearer",
    user: {
      id: "user-1",
      email,
      app_metadata: {},
      user_metadata: {},
      aud: "authenticated",
      created_at: "2026-03-11T00:00:00.000Z",
    },
  } as Session;
}

function createAuthenticatedSession(email: string): AppSessionData {
  return {
    user: {
      id: "user-1",
      email,
    } as AppSessionData["user"],
    memberships: [
      {
        id: "membership-1",
        role: "client",
        organizationId: "org-1",
        organizationName: "Client Org",
        organizationSlug: "client-org",
      },
    ],
    isVerifiedAuth: true,
    authState: "authenticated",
  };
}

async function submitPasswordLogin(email: string, password = "Overdrafter123!") {
  fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));

  expect(screen.getByText("Log in to OverDrafter")).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: email },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: password },
  });
  const dialog = screen.getByRole("dialog");
  const submitButton = within(dialog)
    .getAllByRole("button", { name: /^log in$/i })
    .find((element) => element.getAttribute("type") === "submit");

  expect(submitButton).toBeTruthy();
  fireEvent.click(submitButton!);
}

function expectGuestLandingVisible() {
  expect(screen.getByRole("heading", { name: guestLandingHeading })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Multiple quotes. One obvious tradeoff." })).toBeInTheDocument();
  expect(screen.getByTestId("anonymous-quote-chart")).toBeInTheDocument();
  expect(screen.getByText("How it works")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Drop your part package." })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Specs pulled from your drawing." })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Start with useful supplier direction." })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Compare and choose the best fit." })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^create account$/i })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^get started free$/i })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^sign in$/i })).toBeInTheDocument();
  expect(screen.queryByTestId("sidebar")).not.toBeInTheDocument();
  expect(screen.queryByTestId("sidebar-footer")).not.toBeInTheDocument();
}

describe("ClientHome auth flow", () => {
  let storageMock: ReturnType<typeof createStorageMock>;

  beforeEach(() => {
    authStateChangeCallbacks = [];
    navigateMock.mockReset();
    checkClientIntakeCompatibilityMock.mockResolvedValue("available");
    getClientIntakeCompatibilityMessageMock.mockReturnValue("compatibility ok");
    signUpMock.mockResolvedValue({ data: { session: null }, error: null });
    authGetSessionMock.mockResolvedValue({ data: { session: null }, error: null });
    authGetUserMock.mockResolvedValue({ data: { user: null }, error: null });
    signOutMock.mockResolvedValue({ error: null });
    requestPasswordResetMock.mockResolvedValue(undefined);
    resendSignupConfirmationMock.mockResolvedValue(undefined);
    updateCurrentUserPasswordMock.mockResolvedValue(undefined);
    openFilePickerMock.mockReset();
    storageMock = createStorageMock();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: storageMock,
    });
    resetStartupAuthBootstrapForTests();
  });

  afterEach(() => {
    storageMock.clear();
    resetStartupAuthBootstrapForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("shows auth bootstrap screen while a restorable session is still initializing", async () => {
    const pendingSession = deferredPromise<{ data: { session: null }; error: null }>();
    window.localStorage.setItem(getSupabaseAuthStorageKey(), JSON.stringify({ access_token: "token-1" }));
    authGetSessionMock.mockReturnValueOnce(pendingSession.promise);
    fetchAppSessionDataMock.mockResolvedValue({
      user: null,
      memberships: [],
      isVerifiedAuth: false,
      authState: "anonymous",
    });

    renderClientHome();

    expect(screen.getByText("Restoring your workspace.")).toBeInTheDocument();

    pendingSession.resolve({ data: { session: null }, error: null });
    await screen.findByTestId("anonymous-quote-chart");
    expectGuestLandingVisible();
  });

  it("renders the guest workspace once startup auth restoration resolves to anonymous", async () => {
    fetchAppSessionDataMock.mockResolvedValue({
      user: null,
      memberships: [],
      isVerifiedAuth: false,
      authState: "anonymous",
    });

    renderClientHome();

    await screen.findByTestId("anonymous-quote-chart");
    expectGuestLandingVisible();
    expect(screen.queryByText("Restoring your workspace.")).not.toBeInTheDocument();
  });

  it.each(["Sign up for free", "Create account", "Compare your quotes"])(
    "opens sign-up mode from the %s call to action",
    async (callToAction) => {
      fetchAppSessionDataMock.mockResolvedValue({
        user: null,
        memberships: [],
        isVerifiedAuth: false,
        authState: "anonymous",
      });

      renderClientHome();

      const button = await screen.findByRole("button", { name: callToAction });
      fireEvent.click(button);

      expect(await screen.findByRole("dialog", { name: "Create account" })).toBeInTheDocument();
    },
  );

  it("leaves the restore screen after a stale local session times out during startup", async () => {
    vi.useFakeTimers();
    const deferredSession = deferredPromise<AppSessionData>();
    window.localStorage.setItem(getSupabaseAuthStorageKey(), JSON.stringify({ access_token: "token-1" }));
    authGetSessionMock.mockReturnValueOnce(new Promise(() => undefined));
    fetchAppSessionDataMock.mockReturnValueOnce(deferredSession.promise);

    renderClientHome();

    expect(screen.getByText("Restoring your workspace.")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STARTUP_AUTH_TIMEOUT_MS);
    });

    expectGuestLandingVisible();
    expect(screen.queryByText("Restoring your workspace.")).not.toBeInTheDocument();

    deferredSession.resolve({
      user: null,
      memberships: [],
      isVerifiedAuth: false,
      authState: "session_error",
    });
  });

  it("offers Retry session at the overall deadline without rendering authenticated content", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(getSupabaseAuthStorageKey(), JSON.stringify({ access_token: "token-1" }));
    authGetSessionMock.mockReturnValue(new Promise(() => undefined));
    fetchAppSessionDataMock.mockReturnValue(new Promise(() => undefined));
    renderClientHome();
    expect(screen.getByText("Restoring your workspace.")).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(STARTUP_AUTH_TIMEOUT_MS + 1); });
    expectGuestLandingVisible();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole("button", { name: "Retry session" })).toBeEnabled();
  });

  it("keeps the session and closes the dialog when weak-password sign-in emits an auth event", async () => {
    const warning = vi.spyOn(toast, "warning");
    const membershipHydration = deferredPromise<AppSessionData>();
    fetchAppSessionDataMock
      .mockResolvedValueOnce({
        user: null,
        memberships: [],
        isVerifiedAuth: false,
        authState: "anonymous",
      })
      .mockReturnValueOnce(membershipHydration.promise);

    signInWithPasswordMock.mockImplementation(async ({ email }: { email: string }) => {
      const session = createSupabaseSession(email);
      window.localStorage.setItem(
        getSupabaseAuthStorageKey(),
        JSON.stringify({
          access_token: session.access_token,
          refresh_token: session.refresh_token,
        }),
      );

      act(() => {
        authStateChangeCallbacks.forEach((callback) => callback("SIGNED_IN", session));
      });

      return {
        data: {
          user: session.user,
          session,
          weakPassword: { reasons: ["pwned"], message: "Password needs updating." },
        },
        error: null,
      };
    });

    renderClientHome();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^sign in$/i })).toBeInTheDocument();
    });

    await submitPasswordLogin("client@example.com");

    await waitFor(() => {
      expect(signInWithPasswordMock).toHaveBeenCalledWith({
        email: "client@example.com",
        password: "Overdrafter123!",
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("Log in to OverDrafter")).not.toBeInTheDocument();
    });

    expect(screen.queryByRole("button", { name: /^sign in$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(warning).toHaveBeenCalledWith(
        expect.stringMatching(/signed in/i),
        expect.objectContaining({ action: expect.objectContaining({ label: "Change password" }) }),
      );
    });

    membershipHydration.resolve({
      user: {
        id: "user-1",
        email: "client@example.com",
      } as AppSessionData["user"],
      memberships: [
        {
          id: "membership-1",
          role: "client",
          organizationId: "org-1",
          organizationName: "Client Org",
          organizationSlug: "client-org",
        },
      ],
      isVerifiedAuth: true,
      authState: "authenticated",
    });

    await waitFor(() => {
      expect(fetchAppSessionDataMock).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByRole("button", { name: "Upload files" })).toBeInTheDocument();
  });

  it("keeps the homepage workspace after logout, login, and a reload-style remount", async () => {
    const email = "client.demo@overdrafter.local";
    const tokenKey = getSupabaseAuthStorageKey();
    const restoredSupabaseSession = createSupabaseSession(email);
    fetchAppSessionDataMock.mockImplementation(async () => {
      const callIndex = fetchAppSessionDataMock.mock.calls.length;

      if (callIndex === 1) {
        return {
          user: null,
          memberships: [],
          isVerifiedAuth: false,
          authState: "anonymous",
        };
      }

      return createAuthenticatedSession(email);
    });
    signInWithPasswordMock.mockImplementation(async ({ email: signInEmail }: { email: string }) => {
      const session = createSupabaseSession(signInEmail);
      window.localStorage.setItem(
        tokenKey,
        JSON.stringify({
          access_token: session.access_token,
          refresh_token: session.refresh_token,
        }),
      );

      act(() => {
        authStateChangeCallbacks.forEach((callback) => callback("SIGNED_IN", session));
      });

      return {
        data: { user: session.user, session },
        error: null,
      };
    });

    const firstRender = renderClientHome();

    await waitFor(() => {
      expectGuestLandingVisible();
    });

    await submitPasswordLogin(email);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Upload files" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^sign in$/i })).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    await waitFor(() => {
      expect(signOutMock).toHaveBeenCalledWith({ scope: "global" });
      expectGuestLandingVisible();
      expect(window.localStorage.getItem(tokenKey)).toBeNull();
    });

    await submitPasswordLogin(email);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Upload files" })).toBeInTheDocument();
      expect(fetchAppSessionDataMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    authGetSessionMock.mockResolvedValueOnce({
      data: { session: restoredSupabaseSession },
      error: null,
    });
    authGetUserMock.mockResolvedValueOnce({
      data: { user: restoredSupabaseSession.user },
      error: null,
    });

    firstRender.unmount();
    resetStartupAuthBootstrapForTests();
    renderClientHome();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Upload files" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^sign in$/i })).not.toBeInTheDocument();
    });
  });

  it("exposes the onboarding upload drop zone as a keyboard-accessible button", async () => {
    fetchAppSessionDataMock.mockResolvedValue(createAuthenticatedSession("client@example.com"));

    renderClientHome();

    const uploadButton = await screen.findByRole("button", { name: "Upload files" });

    fireEvent.keyDown(uploadButton, { key: "Enter" });

    expect(openFilePickerMock).toHaveBeenCalledTimes(1);
  });
});
