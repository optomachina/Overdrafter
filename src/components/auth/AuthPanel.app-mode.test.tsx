import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { requestPasswordReset } from "@/features/quotes/api/session-access";
import { AuthPanel } from "@/components/auth/AuthPanel";

vi.mock("@/hooks/use-app-session", () => ({
  useAppSession: () => ({
    refetch: vi.fn(),
    user: null,
  }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: vi.fn(),
      onAuthStateChange: vi.fn(() => ({
        data: {
          subscription: {
            unsubscribe: vi.fn(),
          },
        },
      })),
      signInWithPassword: vi.fn(),
      signUp: vi.fn(),
    },
  },
}));

vi.mock("@/features/quotes/api/session-access", () => ({
  requestPasswordReset: vi.fn(),
  resendSignupConfirmation: vi.fn(),
  updateCurrentUserPassword: vi.fn(),
}));

vi.mock("@/components/SocialAuthButtons", () => ({
  SocialAuthButtons: () => <div>Social login providers</div>,
}));

function renderPanel(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthPanel />
    </MemoryRouter>,
  );
}

function renderSignUpPanel(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthPanel initialMode="sign-up" />
    </MemoryRouter>,
  );
}

describe("AuthPanel app workspace mode", () => {
  it.each([
    { path: "/?app=ios&extra=ignored", expected: "ios" },
    { path: "/", expected: undefined },
    { path: "/?app=other", expected: undefined },
  ])("sends only the supported workspace marker for recovery from $path", async ({ path, expected }) => {
    vi.mocked(requestPasswordReset).mockClear();
    renderPanel(path);
    const email = "buyer@example.com";
    fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(await screen.findByText(`Password reset email sent to ${email}.`)).toBeInTheDocument();
    expect(requestPasswordReset).toHaveBeenCalledTimes(1);
    expect(requestPasswordReset).toHaveBeenCalledWith(email, expected);
  });

  it("uses email authentication inside the iOS workspace", () => {
    renderPanel("/quotes/ABC234?app=ios");

    expect(screen.queryByText("Social login providers")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
  });

  it("keeps configured social providers available on the website", () => {
    renderPanel("/quotes/ABC234");

    expect(screen.getByText("Social login providers")).toBeInTheDocument();
  });

  it("explains that signup is not enrollment and links the current policies", () => {
    renderSignUpPanel("/");

    expect(screen.getByText(/an account is not Founding Beta enrollment/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Beta Terms" })).toHaveAttribute("href", "/legal/beta-terms");
    expect(screen.getByRole("link", { name: "Privacy notice" })).toHaveAttribute("href", "/legal/privacy");
  });
});
