import { supersedePendingReceipt } from "@/features/quotes/use-quote-selection-queue";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceAccessScope } from "@/features/quotes/workspace-navigation";
import ClientPartReview from "./ClientPartReview";
import ClientProjectReview from "./ClientProjectReview";

const { api, mockUseAppSession } = vi.hoisted(() => ({
  api: {
    fetchAccessibleJobs: vi.fn(),
    fetchClientQuoteWorkspaceByJobIds: vi.fn(),
    fetchJobPartSummariesByJobIds: vi.fn(),
    fetchJobsByProject: vi.fn(),
    fetchProject: vi.fn(),
  },
  mockUseAppSession: vi.fn(),
}));

vi.mock("@/features/quotes/api", () => api);
vi.mock("@/features/quotes/api/workspace-access", () => ({
  fetchAccessibleJobs: api.fetchAccessibleJobs,
  fetchClientQuoteWorkspaceByJobIds: api.fetchClientQuoteWorkspaceByJobIds,
  fetchJobPartSummariesByJobIds: api.fetchJobPartSummariesByJobIds,
  fetchJobsByProject: api.fetchJobsByProject,
  fetchProject: api.fetchProject,
}));

vi.mock("@/hooks/use-app-session", () => ({
  useAppSession: () => mockUseAppSession(),
}));

vi.mock("@/components/quote-intelligence/QuoteIntelligenceShell", () => ({
  QuoteIntelligenceShell: ({
    children,
    sidebarContent,
  }: {
    children?: ReactNode;
    sidebarContent?: ReactNode;
  }) => (
    <div>
      <div>{sidebarContent}</div>
      <div>{children}</div>
    </div>
  ),
}));

function EditorLocation() {
  const { pathname, search } = useLocation();
  return <output>{pathname}{search}</output>;
}

function renderWithClient(component: React.ReactNode, initialEntry: string) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>{component}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("client review pages", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    mockUseAppSession.mockReturnValue({
      user: { id: "user-1", email: "client@example.com" },
      activeMembership: null,
      signOut: vi.fn(),
    });

    api.fetchAccessibleJobs.mockResolvedValue([]);
    api.fetchJobPartSummariesByJobIds.mockResolvedValue([]);
    api.fetchJobsByProject.mockResolvedValue([
      {
        id: "job-1",
        organization_id: "org-1",
        project_id: "project-1",
        selected_vendor_quote_offer_id: "offer-1",
        created_by: "user-1",
        title: "Bracket",
        description: "Project job",
        status: "quoted",
        source: "client_home",
        active_pricing_policy_id: null,
        tags: [],
        requested_quote_quantities: [10],
        requested_by_date: "2026-04-15",
        archived_at: null,
        created_at: "2026-03-01T00:00:00Z",
        updated_at: "2026-03-01T00:00:00Z",
      },
    ]);
    api.fetchProject.mockResolvedValue({
      id: "project-1",
      name: "Bracket RFQ",
      description: null,
      created_at: "2026-03-01T00:00:00Z",
      updated_at: "2026-03-01T00:00:00Z",
    });
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([
      {
        job: {
          id: "job-1",
          organization_id: "org-1",
          project_id: "project-1",
          selected_vendor_quote_offer_id: "offer-1",
          created_by: "user-1",
          title: "Bracket",
          description: "Need this soon",
          status: "quoted",
          source: "client_home",
          active_pricing_policy_id: null,
          tags: [],
          requested_quote_quantities: [10],
          requested_by_date: "2026-04-15",
          archived_at: null,
          created_at: "2026-03-01T00:00:00Z",
          updated_at: "2026-03-01T00:00:00Z",
        },
        files: [],
        summary: {
          jobId: "job-1",
          partNumber: "BRKT-001",
          revision: "A",
          description: "Bracket",
          quantity: 10,
          requestedQuoteQuantities: [10],
          requestedByDate: "2026-04-15",
          importedBatch: null,
          selectedSupplier: "Xometry",
          selectedPriceUsd: 100,
          selectedLeadTimeBusinessDays: 7,
        },
        part: {
          id: "part-1",
          job_id: "job-1",
          organization_id: "org-1",
          name: "Bracket",
          normalized_key: "bracket",
          cad_file_id: null,
          drawing_file_id: null,
          quantity: 10,
          created_at: "2026-03-01T00:00:00Z",
          updated_at: "2026-03-01T00:00:00Z",
          cadFile: null,
          drawingFile: null,
          extraction: null,
          approvedRequirement: null,
          vendorQuotes: [
            {
              id: "quote-1",
              quote_run_id: "run-1",
              part_id: "part-1",
              organization_id: "org-1",
              vendor: "xometry",
              requested_quantity: 10,
              status: "official_quote_received",
              unit_price_usd: 10,
              total_price_usd: 100,
              lead_time_business_days: 7,
              quote_url: null,
              dfm_issues: [],
              notes: [],
              raw_payload: {},
              created_at: "2026-03-01T00:00:00Z",
              updated_at: "2026-03-01T00:00:00Z",
              offers: [
                {
                  id: "offer-1",
                  vendor_quote_result_id: "quote-1",
                  organization_id: "org-1",
                  offer_key: "offer-1",
                  supplier: "X Supplier",
                  lane_label: "Standard",
                  sourcing: "USA",
                  tier: null,
                  quote_ref: null,
                  quote_date: "2026-03-01",
                  unit_price_usd: 10,
                  total_price_usd: 100,
                  lead_time_business_days: 7,
                  ship_receive_by: "2026-04-10",
                  due_date: null,
                  process: null,
                  material: null,
                  finish: null,
                  tightest_tolerance: null,
                  tolerance_source: null,
                  thread_callouts: null,
                  thread_match_notes: null,
                  notes: null,
                  sort_rank: 1,
                  raw_payload: {},
                  created_at: "2026-03-01T00:00:00Z",
                  updated_at: "2026-03-01T00:00:00Z",
                },
              ],
              artifacts: [],
            },
          ],
        },
        projectIds: ["project-1"],
        drawingPreview: { pageCount: 0, thumbnail: null, pages: [] },
        latestQuoteRequest: null,
        latestQuoteRun: null,
      },
    ]);
  });

  const openReview = (client: QueryClient, view: "part" | "project") => render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[view === "part" ? "/parts/job-1/review" : "/projects/project-1/review"]}>
        <Routes><Route path={view === "part" ? "/parts/:jobId/review" : "/projects/:projectId/review"}
          element={view === "part" ? <ClientPartReview /> : <ClientProjectReview />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  for (const scope of ["part", "project"] as const) {
    it.each(["old id", "other option", "other publication", "missing row", "read failed"])(
      `${scope} review waits for the acknowledged receipt (%s)`, async (reason) => {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const [item] = await api.fetchClientQuoteWorkspaceByJobIds();
        const [job] = await api.fetchJobsByProject();
        const access = createWorkspaceAccessScope({ userId: "user-1" });
        const receipt = { id: "new", package_id: "package-1", option_id: "option-A" };
        supersedePendingReceipt(client, access, job.id, receipt);
        item.publishedQuoteOptions = [{
          id: "option-A", package_id: "package-1", requested_quantity: 10, source_vendor_quote_offer_id: "offer-1",
          published_price_usd: 150, label: "Lowest cost", lead_time_business_days: 7, created_at: "2026-03-01T00:00:00Z",
        }];
        item.publishedQuotePackageId = "package-1";
        item.publishedQuoteSelection = receipt;
        const stale = { ...item, publishedQuoteSelection: { ...receipt, id: "old" } };
        if (reason === "other option") stale.publishedQuoteSelection = { ...receipt, option_id: "other" };
        if (reason === "other publication") Object.assign(stale, { publishedQuotePackageId: "other", publishedQuoteSelection: receipt });
        const other = { ...item, job: { ...job, id: "job-2" }, publishedQuoteSelection: null, publishedQuoteOptions: [], publishedQuotePackageId: null };
        if (scope === "project") api.fetchJobsByProject.mockResolvedValue([job, other.job]);
        const rest = scope === "project" ? [other] : [];
        const staleRows = reason === "missing row" ? rest : [stale, ...rest];
        api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue(staleRows);
        if (reason === "read failed") api.fetchClientQuoteWorkspaceByJobIds.mockRejectedValueOnce(new Error("Read failed"));
        const page = openReview(client, scope);
        const refresh = () => screen.findByRole("button", { name: "Refresh saved choice" });
        await waitFor(() => expect(client.isFetching()).toBe(0));
        expect(screen.queryByRole("button", { name: "Review handoff" })).not.toBeInTheDocument();
        expect(screen.queryByText("Xometry")).not.toBeInTheDocument();
        expect(screen.queryByText(/\$150\.00/)).not.toBeInTheDocument();
        fireEvent.click(await refresh());
        await waitFor(() => expect(client.isFetching()).toBe(0));
        expect(screen.getByText("Review on hold")).toBeVisible();
        api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
        fireEvent.click(await refresh());
        expect(await screen.findByRole("button", { name: "Review handoff" })).toBeEnabled();
        expect(screen.getAllByText(/\$150\.00/).length).toBeGreaterThan(0);
        if (reason === "old id") {
          page.unmount();
          api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([stale]);
          openReview(client, scope === "part" ? "project" : "part");
          expect(await refresh()).toBeVisible();
          expect(screen.queryByRole("button", { name: "Review handoff" })).not.toBeInTheDocument();
        }
      },
    );

    it.each(["package", "another buyer", "another org", "another job", "historical note", "newer edit", "older response", "new package"])(
      `${scope} review isolates the expected receipt for %s`, async (reason) => {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const [item] = await api.fetchClientQuoteWorkspaceByJobIds();
        const access = createWorkspaceAccessScope({ userId: "user-1" });
        const current = { id: "current", package_id: "package-1", option_id: "option-A" };
        item.publishedQuoteOptions = [{
          id: "option-A", package_id: "package-1", requested_quantity: 10, source_vendor_quote_offer_id: "offer-1",
          published_price_usd: 150, label: "Lowest cost", lead_time_business_days: 7, created_at: "2026-03-01T00:00:00Z",
        }];
        item.publishedQuotePackageId = current.package_id;
        item.publishedQuoteSelection = current;
        const previous = { ...current, id: "previous" };
        if (reason === "older response") {
          supersedePendingReceipt(client, access, "job-1", { ...current, package_id: "newer" });
        } else if (reason === "new package") {
          item.previousPublishedQuotePackageIds = ["older"];
          supersedePendingReceipt(client, access, "job-1", { ...previous, package_id: "older" });
          supersedePendingReceipt(client, access, "job-1", current);
        } else if (reason === "historical note") {
          item.previousPublishedQuotePackageIds = ["older"];
          supersedePendingReceipt(client, access, "job-1", current);
          supersedePendingReceipt(client, access, "job-1", { ...previous, package_id: "older" });
        } else if (reason === "newer edit") {
          supersedePendingReceipt(client, access, "job-1", previous);
          supersedePendingReceipt(client, access, "job-1", current);
        } else {
          const savedScope = createWorkspaceAccessScope({
            userId: reason === "another buyer" ? "other" : "user-1",
            organizationId: reason === "another org" ? "other" : null,
          });
          supersedePendingReceipt(client, savedScope, reason === "another job" ? "other" : "job-1", previous);
        }
        openReview(client, scope);
        if (reason === "package" || reason === "older response") {
          await waitFor(() => expect(client.isFetching()).toBe(0));
          expect(await screen.findByRole("button", { name: "Refresh saved choice" })).toBeEnabled();
          expect(screen.queryByRole("button", { name: "Review handoff" })).not.toBeInTheDocument();
        } else {
          await waitFor(() => expect(screen.getByRole("button", { name: "Review handoff" })).toBeEnabled());
          expect(screen.getAllByText(/\$150\.00/).length).toBeGreaterThan(0);
        }
      },
    );

    it.each([true, false])(`${scope} Back to edit preserves iPhone mode only (hold: %s)`, async (held) => {
      const editor = scope === "part" ? "/parts/job-1" : "/projects/project-1";
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      if (held) {
        client.setQueryData(["uncertain-quote-saves", createWorkspaceAccessScope({ userId: "user-1" })], ["job-1"]);
      }
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[`${editor}/review?app=ios&other=discard`]}>
            <Routes>
              <Route path={scope === "part" ? "/parts/:jobId/review" : "/projects/:projectId/review"}
                element={scope === "part" ? <ClientPartReview /> : <ClientProjectReview />} />
              <Route path={editor} element={<EditorLocation />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      if (held) await screen.findByText(/last quote change could not be confirmed/i);
      fireEvent.click(await screen.findByRole("button", { name: /back to edit/i }));
      expect(screen.getByText(`${editor}?app=ios`)).toBeInTheDocument();
    });

    it.each([
      ["user-1", "job-1", true],
      ["user-1", "job-2", false],
      ["user-2", "job-1", false],
    ] as const)(`${scope} review respects an uncertain choice for %s on %s`, async (userId, heldJob, held) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      client.setQueryData(["uncertain-quote-saves", createWorkspaceAccessScope({ userId })], [heldJob]);
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[scope === "part" ? "/parts/job-1/review" : "/projects/project-1/review"]}>
            <Routes><Route path={scope === "part" ? "/parts/:jobId/review" : "/projects/:projectId/review"}
              element={scope === "part" ? <ClientPartReview /> : <ClientProjectReview />} /></Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      if (held) {
        await screen.findByText(/last quote change could not be confirmed/i);
        expect(screen.getByRole("button", { name: /back to edit/i })).toBeEnabled();
        expect(screen.queryByRole("button", { name: /review handoff/i })).not.toBeInTheDocument();
        expect(screen.queryByText("Xometry")).not.toBeInTheDocument();
        expect(screen.queryByText(/\$100\.00/)).not.toBeInTheDocument();
      } else {
        const button = await screen.findByRole("button", { name: /review handoff/i });
        await waitFor(() => expect(button).toBeEnabled());
      }
    });

    it.each([false, true])(`${scope} review scrolls and focuses the release check on every request (reduced motion: %s)`, async (reducedMotion) => {
      const matchMedia = vi.spyOn(window, "matchMedia").mockReturnValue({ matches: reducedMotion } as MediaQueryList);
      renderWithClient(
        <Routes><Route path={scope === "part" ? "/parts/:jobId/review" : "/projects/:projectId/review"} element={scope === "part" ? <ClientPartReview /> : <ClientProjectReview />} /></Routes>,
        scope === "part" ? "/parts/job-1/review" : "/projects/project-1/review",
      );
      const button = await screen.findByRole("button", { name: /review handoff/i });
      await waitFor(() => expect(button).toBeEnabled());
      expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
      fireEvent.click(button);
      const heading = screen.getByRole("heading", { name: "More procurement detail is still needed" });
      expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
      expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts[0]).toBe(heading);
      expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: reducedMotion ? "instant" : "smooth" });
      expect(heading).toHaveFocus();
      expect(matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
      fireEvent.click(button);
      expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(2);
      expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts[1]).toBe(heading);
      expect(heading).toHaveFocus();
    });

    it(`${scope} review separates estimated shipping from unquoted transit`, async ({ onTestFinished }) => {
      // Friday at noon in the same local zone the comparison uses.
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 2, 13, 12) });
      onTestFinished(() => { vi.useRealTimers(); });
      const [item] = await api.fetchClientQuoteWorkspaceByJobIds();
      const offer = item.part.vendorQuotes[0].offers[0];
      Object.assign(offer, { ship_receive_by: null, due_date: null, lead_time_business_days: 1 });
      api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
      openReview(new QueryClient({ defaultOptions: { queries: { retry: false } } }), scope);
      expect(await screen.findByText("Xometry")).toBeInTheDocument();
      expect(screen.getByText("Est. ship date Mon, Mar 16, 2026")).toBeInTheDocument();
      expect(screen.getByText("Lead time 1 business day · Transit not quoted")).toBeInTheDocument();
      expect(screen.queryByText(/Quoted delivery|Est\. delivery/)).not.toBeInTheDocument();
    });

    it.each([["2001-01-03", 0], [null, null]] as const)(
      `${scope} review does not invent a delivery date for %s and %s lead days`,
      async (date, days) => {
        const [item] = await api.fetchClientQuoteWorkspaceByJobIds();
        Object.assign(item.part.vendorQuotes[0].offers[0], {
          ship_receive_by: date, due_date: null, lead_time_business_days: days,
        });
        api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
        openReview(new QueryClient({ defaultOptions: { queries: { retry: false } } }), scope);
        expect(await screen.findByText("Xometry")).toBeInTheDocument();
        expect(screen.getByText("Arrival unknown")).toBeInTheDocument();
        expect(screen.queryByText(/2001-01-03|Est\. ship date|Quoted delivery/)).not.toBeInTheDocument();
        if (days === 0) {
          expect(screen.getByText("Lead time 0 business days")).toBeInTheDocument();
        } else {
          expect(screen.queryByText(/business days?/)).not.toBeInTheDocument();
        }
      },
    );

    for (const oldPointer of ["offer-1", null]) {
      it(`${scope} review uses the published selection and marked-up price with legacy pointer ${oldPointer}`, async () => {
        const [item] = await api.fetchClientQuoteWorkspaceByJobIds();
        item.job.selected_vendor_quote_offer_id = oldPointer;
        const quote = item.part.vendorQuotes[0];
        item.part.vendorQuotes.push({ ...quote, id: "quote-2", vendor: "protolabs", offers: [{ ...quote.offers[0], id: "offer-2", vendor_quote_result_id: "quote-2", supplier: "P Supplier", total_price_usd: 125, ship_receive_by: "2099-04-10" }] });
        item.publishedQuoteOptions = ["A", "B"].map((suffix, index) => ({
          id: `option-${suffix}`, package_id: "package-1", requested_quantity: 10,
          source_vendor_quote_offer_id: `offer-${index + 1}`, published_price_usd: index ? 150 : 100,
          label: index ? "Fastest delivery" : "Lowest cost", lead_time_business_days: index ? 3 : 7,
          created_at: "2026-03-01T00:00:00Z",
        }));
        item.publishedQuoteSelection = { option_id: "option-B" };
        api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
        renderWithClient(
          <Routes><Route path={scope === "part" ? "/parts/:jobId/review" : "/projects/:projectId/review"} element={scope === "part" ? <ClientPartReview /> : <ClientProjectReview />} /></Routes>,
          scope === "part" ? "/parts/job-1/review" : "/projects/project-1/review",
        );
        expect(await screen.findByText("Protolabs")).toBeInTheDocument();
        expect(screen.getByText("Quoted delivery Fri, Apr 10, 2099")).toBeInTheDocument();
        expect(screen.getByText("Lead time 3 business days")).toBeInTheDocument();
        expect(screen.queryByText(/7 business days/)).not.toBeInTheDocument();
        expect(screen.queryByText("2099-04-10")).not.toBeInTheDocument();
        expect(screen.getAllByText(/\$150\.00/).length).toBeGreaterThan(0);
        expect(screen.queryByText(/\$100\.00|\$125\.00/)).not.toBeInTheDocument();
        expect(screen.queryByText(/No current quote is selected|No quote selected/)).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: /review handoff/i })).toBeEnabled();
      });
    }

    it.each([null, "offer-gone"])(`${scope} review asks for a quote before publication (pointer: %s)`, async (pointer) => {
      const [item] = await api.fetchClientQuoteWorkspaceByJobIds();
      item.job.selected_vendor_quote_offer_id = pointer;
      item.publishedQuoteOptions = [];
      item.publishedQuoteSelection = null;
      api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
      renderWithClient(
        <Routes><Route path={scope === "part" ? "/parts/:jobId/review" : "/projects/:projectId/review"} element={scope === "part" ? <ClientPartReview /> : <ClientProjectReview />} /></Routes>,
        scope === "part" ? "/parts/job-1/review" : "/projects/project-1/review",
      );
      expect(await screen.findByText(/Choose a quote to continue/)).toBeInTheDocument();
      expect(screen.queryByText(/Choose a package option to continue/)).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /review handoff/i })).toBeDisabled();
    });

    it(`${scope} review does not treat a pre-publication pick as a package selection`, async () => {
      const [item] = await api.fetchClientQuoteWorkspaceByJobIds();
      item.publishedQuoteOptions = [{ id: "option-A", package_id: "package-1", source_vendor_quote_offer_id: "offer-1", requested_quantity: 10, published_price_usd: 150, lead_time_business_days: 7, created_at: "2026-03-01T00:00:00Z" }];
      item.publishedQuoteSelection = null;
      api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([item]);
      renderWithClient(
        <Routes><Route path={scope === "part" ? "/parts/:jobId/review" : "/projects/:projectId/review"} element={scope === "part" ? <ClientPartReview /> : <ClientProjectReview />} /></Routes>,
        scope === "part" ? "/parts/job-1/review" : "/projects/project-1/review",
      );
      expect((await screen.findAllByText(/No current quote is selected|No quote selected/)).length).toBeGreaterThan(0);
      expect(screen.getByRole("button", { name: /review handoff/i })).toBeDisabled();
      expect(screen.getByText(/Choose a package option to continue/)).toBeInTheDocument();
    });
  }

  it("renders the part review summary with structured procurement handoff state", async () => {
    renderWithClient(
      <Routes>
        <Route path="/parts/:jobId/review" element={<ClientPartReview />} />
        <Route path="/parts/:jobId" element={<div>Part Edit</div>} />
      </Routes>,
      "/parts/job-1/review",
    );

    await waitFor(() => {
      expect(screen.getByText("Selected option")).toBeInTheDocument();
    });

    expect(screen.getByText("Xometry")).toBeInTheDocument();
    expect(screen.getByText("Request context")).toBeInTheDocument();
    expect(screen.getByText("Need this soon")).toBeInTheDocument();
    expect(screen.getByText("$100.00")).toBeInTheDocument();
    expect(screen.getByText("Procurement handoff")).toBeInTheDocument();
    expect(screen.queryByText(/Checkout backend wiring is not available/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/ship-to contact/i), {
      target: { value: "Jamie Buyer" },
    });
    fireEvent.change(screen.getByLabelText(/ship-to location/i), {
      target: { value: "Phoenix, AZ" },
    });
    fireEvent.change(screen.getByLabelText(/billing contact name/i), {
      target: { value: "Jordan Procure" },
    });
    fireEvent.change(screen.getByLabelText(/billing contact email/i), {
      target: { value: "buyer@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /PO required/i }));
    fireEvent.click(screen.getByRole("button", { name: /review handoff/i }));

    expect(await screen.findByText(/manual release coordination/i)).toBeInTheDocument();
    expect(screen.getByText("Jamie Buyer · Phoenix, AZ")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /back to edit/i }));
    expect(await screen.findByText("Part Edit")).toBeInTheDocument();
  });

  it("blocks procurement handoff when the persisted offer was invalidated", async () => {
    const [workspaceItem] = await api.fetchClientQuoteWorkspaceByJobIds();
    workspaceItem.part.vendorQuotes[0].offers[0].invalidated_at =
      "2026-03-02T00:00:00Z";
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([workspaceItem]);

    renderWithClient(
      <Routes>
        <Route path="/parts/:jobId/review" element={<ClientPartReview />} />
      </Routes>,
      "/parts/job-1/review",
    );

    expect(
      await screen.findByText(/No current quote is selected/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /review handoff/i })).toBeDisabled();
  });

  it("renders the project review summary with the same procurement handoff model", async () => {
    renderWithClient(
      <Routes>
        <Route path="/projects/:projectId/review" element={<ClientProjectReview />} />
      </Routes>,
      "/projects/project-1/review",
    );

    await waitFor(() => {
      expect(screen.getByText("Line items")).toBeInTheDocument();
    });

    expect(screen.getAllByText("Bracket RFQ").length).toBeGreaterThanOrEqual(1);
    const total = screen.getByText("Selected total").parentElement!;
    const line = screen.getByText("Xometry").parentElement!;
    expect(within(total).getByText("$100.00")).toBeInTheDocument();
    expect(within(line).getByText("$100.00")).toBeInTheDocument();
    expect(screen.getByText("Procurement handoff")).toBeInTheDocument();
    expect(
      screen.getByText(/captures shipping, billing, and PO context for OverDrafter follow-up/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Placeholder surface for shipping method, billing, and purchase-order collection/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/ship-to contact/i), {
      target: { value: "Jamie Buyer" },
    });
    fireEvent.change(screen.getByLabelText(/ship-to location/i), {
      target: { value: "Phoenix, AZ" },
    });
    fireEvent.change(screen.getByLabelText(/billing contact name/i), {
      target: { value: "Jordan Procure" },
    });
    fireEvent.change(screen.getByLabelText(/billing contact email/i), {
      target: { value: "buyer@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /review handoff/i }));

    expect(await screen.findByText(/ready for manual release coordination/i)).toBeInTheDocument();
    expect(screen.getByText(/no manufacturing payment is collected here/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /proceed to payment/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/authorize a card payment/i)).not.toBeInTheDocument();
  });


  it("keeps an invalid billing email out of the ready part handoff", async () => {
    renderWithClient(
      <Routes><Route path="/parts/:jobId/review" element={<ClientPartReview />} /></Routes>,
      "/parts/job-1/review",
    );
    await screen.findByLabelText(/ship-to contact/i);
    for (const [label, value] of [
      [/ship-to contact/i, "Buyer"], [/ship-to location/i, "Austin"],
      [/billing contact name/i, "Buyer"], [/billing contact email/i, "not-an-email"],
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    expect(screen.getByLabelText(/billing contact email/i)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/billing contact email/i)).toHaveAccessibleDescription(/Enter a valid billing contact email/);
    fireEvent.click(screen.getByRole("button", { name: /review handoff/i }));
    expect(screen.getByRole("heading", { name: "More procurement detail is still needed" })).toBeInTheDocument();
    expect(screen.getByText("Missing: a valid billing contact email.")).toBeInTheDocument();
    expect(screen.queryByText(/ready for manual release coordination/i)).not.toBeInTheDocument();
  });

  it("keeps an invalid billing email out of the ready project handoff", async () => {
    renderWithClient(
      <Routes><Route path="/projects/:projectId/review" element={<ClientProjectReview />} /></Routes>,
      "/projects/project-1/review",
    );
    await screen.findByLabelText(/ship-to contact/i);
    for (const [label, value] of [
      [/ship-to contact/i, "Buyer"], [/ship-to location/i, "Austin"],
      [/billing contact name/i, "Buyer"], [/billing contact email/i, "buyer..name@example.com"],
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    expect(screen.getByLabelText(/billing contact email/i)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/billing contact email/i)).toHaveAccessibleDescription(/Enter a valid billing contact email/);
    fireEvent.click(screen.getByRole("button", { name: /review handoff/i }));
    expect(screen.getByRole("heading", { name: "More procurement detail is still needed" })).toBeInTheDocument();
    expect(screen.getByText("Missing: a valid billing contact email.")).toBeInTheDocument();
    expect(screen.queryByText(/ready for manual release coordination/i)).not.toBeInTheDocument();
  });

  it("holds the protected review route during auth initialization instead of redirecting", () => {
    mockUseAppSession.mockReturnValue({
      user: null,
      activeMembership: null,
      signOut: vi.fn(),
      isAuthInitializing: true,
    });

    renderWithClient(
      <Routes>
        <Route path="/parts/:jobId/review" element={<ClientPartReview />} />
        <Route path="/" element={<div>Signed Out Home</div>} />
      </Routes>,
      "/parts/job-1/review",
    );

    expect(screen.getByText("Restoring your review session.")).toBeInTheDocument();
    expect(screen.queryByText("Signed Out Home")).not.toBeInTheDocument();
  });
});
