import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FoundingBetaAccessNotice } from "./FoundingBetaAccessNotice";

const mockAcceptNotice = vi.hoisted(() => vi.fn());
const mockToastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: mockToastError } }));
const mockAccess = vi.hoisted(() => ({
  status: "notice_required" as "notice_required" | "eligible" | "not_enrolled" | "revoked" | "unavailable",
  access: {
    state: "notice_required",
    policyRevision: "revision-1",
    termsPath: "/returned-terms",
    privacyPath: "/returned-privacy",
  } as Record<string, string> | null,
  canUpload: false,
  acceptNotice: mockAcceptNotice,
  isAcceptingNotice: false,
  acceptanceError: null,
  refetch: vi.fn(),
}));

vi.mock("@/features/quotes/use-founding-beta-access", () => ({
  useFoundingBetaAccess: () => mockAccess,
}));

describe("FoundingBetaAccessNotice", () => {
  beforeEach(() => {
    mockAcceptNotice.mockReset().mockResolvedValue(undefined);
    mockToastError.mockReset();
    mockAccess.status = "notice_required";
    mockAccess.access = {
      state: "notice_required",
      policyRevision: "revision-1",
      termsPath: "/returned-terms",
      privacyPath: "/returned-privacy",
    };
  });

  it.each([
    [new Error("The current Founding Beta notice must be accepted."), "The current access notice must be accepted."],
    [new Error("Founding Beta access and current notice acceptance are required."), "Access and current notice acceptance are required."],
    [new Error("You do not have access to this Founding Beta organization."), "You do not have access to this organization."],
    [new Error("This organization is not currently enrolled in the Founding Beta."), "This organization is not currently enrolled for access."],
    [new Error("Unexpected Founding Beta server detail"), "Unable to accept the current notice."],
    [null, "Unable to accept the current notice."],
  ])("shows neutral notice acceptance errors", async (error, expected) => {
    mockAcceptNotice.mockRejectedValue(error);
    render(<FoundingBetaAccessNotice organizationId="org-1" userId="user-1" />);

    fireEvent.click(screen.getByRole("button", { name: "Accept current notice" }));
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(expected));
  });

  it("uses the server-returned policy links and accepts only notice-required access", async () => {
    render(<FoundingBetaAccessNotice organizationId="org-1" userId="user-1" />);

    expect(screen.getByText("New-part access")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "New-part access" })).toBeInTheDocument();
    expect(screen.queryByText(/founding beta/i)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Beta terms/ })).toHaveAttribute("href", "/returned-terms");
    expect(screen.getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/returned-privacy");
    fireEvent.click(screen.getByRole("button", { name: "Accept current notice" }));
    await waitFor(() => expect(mockAcceptNotice).toHaveBeenCalledOnce());
  });

  it("explains revocation while preserving existing records", () => {
    mockAccess.status = "revoked";
    mockAccess.access = null;
    render(<FoundingBetaAccessNotice organizationId="org-1" userId="user-1" />);

    expect(screen.getByText(/Existing parts and quotes remain available/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept current notice" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Contact support" })).toHaveAttribute(
      "href",
      "mailto:blaineswilson@gmail.com",
    );
  });
});
