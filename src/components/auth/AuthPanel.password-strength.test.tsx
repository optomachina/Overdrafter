import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SignIn from "@/pages/SignIn";
import { AuthPanel } from "./AuthPanel";

const mocks = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  signUp: vi.fn(),
  updateCurrentUserPassword: vi.fn(),
  refetch: vi.fn(),
  onSuccess: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
  user: null as { id: string } | null,
  authState: "anonymous",
  isError: false,
  isFetching: false,
  hasResolvedInitialAuth: true,
}));

vi.mock("@/hooks/use-app-session", () => ({
  useAppSession: () => ({
    user: mocks.user,
    hasResolvedInitialAuth: mocks.hasResolvedInitialAuth,
    refetch: mocks.refetch,
    authState: mocks.authState,
    isError: mocks.isError,
    isFetching: mocks.isFetching,
  }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
      signInWithPassword: mocks.signInWithPassword,
      signUp: mocks.signUp,
    },
  },
}));

vi.mock("@/features/quotes/api/session-access", () => ({
  requestPasswordReset: vi.fn(),
  resendSignupConfirmation: vi.fn(),
  updateCurrentUserPassword: mocks.updateCurrentUserPassword,
}));

vi.mock("@/components/SocialAuthButtons", () => ({
  SocialAuthButtons: () => null,
}));

vi.mock("sonner", () => ({
  toast: {
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
    error: mocks.toastError,
  },
}));

function PasswordChangePanel() {
  const location = useLocation();

  return (
    <>
      <SignIn />
      <p data-testid="password-change-query">{location.search}</p>
    </>
  );
}

function LandingLocation() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="landing">{pathname + search + hash}</output>;
}

function renderSignInRoute(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/signin" element={<SignIn />} />
        <Route path="/" element={<LandingLocation />} />
      </Routes>
    </MemoryRouter>,
  );
}

function renderPanel(path = "/", initialMode: "sign-in" | "update-password" = "sign-in") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<AuthPanel initialMode={initialMode} onSuccess={mocks.onSuccess} />} />
        <Route path="/signin" element={<PasswordChangePanel />} />
      </Routes>
    </MemoryRouter>,
  );
}

function submitPasswordSignIn() {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "old-password" } });
  fireEvent.click(screen.getAllByRole("button", { name: "Log in" })[1]);
}

function weakPasswordError() {
  return Object.assign(new Error("provider detail should not be shown"), {
    code: "weak_password",
  });
}

describe("AuthPanel password strength handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user = null;
    mocks.authState = "anonymous";
    mocks.isError = false;
    mocks.isFetching = false;
    mocks.hasResolvedInitialAuth = true;
    mocks.refetch.mockResolvedValue(undefined);
  });

  it.each(["session_error", "query_error"])("offers a session retry after %s", async (failure) => {
    mocks.authState = failure === "session_error" ? failure : "anonymous";
    mocks.isError = failure === "query_error";
    renderPanel();
    expect(screen.getByText("We couldn’t restore your session. Try again or log in below.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry session" }));
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
  });

  it("disables session retry while a restore request is running", () => {
    mocks.authState = "session_error";
    mocks.isFetching = true;
    renderPanel();
    expect(screen.getByRole("button", { name: "Retrying…" })).toBeDisabled();
  });

  it.each(["/", "/?app=ios"])(
    "keeps a successful %s sign-in and offers password change when Supabase reports weakness",
    async (path) => {
      mocks.signInWithPassword.mockResolvedValue({
        data: {
          user: { id: "user-1" },
          session: { access_token: "valid-token" },
          weakPassword: { reasons: ["pwned"], message: "provider detail should not be shown" },
        },
        error: null,
      });
      renderPanel(path);

      submitPasswordSignIn();

      await waitFor(() => expect(mocks.onSuccess).toHaveBeenCalledTimes(1));
      expect(mocks.toastWarning).toHaveBeenCalledWith(
        expect.stringMatching(/signed in/i),
        expect.objectContaining({
          description: expect.stringMatching(/password/i),
          duration: Number.POSITIVE_INFINITY,
          closeButton: true,
          action: expect.objectContaining({
            label: "Change password",
            onClick: expect.any(Function),
          }),
        }),
      );
      expect(mocks.toastSuccess).not.toHaveBeenCalled();
      expect(mocks.toastError).not.toHaveBeenCalled();
      expect(JSON.stringify(mocks.toastWarning.mock.calls)).not.toContain("provider detail");

      mocks.user = { id: "user-1" };
      const warningOptions = mocks.toastWarning.mock.calls[0][1];
      warningOptions.action.onClick();
      expect((await screen.findAllByText("Choose a new password")).length).toBeGreaterThan(0);
      expect(screen.getAllByRole("button", { name: "Update password" })[0]).toBeEnabled();
      expect(screen.queryByText("Sign in to OverDrafter with Google")).not.toBeInTheDocument();
      expect(screen.getByTestId("password-change-query")).toHaveTextContent(
        path.includes("app=ios") ? "?mode=recovery&app=ios" : "?mode=recovery",
      );
    },
  );

  it.each([true, false])("waits for recovery to settle before offering a restart (valid link: %s)", (valid) => {
    mocks.hasResolvedInitialAuth = false;
    const panel = () => (
      <MemoryRouter>
        <AuthPanel initialMode="update-password" />
      </MemoryRouter>
    );
    const { rerender } = render(panel());
    const restart = () => screen.queryByRole("button", { name: "Request a new reset link" });
    const update = screen.getByRole("button", { name: "Update password" });
    expect(restart()).not.toBeInTheDocument();
    expect(update).toBeDisabled();

    mocks.hasResolvedInitialAuth = true;
    mocks.user = valid ? { id: "user-1" } : null;
    rerender(panel());
    if (valid) {
      expect(restart()).not.toBeInTheDocument();
      expect(update).toBeEnabled();
    } else {
      expect(restart()).toBeVisible();
      expect(update).toBeDisabled();
    }
  });

  it("mounts one recovery form so autofill and labels target the same fields at every width", () => {
    mocks.user = { id: "user-1" };
    renderSignInRoute("/signin?mode=recovery");
    expect(screen.getByLabelText("New password")).toBeVisible();
    expect(screen.getByLabelText("Confirm new password")).toBeVisible();
    expect(screen.getByRole("button", { name: "Update password" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Request a new reset link" })).not.toBeInTheDocument();
  });

  it.each([["", "/?auth=forgot-password"], ["&app=ios", "/?auth=forgot-password&app=ios"]])(
    "lets a visitor without a recovery session restart in the current browser %s",
    async (marker, expected) => {
      renderSignInRoute(`/signin?mode=recovery${marker}&code=expired#discard`);
      expect(screen.getByRole("button", { name: "Update password" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "Request a new reset link" }));
      expect((await screen.findByTestId("landing")).textContent).toBe(expected);
      expect(mocks.updateCurrentUserPassword).not.toHaveBeenCalled();
    },
  );

  it.each([["&app=ios", "/?app=ios"], ["", "/"], ["&app=unknown", "/"]])(
    "returns from recovery with only the supported app marker %s",
    async (marker, expected) => {
      mocks.user = { id: "user-1" };
      mocks.updateCurrentUserPassword.mockResolvedValue(undefined);
      renderSignInRoute(`/signin?mode=recovery&other=discard${marker}#discard`);
      for (const label of ["New password", "Confirm new password"]) {
        fireEvent.change(screen.getByLabelText(label), { target: { value: "synthetic-password" } });
      }
      fireEvent.click(screen.getByRole("button", { name: "Update password" }));
      expect((await screen.findByTestId("landing")).textContent).toBe(expected);
      expect(mocks.updateCurrentUserPassword).toHaveBeenCalledTimes(1);
    },
  );

  it.each([["?app=ios&other=discard", "/?auth=signin&app=ios"], ["", "/?auth=signin"]])(
    "retains workspace mode on the normal sign-in redirect %s",
    async (query, expected) => {
      renderSignInRoute(`/signin${query}`);
      expect((await screen.findByTestId("landing")).textContent).toBe(expected);
    },
  );

  it("keeps ordinary sign-in unchanged", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "user-1" }, session: { access_token: "valid-token" } },
      error: null,
    });
    renderPanel();

    submitPasswordSignIn();

    await waitFor(() => expect(mocks.onSuccess).toHaveBeenCalledTimes(1));
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Signed in successfully.");
    expect(mocks.toastWarning).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("explains a rejected new password without exposing provider details", async () => {
    mocks.signUp.mockResolvedValue({ data: { session: null }, error: weakPasswordError() });
    renderPanel();
    fireEvent.click(screen.getAllByRole("button", { name: "Sign up" })[0]);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "old-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringMatching(/stronger password/i));
    expect(JSON.stringify(mocks.toastError.mock.calls)).not.toContain("provider detail");
    expect(mocks.onSuccess).not.toHaveBeenCalled();
  });

  it("explains a rejected password update and does not claim success", async () => {
    mocks.user = { id: "user-1" };
    mocks.updateCurrentUserPassword.mockRejectedValue(weakPasswordError());
    renderPanel("/", "update-password");
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "old-password" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "old-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Update password" }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringMatching(/stronger password/i));
    expect(JSON.stringify(mocks.toastError.mock.calls)).not.toContain("provider detail");
    expect(mocks.onSuccess).not.toHaveBeenCalled();
    expect(mocks.refetch).not.toHaveBeenCalled();
  });
});
