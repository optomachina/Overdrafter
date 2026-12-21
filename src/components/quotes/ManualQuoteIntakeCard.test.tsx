import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PartAggregate } from "@/features/quotes/types";
import {
  ManualQuoteIntakeCard,
  type ManualQuoteCompletionTarget,
} from "./ManualQuoteIntakeCard";

const adminApiMock = vi.hoisted(() => ({
  completeAdminManualQuoteRequest: vi.fn(),
}));

const internalReviewApiMock = vi.hoisted(() => ({
  recordManualVendorQuote: vi.fn(),
  removeUnregisteredManualQuoteEvidence: vi.fn(),
  uploadManualQuoteEvidence: vi.fn(),
}));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/features/quotes/api/manual-quote-admin-api", () => ({
  completeAdminManualQuoteRequest: adminApiMock.completeAdminManualQuoteRequest,
}));

vi.mock("@/features/quotes/api/internal-review", () => ({
  recordManualVendorQuote: internalReviewApiMock.recordManualVendorQuote,
  removeUnregisteredManualQuoteEvidence:
    internalReviewApiMock.removeUnregisteredManualQuoteEvidence,
  uploadManualQuoteEvidence: internalReviewApiMock.uploadManualQuoteEvidence,
}));

vi.mock("sonner", () => ({
  toast: toastMock,
}));

function makePart(overrides: Partial<PartAggregate> = {}): PartAggregate {
  return {
    id: "part-1",
    job_id: "job-1",
    organization_id: "org-1",
    name: "Bracket",
    normalized_key: "bracket",
    cad_file_id: null,
    drawing_file_id: null,
    pdm_item_id: null,
    pdm_item_version_id: null,
    quantity: 10,
    created_at: "2026-07-30T10:00:00.000Z",
    updated_at: "2026-07-30T10:00:00.000Z",
    cadFile: null,
    drawingFile: null,
    extraction: null,
    approvedRequirement: null,
    vendorQuotes: [],
    ...overrides,
  };
}

function makeCompletionTarget(
  overrides: Partial<ManualQuoteCompletionTarget> = {},
): ManualQuoteCompletionTarget {
  return {
    requestId: "request-1",
    quoteRunId: "run-1",
    jobId: "job-1",
    requestStatus: "queued",
    quoteRunStatus: "running",
    jobStatus: "awaiting_vendor_manual_review",
    partIds: ["part-1"],
    requestedVendors: ["emachineshop"],
    isStale: false,
    staleReason: null,
    hasAal2: true,
    ...overrides,
  };
}

function renderCard(completionTarget: ManualQuoteCompletionTarget | null) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <ManualQuoteIntakeCard
        jobId="job-1"
        parts={[makePart()]}
        completionTarget={completionTarget}
      />
    </QueryClientProvider>,
  );
}

describe("ManualQuoteIntakeCard exact completion", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  beforeEach(() => {
    vi.stubEnv("VITE_ENABLE_MANUAL_LAUNCH_SUPPLIERS", "");
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "00000000-0000-4000-8000-000000000001",
    );
    adminApiMock.completeAdminManualQuoteRequest.mockResolvedValue({
      quoteRequestId: "request-1",
      quoteRunId: "run-1",
      jobId: "job-1",
      partId: "part-1",
      vendorQuoteResultId: "result-1",
      requestStatus: "received",
      quoteRunStatus: "completed",
      jobStatus: "internal_review",
      eventId: "event-1",
      replayed: false,
    });
    internalReviewApiMock.uploadManualQuoteEvidence.mockResolvedValue([]);
    internalReviewApiMock.removeUnregisteredManualQuoteEvidence.mockResolvedValue(undefined);
  });

  it("retains the original list without the manual launch flag", async () => {
    renderCard(null);
    fireEvent.click(screen.getAllByRole("combobox")[1]);
    expect(await screen.findByRole("option", { name: "Xometry" })).toBeVisible();
    expect(screen.getAllByRole("option")).toHaveLength(7);
    expect(screen.queryByRole("option", { name: /RMFG|Quickparts|OSH Cut/ })).toBeNull();
  });

  it("adds three launch suppliers without copying a link into a new RMFG quote", async () => {
    vi.stubEnv("VITE_ENABLE_MANUAL_LAUNCH_SUPPLIERS", "1");
    internalReviewApiMock.recordManualVendorQuote.mockResolvedValue({ createdNewQuoteRun: true });
    renderCard(null);
    fireEvent.change(screen.getByLabelText("Vendor quote or purchasing link"), {
      target: { value: "https://example.com/previous" },
    });
    fireEvent.click(screen.getAllByRole("combobox")[1]);
    for (const name of ["Xometry", "Fictiv", "Quickparts", "SendCutSend", "OSH Cut", "RMFG"]) {
      expect(await screen.findByRole("option", { name })).toBeVisible();
    }
    fireEvent.click(screen.getByRole("option", { name: "RMFG" }));
    const link = screen.getByLabelText("Vendor quote or purchasing link");
    expect(link).toBeDisabled();
    expect(link).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Total price (USD)"), { target: { value: "112.35" } });
    fireEvent.change(screen.getByPlaceholderText("Q-10459"), { target: { value: "SAMPLE-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Record manual quote" }));
    await waitFor(() => expect(internalReviewApiMock.recordManualVendorQuote).toHaveBeenCalledWith(
      expect.objectContaining({
        vendor: "rmfg", partId: "part-1", quoteUrl: undefined,
        offers: [expect.objectContaining({ totalPriceUsd: 112.35, quoteRef: "SAMPLE-1" })],
      }),
    ));
  });

  it.each(["RMFG", "OSH Cut"])("saves the picker name on every standalone %s offer", async (name) => {
    vi.stubEnv("VITE_ENABLE_MANUAL_LAUNCH_SUPPLIERS", "1");
    internalReviewApiMock.recordManualVendorQuote.mockResolvedValue({ createdNewQuoteRun: true });
    renderCard(null);
    fireEvent.click(screen.getAllByRole("combobox")[1]);
    fireEvent.click(await screen.findByRole("option", { name }));
    vi.mocked(crypto.randomUUID).mockReturnValueOnce("00000000-0000-4000-8000-000000000002");
    fireEvent.click(screen.getByRole("button", { name: "Add lane" }));
    screen.getAllByPlaceholderText("1250.00").forEach((input, index) => {
      fireEvent.change(input, { target: { value: String(10 + index) } });
    });
    fireEvent.click(screen.getByRole("button", { name: "Record manual quote" }));
    await waitFor(() => expect(internalReviewApiMock.recordManualVendorQuote).toHaveBeenCalledOnce());
    expect(internalReviewApiMock.recordManualVendorQuote.mock.calls[0][0].offers).toEqual([
      expect.objectContaining({ supplier: name, totalPriceUsd: 10 }),
      expect.objectContaining({ supplier: name, totalPriceUsd: 11 }),
    ]);
  });

  it.each(["0", "1"])("keeps an existing RMFG request scoped and omits guest URLs with flag %s", async (flag) => {
    vi.stubEnv("VITE_ENABLE_MANUAL_LAUNCH_SUPPLIERS", flag);
    renderCard(makeCompletionTarget({ requestedVendors: ["rmfg"] }));
    expect(screen.getAllByRole("combobox")[1]).toBeDisabled();
    expect(screen.getByLabelText("Vendor quote or purchasing link")).toBeDisabled();
    expect(screen.getByText(/Keep temporary project keys/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Operator reason"), { target: { value: "Verified" } });
    fireEvent.change(screen.getByLabelText("Total price (USD)"), { target: { value: "14" } });
    fireEvent.click(screen.getByRole("button", { name: "Complete exact request" }));
    await waitFor(() => expect(adminApiMock.completeAdminManualQuoteRequest).toHaveBeenCalledWith(
      expect.objectContaining({ vendor: "rmfg", quoteUrl: undefined }),
    ));
    expect(adminApiMock.completeAdminManualQuoteRequest.mock.calls[0][0].offers[0]).not.toHaveProperty("supplier");
  });

  it.each([
    ["1250.00", "-1"],
    ["1250.00", "0.001"],
    ["1250.00", "10000000000"],
    ["125.00", "-1"],
    ["125.00", "10.123"],
    ["125.00", "10000000000"],
    ["10", "-1"],
    ["10", "2.5"],
    ["10", "3651"],
  ])("checks input %s before uploading evidence for %s", async (placeholder, value) => {
    const { container } = renderCard(makeCompletionTarget({ requestedVendors: ["rmfg"] }));
    fireEvent.change(screen.getByLabelText("Operator reason"), { target: { value: "Reviewed" } });
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(["quote"], "quote.txt")] },
    });
    fireEvent.change(screen.getByPlaceholderText("1250.00"), { target: { value: "10.50" } });
    const field = screen.getByPlaceholderText(placeholder);
    fireEvent.change(field, { target: { value } });
    const invalid = vi.fn();
    field.addEventListener("invalid", invalid);
    fireEvent.click(screen.getByRole("button", { name: "Complete exact request" }));
    expect(invalid).toHaveBeenCalled();
    expect(internalReviewApiMock.uploadManualQuoteEvidence).not.toHaveBeenCalled();
    expect(adminApiMock.completeAdminManualQuoteRequest).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Complete exact request" }));
    await waitFor(() => expect(adminApiMock.completeAdminManualQuoteRequest).toHaveBeenCalledOnce());
    expect(internalReviewApiMock.uploadManualQuoteEvidence).toHaveBeenCalledOnce();
  });

  it("keeps a valid primary offer while correcting a later standalone offer", async () => {
    vi.mocked(crypto.randomUUID).mockReturnValueOnce("00000000-0000-4000-8000-000000000002");
    internalReviewApiMock.recordManualVendorQuote.mockResolvedValue({ createdNewQuoteRun: true });
    renderCard(null);
    fireEvent.change(screen.getByPlaceholderText("1250.00"), { target: { value: "10.50" } });
    fireEvent.click(screen.getByRole("button", { name: "Add lane" }));
    const price = screen.getAllByPlaceholderText("1250.00")[1];
    fireEvent.change(price, { target: { value: "-2" } });
    const invalid = vi.fn();
    price.addEventListener("invalid", invalid);
    fireEvent.click(screen.getByRole("button", { name: "Record manual quote" }));
    expect(invalid).toHaveBeenCalled();
    expect(internalReviewApiMock.recordManualVendorQuote).not.toHaveBeenCalled();

    fireEvent.change(price, { target: { value: "9999999999.99" } });
    fireEvent.change(screen.getAllByLabelText("Lead time (business days)")[1], {
      target: { value: "3650" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record manual quote" }));
    await waitFor(() => expect(internalReviewApiMock.recordManualVendorQuote).toHaveBeenCalledWith(
      expect.objectContaining({ offers: [
        expect.objectContaining({ totalPriceUsd: 10.5, leadTimeBusinessDays: null, unitPriceUsd: null }),
        expect.objectContaining({ totalPriceUsd: 9999999999.99, leadTimeBusinessDays: 3650 }),
      ] }),
    ));
  });

  it("rejects a missing run before uploading request evidence", async () => {
    const { container } = renderCard(makeCompletionTarget({ quoteRunId: null }));
    fireEvent.change(screen.getByLabelText("Operator reason"), { target: { value: "Reviewed" } });
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(["quote"], "quote.txt")] },
    });
    fireEvent.change(screen.getByPlaceholderText("1250.00"), { target: { value: "10.50" } });
    fireEvent.click(screen.getByRole("button", { name: "Complete exact request" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("active quote run")));
    expect(internalReviewApiMock.uploadManualQuoteEvidence).not.toHaveBeenCalled();
    expect(adminApiMock.completeAdminManualQuoteRequest).not.toHaveBeenCalled();
  });

  it.each([
    { requestId: "request-2" },
    { quoteRunId: "run-2" },
  ])("starts a clean draft when request context changes to %j", (next) => {
    const client = new QueryClient();
    const card = (target: ManualQuoteCompletionTarget) => (
      <QueryClientProvider client={client}>
        <ManualQuoteIntakeCard jobId="job-1" parts={[makePart()]} completionTarget={target} />
      </QueryClientProvider>
    );
    const { rerender, container } = render(card(makeCompletionTarget()));
    fireEvent.change(screen.getByLabelText("Operator reason"), { target: { value: "Reviewed" } });
    fireEvent.change(screen.getByLabelText("Total price (USD)"), { target: { value: "25" } });
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(["demo"], "old.txt")] },
    });
    rerender(card(makeCompletionTarget()));
    expect(screen.getByText("old.txt")).toBeInTheDocument();
    rerender(card(makeCompletionTarget(next)));
    expect(screen.getByLabelText("Operator reason")).toHaveValue("");
    expect(screen.getByLabelText("Total price (USD)")).toHaveValue(null);
    expect(screen.queryByText("old.txt")).toBeNull();
  });

  it("restores a supplier's own draft and locks editing until its save resolves", async () => {
    let finish!: () => void;
    internalReviewApiMock.recordManualVendorQuote.mockReturnValueOnce(
      new Promise((resolve) => { finish = () => resolve({ createdNewQuoteRun: true }); }),
    );
    const { container } = renderCard(null);
    const selectSupplier = async (name: string) => {
      fireEvent.click(screen.getAllByRole("combobox")[1]);
      fireEvent.click(await screen.findByRole("option", { name }));
    };
    const price = () => screen.getByLabelText("Total price (USD)");
    const link = () => screen.getByLabelText("Vendor quote or purchasing link");
    await selectSupplier("Xometry");
    fireEvent.change(price(), { target: { value: "23" } });
    fireEvent.change(link(), { target: { value: "https://example.com/demo" } });
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(["demo"], "quote.txt")] },
    });
    await selectSupplier("Fictiv");
    expect(price()).toHaveValue(null);
    expect(link()).toHaveValue("");
    expect(screen.queryByText("quote.txt")).toBeNull();
    fireEvent.change(price(), { target: { value: "35" } });
    await selectSupplier("Xometry");
    expect(price()).toHaveValue(23);
    expect(link()).toHaveValue("https://example.com/demo");
    expect(screen.getByText("quote.txt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Record manual quote" }));
    await waitFor(() => expect(price()).toBeDisabled());
    expect(screen.getAllByRole("combobox")[1]).toBeDisabled();
    finish();
    await waitFor(() => expect(screen.getAllByRole("combobox")[1]).toBeEnabled());
    expect(price()).toHaveValue(null);
    expect(internalReviewApiMock.uploadManualQuoteEvidence).toHaveBeenCalledOnce();
    await selectSupplier("Fictiv");
    expect(price()).toHaveValue(35);
  });

  it("records eMachineShop through the existing manual completion path", async () => {
    renderCard(makeCompletionTarget());

    fireEvent.change(screen.getByLabelText("Operator reason"), {
      target: { value: "Recorded eMachineShop email quote" },
    });
    fireEvent.change(screen.getByPlaceholderText("1250.00"), {
      target: { value: "640" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Complete exact request" }));

    await waitFor(() => {
      expect(adminApiMock.completeAdminManualQuoteRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          vendor: "emachineshop",
          status: "official_quote_received",
        }),
      );
    });
  });

  it("allows completion for another explicitly requested manual vendor", async () => {
    renderCard(makeCompletionTarget({ requestedVendors: ["xometry"] }));
    fireEvent.change(screen.getByLabelText("Operator reason"), {
      target: { value: "Recorded the requested Xometry quote" },
    });
    fireEvent.change(screen.getByPlaceholderText("1250.00"), {
      target: { value: "720" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Complete exact request" }));

    await waitFor(() => {
      expect(adminApiMock.completeAdminManualQuoteRequest).toHaveBeenCalledWith(
        expect.objectContaining({ vendor: "xometry" }),
      );
    });
  });

  it("keeps the vendor picker available for a legacy unscoped manual request", async () => {
    renderCard(makeCompletionTarget({ requestedVendors: [] }));

    fireEvent.click(screen.getAllByRole("combobox")[1]);
    fireEvent.click(await screen.findByRole("option", { name: "Fictiv" }));
    fireEvent.change(screen.getByLabelText("Operator reason"), {
      target: { value: "Recorded the historical Fictiv reply" },
    });
    fireEvent.change(screen.getByPlaceholderText("1250.00"), {
      target: { value: "810" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Complete exact request" }));

    await waitFor(() => {
      expect(adminApiMock.completeAdminManualQuoteRequest).toHaveBeenCalledWith(
        expect.objectContaining({ vendor: "fictiv" }),
      );
    });
  });

  it("submits the exact request/run/job lineage with a stable idempotency key", async () => {
    const uploadedArtifact = {
      artifactType: "uploaded_evidence",
      storageBucket: "quote-artifacts",
      storagePath: "manual-completions/request-1/run-1/job-1/quote.pdf",
    };
    internalReviewApiMock.uploadManualQuoteEvidence.mockResolvedValue([uploadedArtifact]);
    const { container } = renderCard(
      makeCompletionTarget({ requestedVendors: ["xometry"] }),
    );
    const evidenceFile = new File(["quote"], "Quote.PDF", { type: "application/pdf" });

    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [evidenceFile] },
    });

    fireEvent.change(screen.getByLabelText("Operator reason"), {
      target: { value: "Reviewed supplier reply" },
    });
    fireEvent.change(screen.getByPlaceholderText("1250.00"), {
      target: { value: "1499.50" },
    });
    fireEvent.change(screen.getByLabelText("Or valid for (days)"), {
      target: { value: "30" },
    });
    fireEvent.change(screen.getByLabelText("Original validity terms"), {
      target: { value: "Pricing valid for 30 calendar days" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Complete exact request" }));

    await waitFor(() => {
      expect(adminApiMock.completeAdminManualQuoteRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          quoteRequestId: "request-1",
          quoteRunId: "run-1",
          jobId: "job-1",
          partId: "part-1",
          vendor: "xometry",
          status: "official_quote_received",
          reason: "Reviewed supplier reply",
          idempotencyKey: "manual-quote-request:request-1",
          offers: [
            expect.objectContaining({
              laneLabel: "Primary offer",
              totalPriceUsd: 1499.5,
              validityDurationDays: 30,
              validitySource: "operator_duration",
              validityTerms: "Pricing valid for 30 calendar days",
            }),
          ],
        }),
      );
    });
    expect(internalReviewApiMock.uploadManualQuoteEvidence).toHaveBeenCalledWith(
      "job-1",
      [evidenceFile],
      {
        quoteRequestId: "request-1",
        quoteRunId: "run-1",
      },
    );
    expect(internalReviewApiMock.recordManualVendorQuote).not.toHaveBeenCalled();
  });

  it("captures an explicit validity date separately from the quote date", async () => {
    renderCard(makeCompletionTarget());

    fireEvent.change(screen.getByLabelText("Operator reason"), {
      target: { value: "Reviewed dated supplier quote" },
    });
    fireEvent.change(screen.getByPlaceholderText("1250.00"), {
      target: { value: "875" },
    });
    fireEvent.change(screen.getByLabelText("Quote date"), {
      target: { value: "2026-08-12" },
    });
    fireEvent.change(screen.getByLabelText("Valid until"), {
      target: { value: "2026-09-12" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Complete exact request" }));

    await waitFor(() => {
      expect(adminApiMock.completeAdminManualQuoteRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          offers: [
            expect.objectContaining({
              quoteDateIso: "2026-08-12",
              validUntilIso: "2026-09-12",
              validityDurationDays: null,
              validitySource: "operator_date",
            }),
          ],
        }),
      );
    });
  });

  it("preserves unknown validity when the vendor supplied no terms", async () => {
    renderCard(makeCompletionTarget());

    fireEvent.change(screen.getByLabelText("Operator reason"), {
      target: { value: "Vendor omitted validity" },
    });
    fireEvent.change(screen.getByPlaceholderText("1250.00"), {
      target: { value: "920" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Complete exact request" }));

    await waitFor(() => {
      expect(adminApiMock.completeAdminManualQuoteRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          offers: [
            expect.objectContaining({
              validUntilIso: null,
              validityDurationDays: null,
              validitySource: null,
              validityTerms: null,
            }),
          ],
        }),
      );
    });
  });

  it("cleans up unregistered evidence when exact completion is rejected", async () => {
    const uploadedArtifact = {
      artifactType: "uploaded_evidence",
      storageBucket: "quote-artifacts",
      storagePath: "manual-completions/request-1/run-1/job-1/quote.pdf",
    };
    internalReviewApiMock.uploadManualQuoteEvidence.mockResolvedValue([uploadedArtifact]);
    adminApiMock.completeAdminManualQuoteRequest.mockRejectedValue(
      new Error("This manual quote request is no longer active."),
    );
    const { container } = renderCard(
      makeCompletionTarget({ requestedVendors: ["xometry"] }),
    );

    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: {
        files: [new File(["quote"], "Quote.PDF", { type: "application/pdf" })],
      },
    });
    fireEvent.change(screen.getByLabelText("Operator reason"), {
      target: { value: "Reviewed supplier reply" },
    });
    fireEvent.change(screen.getByPlaceholderText("1250.00"), {
      target: { value: "1499.50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Complete exact request" }));

    await waitFor(() => {
      expect(
        internalReviewApiMock.removeUnregisteredManualQuoteEvidence,
      ).toHaveBeenCalledWith([uploadedArtifact]);
    });
  });

  it("blocks an AAL1 operator and explains that MFA is required", () => {
    renderCard(makeCompletionTarget({ hasAal2: false }));

    expect(
      screen.getByText("MFA is required before this completion can be submitted."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Complete exact request" }),
    ).toBeDisabled();
    expect(screen.getByLabelText("Operator reason")).toBeDisabled();
    expect(adminApiMock.completeAdminManualQuoteRequest).not.toHaveBeenCalled();
  });

  it("keeps a stale request disabled and surfaces the stale reason", () => {
    renderCard(
      makeCompletionTarget({
        isStale: true,
        staleReason: "This request is already canceled.",
      }),
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "This request is already canceled.",
    );
    expect(
      screen.getByRole("button", { name: "Complete exact request" }),
    ).toBeDisabled();
    expect(screen.getByLabelText("Operator reason")).toBeDisabled();
    expect(adminApiMock.completeAdminManualQuoteRequest).not.toHaveBeenCalled();
  });
});
