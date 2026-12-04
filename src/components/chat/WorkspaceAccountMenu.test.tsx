import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@supabase/supabase-js";
import type { WorkspaceNotificationsController } from "@/features/notifications/use-workspace-notifications";
import type { AppMembership, ArchivedJobSummary, ArchivedProjectSummary, OrganizationDetails } from "@/features/quotes/types";
import * as organizationsApi from "@/features/quotes/api/organizations-api";
import { WorkspaceAccountMenu } from "./WorkspaceAccountMenu";
import { requestAccountSettingsPanel } from "./account-settings-request";

const diagnosticsMocks = vi.hoisted(() => ({
  setDiagnosticsEnabled: vi.fn(),
  setDiagnosticsPanelOpen: vi.fn(),
  useDiagnosticsSnapshot: vi.fn(() => ({ enabled: false })),
}));

const themeMocks = vi.hoisted(() => ({
  resolvedTheme: "light" as "light" | "dark",
  setTheme: vi.fn(),
}));

const billingMocks = vi.hoisted(() => ({
  openBillingPortal: vi.fn().mockResolvedValue(undefined),
  quoteMode: {
    automaticEnabled: false,
    canManageBilling: true,
    hasAutomaticEntitlement: false,
    hasStripeSubscription: false,
    isLoading: false,
    plan: "free" as "free" | "pro",
    refresh: vi.fn(),
  },
}));

vi.mock("@/lib/diagnostics", async () => {
  const actual = await vi.importActual<typeof import("@/lib/diagnostics")>("@/lib/diagnostics");
  return {
    ...actual,
    setDiagnosticsEnabled: diagnosticsMocks.setDiagnosticsEnabled,
    setDiagnosticsPanelOpen: diagnosticsMocks.setDiagnosticsPanelOpen,
    useDiagnosticsSnapshot: () => diagnosticsMocks.useDiagnosticsSnapshot(),
  };
});

vi.mock("next-themes", () => ({
  useTheme: () => ({
    resolvedTheme: themeMocks.resolvedTheme,
    setTheme: themeMocks.setTheme,
  }),
}));

vi.mock("@/features/quotes/organization-entitlements", () => ({
  useOrganizationQuoteCollectionMode: () => billingMocks.quoteMode,
}));

const preferenceMocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  fetchForUser: vi.fn(),
  save: vi.fn(),
  userId: "user-1",
}));

vi.mock("@/features/quotes/export-control-preference", async () => {
  const actual = await vi.importActual<typeof import("@/features/quotes/export-control-preference")>(
    "@/features/quotes/export-control-preference",
  );
  return {
    ...actual,
    fetchExportControlPreference: preferenceMocks.fetch,
    fetchExportControlPreferenceForUser: preferenceMocks.fetchForUser,
    saveExportControlPreference: preferenceMocks.save,
  };
});

vi.mock("@/features/quotes/billing-sessions", () => ({
  openBillingPortal: billingMocks.openBillingPortal,
}));

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: "user-1",
    app_metadata: { provider: "google" },
    user_metadata: {
      given_name: "Blaine",
      family_name: "Wilson",
    },
    aud: "authenticated",
    confirmation_sent_at: null,
    recovery_sent_at: null,
    email_change_sent_at: null,
    new_email: null,
    new_phone: null,
    invited_at: null,
    action_link: null,
    email: "blaine@example.com",
    phone: "",
    created_at: "2026-03-07T00:00:00.000Z",
    confirmed_at: null,
    email_confirmed_at: null,
    phone_confirmed_at: null,
    last_sign_in_at: null,
    role: "authenticated",
    updated_at: "2026-03-07T00:00:00.000Z",
    identities: [],
    is_anonymous: false,
    factors: null,
    ...overrides,
  } as unknown as User;
}

const membership: AppMembership = {
  id: "membership-1",
  role: "client",
  organizationId: "org-1",
  organizationName: "Wilson Works",
  organizationSlug: "wilson-works",
};

const archivedProjects: ArchivedProjectSummary[] = [
  {
    project: {
      id: "project-1",
      organization_id: "org-1",
      owner_user_id: "user-1",
      name: "Archived Project",
      description: null,
      archived_at: "2026-03-08T12:00:00.000Z",
      created_at: "2026-03-06T00:00:00.000Z",
      updated_at: "2026-03-08T12:00:00.000Z",
    },
    currentUserRole: "owner",
    partCount: 2,
  },
];

const archivedJobs: ArchivedJobSummary[] = [
  {
    job: {
      id: "job-1",
      organization_id: "org-1",
      project_id: null,
      selected_vendor_quote_offer_id: null,
      created_by: "user-1",
      title: "Archived Part",
      description: null,
      status: "uploaded",
      source: "client_home",
      active_pricing_policy_id: null,
      tags: [],
      requested_service_kinds: ["manufacturing_quote"],
      primary_service_kind: "manufacturing_quote",
      service_notes: null,
      requested_quote_quantities: [],
      requested_by_date: null,
      archived_at: "2026-03-08T12:00:00.000Z",
      created_at: "2026-03-06T00:00:00.000Z",
      updated_at: "2026-03-08T12:00:00.000Z",
    },
    summary: null,
    projectNames: ["Archived Project"],
  },
];

const archivedJobsWithSecondEntry: ArchivedJobSummary[] = [
  ...archivedJobs,
  {
    job: {
      ...archivedJobs[0].job,
      id: "job-2",
      title: "Archived Part Two",
      archived_at: "2026-03-07T12:00:00.000Z",
      created_at: "2026-03-05T00:00:00.000Z",
      updated_at: "2026-03-07T12:00:00.000Z",
    },
    summary: null,
    projectNames: [],
  },
];

function ArchiveMenuStatefulHarness({
  initialJobs,
  rejectDelete = false,
}: {
  initialJobs: ArchivedJobSummary[];
  rejectDelete?: boolean;
}) {
  const [jobs, setJobs] = useState(initialJobs);

  return (
    <WorkspaceAccountMenu
      user={makeUser()}
      activeMembership={membership}
      onSignOut={vi.fn()}
      archivedProjects={archivedProjects}
      archivedJobs={jobs}
      onUnarchivePart={async (jobId) => {
        setJobs((current) => current.filter((entry) => entry.job.id !== jobId));
      }}
      onDeleteArchivedParts={async (jobIds) => {
        if (rejectDelete) {
          throw new Error("Delete failed.");
        }

        setJobs((current) => current.filter((entry) => !jobIds.includes(entry.job.id)));
      }}
    />
  );
}

function makeNotificationCenter(
  overrides: Partial<WorkspaceNotificationsController> = {},
): WorkspaceNotificationsController {
  return {
    allItems: [
      {
        id: "client.quote_package_ready:package-1",
        sourceEventId: "event-1",
        notificationType: "client.quote_package_ready",
        occurredAt: "2026-03-13T12:00:00.000Z",
        jobId: "job-1",
        packageId: "package-1",
        title: "Quote package ready",
        detail: "Curated quote options are available for review in this workspace.",
        tone: "active",
        isSeen: false,
      },
    ],
    browserPermission: "default",
    errorMessage: null,
    isLoading: false,
    isRequestingPermission: false,
    items: [
      {
        id: "client.quote_package_ready:package-1",
        sourceEventId: "event-1",
        notificationType: "client.quote_package_ready",
        occurredAt: "2026-03-13T12:00:00.000Z",
        jobId: "job-1",
        packageId: "package-1",
        title: "Quote package ready",
        detail: "Curated quote options are available for review in this workspace.",
        tone: "active",
        isSeen: false,
      },
    ],
    markAllSeen: vi.fn(),
    requestBrowserPermission: vi.fn().mockResolvedValue(undefined),
    setChannelEnabled: vi.fn(),
    setItemSeen: vi.fn(),
    supportedTypes: ["client.quote_package_ready"],
    typeDefinitions: {
      "client.quote_package_ready": {
        label: "Quote package ready",
        description: "Notify me when curated quote options are published to a project or part I can access.",
      },
      "internal.extraction_attention_required": {
        label: "Extraction needs attention",
        description: "Notify me when file extraction stalls and internal review needs to intervene.",
      },
      "internal.quote_responses_ready": {
        label: "Quote responses ready",
        description: "Notify me when vendor responses are ready for internal review.",
      },
      "internal.quote_follow_up_required": {
        label: "Vendor follow-up required",
        description: "Notify me when quote collection still needs manual vendor follow-up.",
      },
      "internal.quote_collection_failed": {
        label: "Quote collection failed",
        description: "Notify me when quote collection ends without a publishable result.",
      },
      "internal.client_selection_received": {
        label: "Client selection received",
        description: "Notify me when a client records a quote-package selection that changes downstream work.",
      },
    },
    typePreferences: {
      "client.quote_package_ready": { inApp: true, browser: false },
      "internal.extraction_attention_required": { inApp: true, browser: false },
      "internal.quote_responses_ready": { inApp: true, browser: false },
      "internal.quote_follow_up_required": { inApp: true, browser: false },
      "internal.quote_collection_failed": { inApp: true, browser: false },
      "internal.client_selection_received": { inApp: true, browser: false },
    },
    unseenCount: 1,
    ...overrides,
  } as unknown as WorkspaceNotificationsController;
}

async function openMainMenu() {
  fireEvent.pointerDown(screen.getByRole("button", { name: /open account menu/i }), { button: 0 });
  await screen.findByRole("menuitem", { name: "Settings" });
}

function makeShippingOrganizationDetails(
  address: organizationsApi.SourcingDestination["address"],
  overrides: Partial<OrganizationDetails> = {},
): OrganizationDetails {
  return {
    id: "org-1", name: "Wilson Works", companyName: null, logoUrl: null, phone: null,
    billingStreet: null, billingCity: null, billingState: null, billingZip: null, billingCountry: "US",
    shippingSameAsBilling: false, shippingStreet: address.street, shippingCity: address.city,
    shippingState: address.region, shippingZip: address.postalCode, shippingCountry: address.country,
    ...overrides,
  };
}

async function renderAccountSettings(activeMembership = membership) {
  render(<WorkspaceAccountMenu user={makeUser()} activeMembership={activeMembership} onSignOut={vi.fn()} />);
  await openMainMenu();
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
  });
}

async function openHelpSubmenu() {
  const helpItem = screen.getByRole("menuitem", { name: "Help" });
  fireEvent.keyDown(helpItem, { key: "ArrowRight" });
  await screen.findByRole("menuitem", { name: "Help center" });
}

describe("WorkspaceAccountMenu", () => {
  beforeEach(() => {
    preferenceMocks.userId = "user-1";
    preferenceMocks.fetch.mockResolvedValue("ask");
    preferenceMocks.fetchForUser.mockImplementation(async () => ({
      preference: await preferenceMocks.fetch(),
      userId: preferenceMocks.userId,
    }));
    preferenceMocks.save.mockResolvedValue(undefined);
    vi.stubGlobal("PointerEvent", MouseEvent);
    vi.stubGlobal(
      "ResizeObserver",
      class ResizeObserverMock {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    billingMocks.openBillingPortal.mockReset();
    billingMocks.openBillingPortal.mockResolvedValue(undefined);
    billingMocks.quoteMode.refresh.mockReset();
    billingMocks.quoteMode = {
      automaticEnabled: false,
      canManageBilling: true,
      hasAutomaticEntitlement: false,
      hasStripeSubscription: false,
      isLoading: false,
      plan: "free",
      refresh: vi.fn(),
    };
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    diagnosticsMocks.setDiagnosticsEnabled.mockReset();
    diagnosticsMocks.setDiagnosticsPanelOpen.mockReset();
    themeMocks.resolvedTheme = "light";
    themeMocks.setTheme.mockReset();
    vi.unstubAllGlobals();
  });

  it("shows the resolved full name, current role, and footer-sized avatar without the email", () => {
    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    expect(screen.getByText("Blaine Wilson")).toBeInTheDocument();
    expect(screen.getByText("Client")).toBeInTheDocument();
    expect(screen.queryByText("blaine@example.com")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /open account menu/i }).querySelector(".h-11.w-11")).not.toBeNull();
  });

  it("ties the main dropdown width to the account trigger width", async () => {
    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();

    expect(screen.getByRole("menu")).toHaveClass("w-[var(--radix-dropdown-menu-trigger-width)]");
  });

  it("keeps compact account access usable without reintroducing elevated shell chrome", async () => {
    const notificationCenter = makeNotificationCenter();
    render(
      <WorkspaceAccountMenu
        user={makeUser()}
        compact
        activeMembership={membership}
        notificationCenter={notificationCenter}
        onSignOut={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("button", { name: /open account menu/i });
    expect(trigger).toHaveClass("h-11", "sm:h-10", "rounded-[2px]", "focus-visible:ring-paper-red");
    expect(trigger.querySelector(".h-8.w-8")).not.toBeNull();
    expect(screen.getByLabelText("1 unseen notifications")).toHaveClass("lg:inline-flex");

    await openMainMenu();

    expect(screen.getByRole("menu")).toHaveClass("rounded-[4px]", "shadow-none");
    expect(screen.getByRole("menuitem", { name: "Settings" })).toBeInTheDocument();
  });

  it("toggles dark mode from the account menu", async () => {
    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Dark mode" }));

    expect(themeMocks.setTheme).toHaveBeenCalledWith("dark");
  });

  it("offers light mode when the resolved theme is dark", async () => {
    themeMocks.resolvedTheme = "dark";

    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();

    expect(screen.getByRole("menuitem", { name: "Light mode" })).toBeInTheDocument();
  });

  it("opens the help submenu with the requested items", async () => {
    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();
    await openHelpSubmenu();

    expect(screen.getByRole("menuitem", { name: "Help center" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Release notes" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Terms & policies" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Report a bug" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Download apps" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Keyboard shortcuts" })).toBeInTheDocument();
  });

  it("shows the current beta policies and monitored support route", async () => {
    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();
    await openHelpSubmenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Terms & policies" }));

    expect(await screen.findByText(/founding-beta-2026-08-15/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Read the Beta Terms" })).toHaveAttribute("href", "/legal/beta-terms");
    expect(screen.getByRole("link", { name: "Read the privacy notice" })).toHaveAttribute("href", "/legal/privacy");
    expect(screen.getByRole("link", { name: "blaineswilson@gmail.com" })).toHaveAttribute(
      "href",
      "mailto:blaineswilson@gmail.com",
    );
    expect(document.body).not.toHaveTextContent(/first-pass placeholders|intended to cover|intended to document/i);
  });

  it("opens the archive panel from the account menu", async () => {
    const onUnarchivePart = vi.fn();
    const onDeleteArchivedParts = vi.fn();
    render(
      <WorkspaceAccountMenu
        user={makeUser()}
        activeMembership={membership}
        onSignOut={vi.fn()}
        archivedProjects={archivedProjects}
        archivedJobs={archivedJobs}
        onUnarchivePart={onUnarchivePart}
        onDeleteArchivedParts={onDeleteArchivedParts}
      />,
    );

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Trash" }));

    const projectHeading = await screen.findByRole("heading", { name: "Archived Project" });
    const partHeading = screen.getByRole("heading", { name: "Archived Part" });
    const partCard = screen.getByTestId("archived-part-card-job-1");
    const partActions = screen.getByTestId("archived-part-actions-job-1");
    const footerActions = screen.getByTestId("archive-footer-actions");
    expect(screen.queryByRole("tab", { name: "Projects" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Parts" })).not.toBeInTheDocument();

    expect(partHeading.compareDocumentPosition(projectHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector(".lucide-folder")).not.toBeNull();
    expect(document.querySelector(".lucide-box")).not.toBeNull();
    expect(partCard).toHaveClass("min-w-0", "overflow-hidden");
    expect(partActions).toHaveClass("absolute", "right-0", "top-0", "opacity-0");
    expect(footerActions).toHaveClass("sm:flex-row", "sm:justify-between");
    expect(screen.getByRole("button", { name: "Restore" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete permanently" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Trash" })).toHaveAttribute("href", "/trash");
    expect(within(footerActions).getByRole("button", { name: "Back to Help center" })).toBeInTheDocument();
    expect(within(footerActions).getByRole("button", { name: "Delete all" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => {
      expect(onUnarchivePart).toHaveBeenCalledWith("job-1");
    });

    fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Delete permanently?")).toBeInTheDocument();
    expect(onDeleteArchivedParts).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(onDeleteArchivedParts).toHaveBeenCalledWith(["job-1"]);
    });
  });

  it("keeps archived part actions hidden until hover or button focus styles apply", async () => {
    render(
      <WorkspaceAccountMenu
        user={makeUser()}
        activeMembership={membership}
        onSignOut={vi.fn()}
        archivedProjects={archivedProjects}
        archivedJobs={archivedJobs}
        onUnarchivePart={vi.fn()}
        onDeleteArchivedParts={vi.fn()}
      />,
    );

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Trash" }));

    const partActions = await screen.findByTestId("archived-part-actions-job-1");
    expect(screen.getByRole("button", { name: "Restore" })).not.toHaveFocus();
    expect(partActions).toHaveClass("opacity-0", "group-hover/item:opacity-100", "focus-within:opacity-100");
    expect(partActions).not.toHaveClass("pointer-events-none");
    expect(partActions).not.toHaveClass("group-focus-within/item:opacity-100");
  });

  it("refreshes the archive list after unarchiving and deleting parts", async () => {
    render(<ArchiveMenuStatefulHarness initialJobs={archivedJobsWithSecondEntry} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Trash" }));

    fireEvent.click(within(await screen.findByTestId("archived-part-card-job-1")).getByRole("button", { name: "Restore" }));
    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "Archived Part" })).not.toBeInTheDocument();
    });

    fireEvent.click(within(screen.getByTestId("archived-part-card-job-2")).getByRole("button", { name: "Delete permanently" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "Archived Part Two" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Delete all" })).toBeDisabled();
    });
  });

  it("deletes all archived parts after confirmation", async () => {
    render(<ArchiveMenuStatefulHarness initialJobs={archivedJobsWithSecondEntry} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Trash" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete all" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Delete all parts in Trash permanently?")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete all" }));

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "Archived Part" })).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Archived Part Two" })).not.toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Archived Project" })).toBeInTheDocument();
      expect(screen.queryByText("Trash is empty.")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Delete all" })).toBeDisabled();
    });
  });

  it("cancels delete all without mutating the archive list", async () => {
    render(<ArchiveMenuStatefulHarness initialJobs={archivedJobsWithSecondEntry} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Trash" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete all" }));

    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    expect(screen.getByRole("heading", { name: "Archived Part" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Archived Part Two" })).toBeInTheDocument();
  });

  it("keeps delete failures handled inside the archive menu", async () => {
    const unhandledRejectionListener = vi.fn();
    window.addEventListener("unhandledrejection", unhandledRejectionListener);
    try {
      render(<ArchiveMenuStatefulHarness initialJobs={archivedJobs} rejectDelete />);

      await openMainMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: "Trash" }));
      fireEvent.click(await screen.findByRole("button", { name: "Delete permanently" }));

      const dialog = await screen.findByRole("alertdialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

      await waitFor(() => {
        expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      });

      await waitFor(() => {
        expect(unhandledRejectionListener).not.toHaveBeenCalled();
      });
    } finally {
      window.removeEventListener("unhandledrejection", unhandledRejectionListener);
    }
  });

  it("shows archive empty states", async () => {
    render(
      <WorkspaceAccountMenu
        user={makeUser()}
        activeMembership={membership}
        onSignOut={vi.fn()}
        onDeleteArchivedParts={vi.fn()}
      />,
    );

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Trash" }));

    expect(await screen.findByText("Trash is empty.")).toBeInTheDocument();
    expect(screen.queryByText("0 parts in Trash")).not.toBeInTheDocument();
    expect(screen.getByTestId("archive-footer-actions")).toContainElement(
      screen.getByRole("button", { name: "Delete all" }),
    );
    expect(screen.getByRole("button", { name: "Delete all" })).toBeDisabled();
  });

  it("opens the settings panel from the account menu", async () => {
    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));

    expect(await screen.findByText("Organization")).toBeInTheDocument();
    expect(screen.getByText("Wilson Works")).toBeInTheDocument();
    expect(screen.queryByText("Sign-in method")).not.toBeInTheDocument();
    expect(screen.queryByText("Role")).not.toBeInTheDocument();
  });

  it.each([true, false])("names missing shipping fields and routes editing correctly when same-as-billing is %s", async (shippingSameAsBilling) => {
    const address = { street: null, city: null, region: null, postalCode: null, country: "US" };
    vi.spyOn(organizationsApi, "fetchOrganizationDetails").mockResolvedValue(makeShippingOrganizationDetails(address, { shippingSameAsBilling }));
    vi.spyOn(organizationsApi, "fetchSourcingDestination").mockResolvedValue({ address, state: "inferred" });
    const confirm = vi.spyOn(organizationsApi, "confirmSourcingDestination").mockResolvedValue();
    await renderAccountSettings();

    expect(await screen.findByText("Add street, city, ZIP, state before confirming.")).toBeInTheDocument();
    expect(screen.getByText("Shipping address is incomplete and cannot be confirmed yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm this shipping address for supplier quotes" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit shipping address" }));
    expect(screen.getByText(shippingSameAsBilling ? "Edit Billing Address" : "Edit Shipping Address")).toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("saves a partial shipping address with normalized fields and shows a dash and incomplete note", async () => {
    const address = { street: "123 Test Ave", city: "Tucson", region: "AZ", postalCode: "85701", country: "US" };
    vi.spyOn(organizationsApi, "fetchOrganizationDetails").mockResolvedValue(makeShippingOrganizationDetails(address));
    vi.spyOn(organizationsApi, "fetchSourcingDestination")
      .mockResolvedValueOnce({ address, state: "confirmed" })
      .mockResolvedValue({ address: { ...address, street: null }, state: "inferred" });
    const save = vi.spyOn(organizationsApi, "updateOrganizationAddresses").mockResolvedValue();
    const confirm = vi.spyOn(organizationsApi, "confirmSourcingDestination").mockResolvedValue();
    await renderAccountSettings();
    await screen.findByText("Quote shipping destination: Confirmed");
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]);
    fireEvent.change(screen.getByLabelText("Street"), { target: { value: "   " } });
    fireEvent.change(screen.getByLabelText("City"), { target: { value: " Tucson " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(save).toHaveBeenCalledWith("org-1", expect.objectContaining({
      shippingStreet: null, shippingCity: "Tucson",
    })));
    await waitFor(() => expect(screen.queryByText("Edit Shipping Address")).not.toBeInTheDocument());
    const streets = screen.getAllByText("Street", { exact: true });
    expect(streets).toHaveLength(2);
    for (const street of streets) expect(street.parentElement).toHaveTextContent("Street—");
    expect(await screen.findByText("Shipping address is incomplete and cannot be confirmed yet.")).toBeInTheDocument();
    expect(screen.getByText("Add street before confirming.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm this shipping address for supplier quotes" })).not.toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("requires a separate action to confirm the exact shipping destination", async () => {
    const address = { street: "123 Test Ave", city: "Tucson", region: "AZ", postalCode: "85701", country: "US" };
    vi.spyOn(organizationsApi, "fetchOrganizationDetails").mockResolvedValue(makeShippingOrganizationDetails(address));
    vi.spyOn(organizationsApi, "fetchSourcingDestination")
      .mockResolvedValueOnce({ address, state: "inferred" })
      .mockResolvedValueOnce({ address, state: "confirmed" });
    const confirm = vi.spyOn(organizationsApi, "confirmSourcingDestination").mockResolvedValue();
    await renderAccountSettings({ ...membership, role: "internal_admin" });

    const button = await screen.findByRole("button", { name: "Confirm this shipping address for supplier quotes" });
    expect(screen.getByText("123 Test Ave, Tucson, AZ 85701, US")).toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(confirm).toHaveBeenCalledWith("org-1", address));
    expect(await screen.findByText("Quote shipping destination: Confirmed")).toBeInTheDocument();
  });

  it("lets a client-role member edit the shipping address through the address-only API and confirm it", async () => {
    const address = { street: "123 Test Ave", city: "Tucson", region: "AZ", postalCode: "85701", country: "US" };
    const editedAddress = { ...address, street: "500 Member Way" };
    vi.spyOn(organizationsApi, "fetchOrganizationDetails").mockResolvedValue(makeShippingOrganizationDetails(address, { companyName: "Wilson Works LLC" }));
    vi.spyOn(organizationsApi, "fetchSourcingDestination")
      .mockResolvedValueOnce({ address, state: "inferred" })
      .mockResolvedValueOnce({ address: editedAddress, state: "inferred" })
      .mockResolvedValueOnce({ address: editedAddress, state: "confirmed" });
    const saveAddresses = vi.spyOn(organizationsApi, "updateOrganizationAddresses").mockResolvedValue();
    const saveDetails = vi.spyOn(organizationsApi, "updateOrganizationDetails").mockResolvedValue();
    const confirm = vi.spyOn(organizationsApi, "confirmSourcingDestination").mockResolvedValue();
    await renderAccountSettings({ ...membership, role: "client" });

    await screen.findByText("Quote shipping destination: Needs confirmation");
    const editButtons = screen.getAllByRole("button", { name: "Edit" });
    expect(editButtons).toHaveLength(2);
    fireEvent.click(editButtons[1]);
    fireEvent.change(screen.getByDisplayValue(address.street), { target: { value: editedAddress.street } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(saveAddresses).toHaveBeenCalledTimes(1));
    const [organizationId, patch] = saveAddresses.mock.calls[0];
    expect(organizationId).toBe("org-1");
    expect(patch).toMatchObject({ shippingSameAsBilling: false, shippingStreet: editedAddress.street });
    expect(Object.keys(patch).filter((key) => !/^(billing|shipping)/.test(key))).toEqual([]);
    expect(saveDetails).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole("button", { name: "Confirm this shipping address for supplier quotes" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith("org-1", editedAddress));
    expect(await screen.findByText("Quote shipping destination: Confirmed")).toBeInTheDocument();
  });

  it("shows the ITAR setting in Settings with the saved value selected", async () => {
    preferenceMocks.fetch.mockResolvedValue("not_itar");
    await renderAccountSettings();

    const radio = await screen.findByRole("radio", { name: /I don't work with ITAR parts/ });
    await waitFor(() => expect((radio as HTMLInputElement).checked).toBe(true));
    expect((screen.getByRole("radio", { name: /Ask me on every upload/ }) as HTMLInputElement).checked).toBe(false);
  });

  it("saves a changed ITAR setting for the signed-in user", async () => {
    await renderAccountSettings();
    preferenceMocks.save.mockImplementation(async (value: string) => {
      preferenceMocks.fetch.mockResolvedValue(value);
    });

    const itar = await screen.findByRole("radio", { name: /I work with ITAR parts/ });
    await waitFor(() => expect((screen.getByRole("radio", { name: /Ask me on every upload/ }) as HTMLInputElement).checked).toBe(true));
    fireEvent.click(itar);

    await waitFor(() => expect(preferenceMocks.save).toHaveBeenCalledWith("itar", "user-1"));
    expect(preferenceMocks.save).toHaveBeenCalledTimes(1);
    await waitFor(() => expect((itar as HTMLInputElement).checked).toBe(true));
    expect(await screen.findByText("Saved.")).toBeInTheDocument();
  });

  it("shows what the server holds after a save when another session changed it meanwhile", async () => {
    await renderAccountSettings();
    preferenceMocks.save.mockImplementation(async () => {
      preferenceMocks.fetch.mockResolvedValue("ask");
    });

    const itar = await screen.findByRole("radio", { name: /I work with ITAR parts/ });
    await waitFor(() => expect((screen.getByRole("radio", { name: /Ask me on every upload/ }) as HTMLInputElement).checked).toBe(true));
    fireEvent.click(itar);

    expect(await screen.findByText(/was changed from another session/)).toBeInTheDocument();
    expect((screen.getByRole("radio", { name: /Ask me on every upload/ }) as HTMLInputElement).checked).toBe(true);
    expect((itar as HTMLInputElement).checked).toBe(false);
  });

  it("ignores an older read that finishes after a newer one", async () => {
    await renderAccountSettings();
    await waitFor(() => expect((screen.getByRole("radio", { name: /Ask me on every upload/ }) as HTMLInputElement).checked).toBe(true));

    let finishOlder!: (value: string) => void;
    preferenceMocks.fetch.mockReturnValueOnce(new Promise((resolve) => { finishOlder = resolve; }));
    act(() => { window.dispatchEvent(new Event("focus")); });
    preferenceMocks.fetch.mockResolvedValueOnce("itar");
    act(() => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect((screen.getByRole("radio", { name: /I work with ITAR parts/ }) as HTMLInputElement).checked).toBe(true));

    await act(async () => { finishOlder("not_itar"); await Promise.resolve(); });
    expect((screen.getByRole("radio", { name: /I work with ITAR parts/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: /I don't work with ITAR parts/ }) as HTMLInputElement).checked).toBe(false);
  });

  it("refuses to save a choice for the previous user after the account switches, and shows the new account's setting", async () => {
    await renderAccountSettings();
    await waitFor(() => expect((screen.getByRole("radio", { name: /Ask me on every upload/ }) as HTMLInputElement).checked).toBe(true));

    preferenceMocks.save.mockImplementation(async (_value: string, expected?: string | null) => {
      if (expected !== "user-2") throw new Error("The signed-in user changed, so the setting was not saved.");
    });
    preferenceMocks.userId = "user-2";
    preferenceMocks.fetch.mockResolvedValue("not_itar");

    fireEvent.click(screen.getByRole("radio", { name: /I work with ITAR parts/ }));

    await waitFor(() => expect(preferenceMocks.save).toHaveBeenCalledWith("itar", "user-1"));
    expect(await screen.findByText(/signed-in user changed/)).toBeInTheDocument();
    await waitFor(() => expect((screen.getByRole("radio", { name: /I don't work with ITAR parts/ }) as HTMLInputElement).checked).toBe(true));
  });

  it("keeps the old ITAR setting selected and says so when saving fails", async () => {
    preferenceMocks.save.mockRejectedValue(new Error("offline"));
    await renderAccountSettings();

    const itar = await screen.findByRole("radio", { name: /I work with ITAR parts/ });
    await waitFor(() => expect((screen.getByRole("radio", { name: /Ask me on every upload/ }) as HTMLInputElement).checked).toBe(true));
    fireEvent.click(itar);

    expect(await screen.findByText("Your ITAR setting could not be saved. Try again.")).toBeInTheDocument();
    expect((screen.getByRole("radio", { name: /Ask me on every upload/ }) as HTMLInputElement).checked).toBe(true);
  });

  it("disables the ITAR choices and says so when the saved setting cannot be loaded", async () => {
    preferenceMocks.fetch.mockRejectedValue(new Error("offline"));
    await renderAccountSettings();

    expect(await screen.findByText(/Your ITAR setting could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /I work with ITAR parts/ })).toBeNull();
  });

  it("shows a change made elsewhere when the tab regains focus, instead of a stale choice", async () => {
    await renderAccountSettings();
    await waitFor(() => expect((screen.getByRole("radio", { name: /Ask me on every upload/ }) as HTMLInputElement).checked).toBe(true));

    preferenceMocks.fetch.mockResolvedValue("not_itar");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() =>
      expect((screen.getByRole("radio", { name: /I don't work with ITAR parts/ }) as HTMLInputElement).checked).toBe(true),
    );
    expect((screen.getByRole("radio", { name: /Ask me on every upload/ }) as HTMLInputElement).checked).toBe(false);
  });

  it("opens Settings at the ITAR setting, highlighted, when a link asks for that section", async () => {
    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);
    let handled = false;
    act(() => {
      handled = requestAccountSettingsPanel({ section: "export-control" });
    });

    expect(handled).toBe(true);
    const card = (await screen.findByRole("radio", { name: /I work with ITAR parts/ })).closest("#account-settings-export-control");
    expect(card).not.toBeNull();
    expect(card).toHaveAttribute("data-highlighted", "true");
  });

  it("does not highlight the ITAR setting when Settings is opened from the menu", async () => {
    await renderAccountSettings();

    const radio = await screen.findByRole("radio", { name: /I work with ITAR parts/ });
    expect(radio.closest("#account-settings-export-control")).not.toHaveAttribute("data-highlighted");
  });

  it("reports that nothing handled a Settings request when no account menu is mounted", () => {
    expect(requestAccountSettingsPanel({ section: "export-control" })).toBe(false);
  });

  it("opens Settings when another surface requests it", async () => {
    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);
    act(() => { requestAccountSettingsPanel(); });
    expect(await screen.findByText("Organization")).toBeInTheDocument();
  });

  it("refreshes shipping details after a confirmation conflict before retrying the exact address", async () => {
    const address = { street: "123 Test Ave", city: "Tucson", region: "AZ", postalCode: "85701", country: "US" };
    const updatedAddress = { ...address, postalCode: "85703" };
    const details = makeShippingOrganizationDetails(address);
    vi.spyOn(organizationsApi, "fetchOrganizationDetails")
      .mockResolvedValueOnce(details)
      .mockResolvedValue({ ...details, shippingZip: updatedAddress.postalCode });
    vi.spyOn(organizationsApi, "fetchSourcingDestination")
      .mockResolvedValueOnce({ address, state: "inferred" })
      .mockResolvedValueOnce({ address: updatedAddress, state: "inferred" })
      .mockResolvedValueOnce({ address: updatedAddress, state: "confirmed" });
    const confirm = vi.spyOn(organizationsApi, "confirmSourcingDestination")
      .mockRejectedValueOnce(new Error("The shipping address changed."))
      .mockResolvedValueOnce();
    await renderAccountSettings({ ...membership, role: "internal_admin" });
    fireEvent.click(await screen.findByRole("button", { name: "Confirm this shipping address for supplier quotes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The shipping address changed.");
    expect(await screen.findByText("123 Test Ave, Tucson, AZ 85703, US")).toBeInTheDocument();
    expect(await screen.findByText("Tucson, AZ, 85703")).toBeInTheDocument();
    expect(screen.queryByText("Tucson, AZ, 85701")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm this shipping address for supplier quotes" }));
    await waitFor(() => expect(confirm).toHaveBeenLastCalledWith("org-1", updatedAddress));
    expect(await screen.findByText("Quote shipping destination: Confirmed")).toBeInTheDocument();
  });

  it("describes the free invitation-only Founding Beta without a paid action", async () => {
    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));

    expect(await screen.findByText("Automatic quote access")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Automatic quote collection is not enabled for this organization. Provider recommendations and official RFQ links remain available. The Founding Beta is free and invitation-only. No payment card, order, or supplier commitment is created.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /upgrade/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/\$49/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Subscription tiers")).not.toBeInTheDocument();
    expect(screen.queryByText("Price TBD")).not.toBeInTheDocument();
    expect(billingMocks.openBillingPortal).not.toHaveBeenCalled();
  });

  it("opens the Stripe Billing Portal for an existing subscriber billing owner", async () => {
    billingMocks.quoteMode = {
      automaticEnabled: true,
      canManageBilling: true,
      hasAutomaticEntitlement: true,
      hasStripeSubscription: true,
      isLoading: false,
      plan: "pro",
      refresh: vi.fn(),
    };

    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Manage billing" }));

    await waitFor(() => {
      expect(billingMocks.openBillingPortal).toHaveBeenCalledWith("org-1");
    });
  });

  it("keeps Billing Portal access available for an inactive Stripe subscription", async () => {
    billingMocks.quoteMode = {
      automaticEnabled: false,
      canManageBilling: true,
      hasAutomaticEntitlement: false,
      hasStripeSubscription: true,
      isLoading: false,
      plan: "free",
      refresh: vi.fn(),
    };

    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Manage billing" }));

    expect(screen.queryByRole("button", { name: /upgrade/i })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(billingMocks.openBillingPortal).toHaveBeenCalledWith("org-1");
    });
  });

  it("does not offer the Stripe portal for an entitled organization without a subscription", async () => {
    billingMocks.quoteMode = {
      automaticEnabled: true,
      canManageBilling: true,
      hasAutomaticEntitlement: true,
      hasStripeSubscription: false,
      isLoading: false,
      plan: "pro",
      refresh: vi.fn(),
    };

    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));

    expect(await screen.findByText("Automatic quote collection")).toBeInTheDocument();
    expect(screen.getByText("Enabled")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Manage billing" })).not.toBeInTheDocument();
  });

  it("does not show billing-owner instructions when no subscription exists", async () => {
    billingMocks.quoteMode = {
      automaticEnabled: false,
      canManageBilling: false,
      hasAutomaticEntitlement: false,
      hasStripeSubscription: false,
      isLoading: false,
      plan: "free",
      refresh: vi.fn(),
    };

    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));

    expect(await screen.findByText("Automatic quote access")).toBeInTheDocument();
    expect(screen.queryByText(/billing owner/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /billing|upgrade/i })).not.toBeInTheDocument();
  });

  it("directs a non-owner with an existing subscription to its billing owner", async () => {
    billingMocks.quoteMode = {
      automaticEnabled: false,
      canManageBilling: false,
      hasAutomaticEntitlement: false,
      hasStripeSubscription: true,
      isLoading: false,
      plan: "free",
      refresh: vi.fn(),
    };

    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));

    expect(
      await screen.findByText(
        "Ask your organization billing owner to manage or cancel the existing subscription.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Manage billing" })).not.toBeInTheDocument();
  });

  it("consumes a Billing Portal return marker after reopening Settings", async () => {
    window.history.replaceState({}, "", "/?billing=portal_return");

    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    expect(
      await screen.findByText(
        "Returned from billing. Any subscription changes will appear after Stripe confirms them.",
      ),
    ).toBeInTheDocument();
    expect(window.location.search).toBe("");
  });

  it("hides notification entry points when no notification controller is supplied", async () => {
    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();
    expect(screen.queryByRole("menuitem", { name: /notifications/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    await screen.findByRole("heading", { name: "Settings" });
    expect(screen.queryByRole("button", { name: /notifications/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/does not expose the Notification API/)).not.toBeInTheDocument();
  });

  it("opens the notifications panel and marks current items seen", async () => {
    const notificationCenter = makeNotificationCenter();
    render(
      <WorkspaceAccountMenu
        user={makeUser()}
        activeMembership={membership}
        notificationCenter={notificationCenter}
        onSignOut={vi.fn()}
      />,
    );

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /notifications/i }));

    expect(await screen.findByText("Browser permission")).toBeInTheDocument();
    expect(screen.getByText("1 in center")).toHaveClass("font-mono");
    expect(screen.getByText("Unseen")).toHaveClass("font-mono");
    expect(screen.getAllByText("Quote package ready").length).toBeGreaterThan(0);
    expect(notificationCenter.markAllSeen).toHaveBeenCalledTimes(1);
  });

  it("shows notification feed failures instead of an empty-state claim", async () => {
    const notificationCenter = makeNotificationCenter({
      errorMessage: "Some notifications could not be loaded. Refresh and try again.",
      items: [],
    });

    render(
      <WorkspaceAccountMenu
        user={makeUser()}
        activeMembership={membership}
        onSignOut={vi.fn()}
        notificationCenter={notificationCenter}
      />,
    );

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /notifications/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Some notifications could not be loaded");
    expect(screen.queryByText(/No matching notification records/i)).not.toBeInTheDocument();
  });

  it("requests browser permission and updates notification preferences from the panel", async () => {
    const notificationCenter = makeNotificationCenter();
    render(
      <WorkspaceAccountMenu
        user={makeUser()}
        activeMembership={membership}
        notificationCenter={notificationCenter}
        onSignOut={vi.fn()}
      />,
    );

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /notifications/i }));

    fireEvent.click(await screen.findByRole("button", { name: /allow browser notifications/i }));
    await waitFor(() => {
      expect(notificationCenter.requestBrowserPermission).toHaveBeenCalledTimes(1);
    });

    const inAppSwitch = screen.getByRole("switch", { name: "Quote package ready In-app center" });
    fireEvent.click(inAppSwitch);
    expect(notificationCenter.setChannelEnabled).toHaveBeenCalledWith("client.quote_package_ready", "inApp", false);
  });

  it("lets the user toggle seen state for an individual notification", async () => {
    const notificationCenter = makeNotificationCenter({
      allItems: [
        {
          id: "client.quote_package_ready:package-1",
          sourceEventId: "event-1",
          notificationType: "client.quote_package_ready",
          occurredAt: "2026-03-13T12:00:00.000Z",
          jobId: "job-1",
          packageId: "package-1",
          title: "Quote package ready",
          detail: "Curated quote options are available for review in this workspace.",
          tone: "active",
          isSeen: true,
        },
      ],
      items: [
        {
          id: "client.quote_package_ready:package-1",
          sourceEventId: "event-1",
          notificationType: "client.quote_package_ready",
          occurredAt: "2026-03-13T12:00:00.000Z",
          jobId: "job-1",
          packageId: "package-1",
          title: "Quote package ready",
          detail: "Curated quote options are available for review in this workspace.",
          tone: "active",
          isSeen: true,
        },
      ],
      unseenCount: 0,
    });

    render(
      <WorkspaceAccountMenu
        user={makeUser()}
        activeMembership={membership}
        notificationCenter={notificationCenter}
        onSignOut={vi.fn()}
      />,
    );

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /notifications/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Mark unseen" }));

    expect(notificationCenter.setItemSeen).toHaveBeenCalledWith("client.quote_package_ready:package-1", false);
  });

  it("opens diagnostics from the report bug action", async () => {
    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={vi.fn()} />);

    await openMainMenu();
    await openHelpSubmenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Report a bug" }));

    await waitFor(() => {
      expect(diagnosticsMocks.setDiagnosticsEnabled).toHaveBeenCalledWith(true);
      expect(diagnosticsMocks.setDiagnosticsPanelOpen).toHaveBeenCalledWith(true);
    });
  });

  it("opens a confirmation dialog before signing out", async () => {
    const onSignOut = vi.fn().mockResolvedValue(undefined);
    const onSignedOut = vi.fn();

    render(
      <WorkspaceAccountMenu
        user={makeUser()}
        activeMembership={membership}
        onSignOut={onSignOut}
        onSignedOut={onSignedOut}
      />,
    );

    expect(screen.queryByText(/sign out/i)).not.toBeInTheDocument();

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Log out" }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Are you sure you want to log out?")).toBeInTheDocument();
    expect(screen.getByText("Log out of Overdrafter as")).toBeInTheDocument();
    expect(screen.getByText("blaine@example.com?")).toBeInTheDocument();
    expect(onSignOut).not.toHaveBeenCalled();
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it("signs out after confirming from the modal", async () => {
    const onSignOut = vi.fn().mockResolvedValue(undefined);
    const onSignedOut = vi.fn();

    render(
      <WorkspaceAccountMenu
        user={makeUser()}
        activeMembership={membership}
        onSignOut={onSignOut}
        onSignedOut={onSignedOut}
      />,
    );

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Log out" }));
    fireEvent.click(await screen.findByRole("button", { name: "Log out" }));

    await waitFor(() => {
      expect(onSignOut).toHaveBeenCalledTimes(1);
      expect(onSignedOut).toHaveBeenCalledTimes(1);
    });
  });

  it("cancels logout from the modal without signing out", async () => {
    const onSignOut = vi.fn().mockResolvedValue(undefined);

    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={onSignOut} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Log out" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(onSignOut).not.toHaveBeenCalled();
  });

  it("dismisses the logout dialog when clicking outside it", async () => {
    const onSignOut = vi.fn().mockResolvedValue(undefined);

    render(<WorkspaceAccountMenu user={makeUser()} activeMembership={membership} onSignOut={onSignOut} />);

    await openMainMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Log out" }));
    await screen.findByRole("dialog");

    const overlay = document.querySelector("[data-state='open'].bg-black\\/62") as HTMLElement | null;
    expect(overlay).not.toBeNull();

    if (overlay) {
      fireEvent.pointerDown(overlay);
      fireEvent.click(overlay);
    }

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(onSignOut).not.toHaveBeenCalled();
  });
});
