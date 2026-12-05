import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UploadBatchOutcome } from "./UploadBatchOutcome";
import { CadImportProgressCard } from "@/components/quotes/CadImportProgressCard";
import {
  beginUploadBatch,
  clearUploadBatch,
  completeUploadBatch,
  navigationPathAfterUploadBatch,
  readUploadBatchSeal,
  pathAfterUploadBatch,
  getUploadBatchSnapshot,
  publishUploadBatchProgress,
  resetUploadBatchStoreForTests,
  uploadLocationKey,
} from "./upload-batch-store";

const requestImport = vi.hoisted(() => vi.fn());
const resolveUpload = vi.hoisted(() => vi.fn());
const fetchImports = vi.hoisted(() => vi.fn());
vi.mock("@/features/quotes/api/cad-imports-api", () => ({
  requestCadPackageImport: requestImport,
  findUploadedCadPackage: resolveUpload,
  fetchJobCadImports: fetchImports,
}));
vi.mock("@/features/quotes/cad-package-import", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/quotes/cad-package-import")>()),
  isCadPackageImportEnabled: () => true,
}));

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderOutcome() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <UploadBatchOutcome />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("UploadBatchOutcome", () => {
  afterEach(() => {
    cleanup();
    resetUploadBatchStoreForTests();
  });

  it("shows a partial batch and opens the picker on that project", () => {
    act(() => {
      completeUploadBatch({
      jobIds: ["job-1", "job-2", "job-3"],
      projectId: "project-9",
      failed: [
        { fileNames: ["d.SLDPRT"], reason: "dropped" },
        { fileNames: ["e.SLDPRT"], reason: "dropped" },
      ],
      warnings: ["X.SLDASM and X.STEP share a name and were grouped into one part."],
    });
    });

    renderOutcome();

    expect(screen.getByRole("status", { name: "Upload result" })).toHaveTextContent(
      "Uploaded 3 of 5. 2 didn't finish: d.SLDPRT (dropped); e.SLDPRT (dropped)",
    );
    expect(screen.getByText("X.SLDASM and X.STEP share a name and were grouped into one part.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Add them to this project" }));

    expect(screen.getByTestId("location")).toHaveTextContent("/projects/project-9?addParts=1");
  });

  it("retries the stored import and retains the action if retry fails", async () => {
    requestImport.mockReset().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("import-1");
    act(() => {
      const id = beginUploadBatch(readUploadBatchSeal(), { totalGroups: 1, projectId: null, warnings: [] });
      completeUploadBatch({ jobIds: ["job-1"], projectId: null, warnings: [], failed: [
        { fileNames: ["assembly.zip"], reason: "request failed", retryImport: { jobFileId: "file-1", kind: "packgo_zip" } },
      ] }, id ?? 0);
    });
    renderOutcome();
    fireEvent.click(screen.getByRole("button", { name: "Retry import" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Please retry");
    fireEvent.click(screen.getByRole("button", { name: "Retry import" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry import" })).toBeNull());
    expect(requestImport).toHaveBeenCalledTimes(2);
    expect(requestImport).toHaveBeenLastCalledWith("file-1", "packgo_zip");
    expect(getUploadBatchSnapshot()?.result.jobIds).toEqual(["job-1"]);
  });

  it("resolves an uncertain finalize when Retry import is clicked", async () => {
    resolveUpload.mockReset().mockResolvedValue("stored-file");
    requestImport.mockReset().mockResolvedValue("import-1");
    act(() => completeUploadBatch({ jobIds: ["job-1"], projectId: null, warnings: [], failed: [{
      fileNames: ["assembly.zip"], reason: "timeout", retryImport: {
        jobFileId: null, jobId: "job-1", contentSha256: "hash", fileName: "assembly.zip", kind: "packgo_zip",
        file: new File(["PK"], "assembly.zip"),
      },
    }] }));
    renderOutcome();
    fireEvent.click(screen.getByRole("button", { name: "Retry import" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry import" })).toBeNull());
    expect(resolveUpload).toHaveBeenCalledWith("job-1", "hash", "assembly.zip");
    expect(requestImport).toHaveBeenCalledExactlyOnceWith("stored-file", "packgo_zip");
  });

  it("renders and retries without a QueryClientProvider, as DiagnosticsBootstrap mounts it", async () => {
    requestImport.mockReset().mockResolvedValue("import-1");
    act(() => completeUploadBatch({ jobIds: ["job-1"], projectId: null, warnings: [], failed: [
      { fileNames: ["assembly.zip"], reason: "request failed", retryImport: { jobFileId: "file-1", kind: "packgo_zip" } },
    ] }));
    render(
      <MemoryRouter>
        <UploadBatchOutcome />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry import" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry import" })).toBeNull());
    expect(requestImport).toHaveBeenCalledExactlyOnceWith("file-1", "packgo_zip");
  });

  it("refreshes the import cards after a retry when a QueryClient exists", async () => {
    requestImport.mockReset().mockResolvedValue("import-1");
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    act(() => completeUploadBatch({ jobIds: ["job-1"], projectId: null, warnings: [], failed: [
      { fileNames: ["assembly.zip"], reason: "request failed", retryImport: { jobFileId: "file-1", kind: "packgo_zip" } },
    ] }));
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <UploadBatchOutcome />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry import" }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["job-cad-imports"] }));
  });

  it("refreshes an open import card for a job the finished batch queued", async () => {
    fetchImports.mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ id: "import-1", sourceKind: "packgo_zip", status: "queued", partsTotal: 0, partsDone: 0, error: null }]);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <CadImportProgressCard jobId="job-1" />
          <UploadBatchOutcome />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(fetchImports).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("status", { name: "Assembly import" })).toBeNull();
    // No timers advance: only the completion can trigger this read, well before the slow poll.
    act(() => completeUploadBatch({ jobIds: ["job-1"], projectId: null, warnings: [], failed: [] }));
    expect(await screen.findByText("Waiting to start.")).toBeInTheDocument();
    expect(fetchImports).toHaveBeenCalledTimes(2);
  });

  it("keeps a running batch visible and hides the add action until it finishes", () => {
    act(() => {
      const batchId = beginUploadBatch(readUploadBatchSeal(), {
        totalGroups: 5,
        warnings: [],
        projectId: "project-9",
      });
      publishUploadBatchProgress(batchId ?? 0, {
        finishedGroups: 2,
        projectId: "project-9",
        jobIds: ["job-1", "job-2"],
        failed: [],
      });
    });

    renderOutcome();

    expect(screen.getByRole("status", { name: "Upload result" })).toHaveTextContent("Uploading 2 of 5...");
    expect(screen.queryByRole("button", { name: "Add them to this project" })).toBeNull();

    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);

    act(() => {
      completeUploadBatch({
        jobIds: ["job-1", "job-2"],
        projectId: "project-9",
        failed: [],
        warnings: [],
      });
    });

    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it("does not offer a new project when the batch has nowhere to add the files", () => {
    act(() => {
      completeUploadBatch({
        jobIds: [],
        projectId: null,
        failed: [{ fileNames: ["a.step"], reason: "dropped" }],
        warnings: [],
      });
    });

    renderOutcome();

    expect(screen.getByRole("status", { name: "Upload result" })).toHaveTextContent(
      "Uploaded 0 of 1. 1 didn't finish: a.step (dropped)",
    );
    expect(screen.queryByRole("button", { name: "Add them to this project" })).toBeNull();
  });
});

describe("upload batch identity", () => {
  afterEach(() => {
    resetUploadBatchStoreForTests();
  });

  it("ignores a batch that finished after a newer one started or the banner was cleared", () => {
    const first = beginUploadBatch(readUploadBatchSeal(), {
      totalGroups: 2,
      warnings: [],
      projectId: "project-old",
    });
    const second = beginUploadBatch(readUploadBatchSeal(), {
      totalGroups: 1,
      warnings: [],
      projectId: "project-new",
    });
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    publishUploadBatchProgress(first ?? 0, {
      finishedGroups: 1,
      projectId: "project-old",
      jobIds: ["job-old"],
      failed: [],
    });
    completeUploadBatch({
      jobIds: ["job-old"],
      projectId: "project-old",
      failed: [],
      warnings: [],
    }, first ?? 0);

    expect(getUploadBatchSnapshot()).toMatchObject({
      phase: "running",
      totalGroups: 1,
      result: { projectId: "project-new", jobIds: [] },
    });

    clearUploadBatch();
    completeUploadBatch({
      jobIds: ["job-new"],
      projectId: "project-new",
      failed: [],
      warnings: [],
    }, second ?? 0);
    expect(getUploadBatchSnapshot()).toBeNull();
  });
});

describe("upload batch navigation", () => {
  it("stays put when every group failed, and opens the project when some of a batch failed", () => {
    expect(pathAfterUploadBatch({ jobIds: [], projectId: "project-1", failed: [{}] })).toBeNull();
    expect(pathAfterUploadBatch({
      jobIds: ["job-1"],
      projectId: "project-1",
      failed: [{}],
    })).toBe("/projects/project-1");
    expect(pathAfterUploadBatch({ jobIds: ["job-1", "job-2"], projectId: "project-1", failed: [] })).toBe(
      "/projects/project-1",
    );
    expect(pathAfterUploadBatch({ jobIds: ["job-1"], projectId: null, failed: [] })).toBe("/parts/job-1");
  });

  it("does not send the user back after they have navigated away", () => {
    expect(navigationPathAfterUploadBatch(
      { jobIds: ["job-1"], projectId: "project-1", failed: [] },
      `${uploadLocationKey()}left`,
    )).toBeNull();
    expect(navigationPathAfterUploadBatch(
      { jobIds: ["job-1"], projectId: null, failed: [] },
      uploadLocationKey(),
    )).toBe("/parts/job-1");
  });
});
