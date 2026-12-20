import { act, render, screen, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CadImportProgressCard, getCadImportCopy, getCadImportStep } from "./CadImportProgressCard";
import {
  beginUploadBatch,
  completeUploadBatch,
  readUploadBatchSeal,
  resetUploadBatchStoreForTests,
} from "@/features/quotes/upload-batch-store";
import type { CadImport } from "@/features/quotes/api/cad-imports-api";

const fetchImports = vi.hoisted(() => vi.fn());
vi.mock("@/features/quotes/api/cad-imports-api", () => ({ fetchJobCadImports: fetchImports }));
vi.mock("@/features/quotes/cad-package-import", () => ({
  isCadPackageImportEnabled: () => true,
  cadPackageTooLargeMessage: () => "250 MiB limit",
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); resetUploadBatchStoreForTests(); });

const base: CadImport = { id: "synthetic", sourceKind: "packgo_zip", status: "queued", partsDone: 1, partsTotal: 3, error: null };
function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  return { client, ...render(<QueryClientProvider client={client}><CadImportProgressCard jobId="job-1" /></QueryClientProvider>) };
}

describe("CAD import progress", () => {
  it("explains empty SOLIDWORKS archives", () => {
    expect(getCadImportCopy({ ...base, status: "failed", error: "no_solidworks_files" }).detail).toBe("The zip has no SOLIDWORKS parts or assemblies. Add .SLDPRT/.SLDASM files and upload it again.");
  });
  it("does not count missing members as imported when every entry was processed", () => {
    const { detail } = getCadImportCopy({ ...base, status: "partial", partsDone: 3 });
    expect(detail).toContain("Checked 3 of 3 entries.");
    expect(detail).not.toContain("parts imported");
  });
  it.each([
    ["queued", "QUEUE", "Waiting to start."],
    ["running", "RUN", "Checked 1 of 3 entries."],
    ["succeeded", "OK", "1 entry processed."],
    ["partial", "PART", "Checked 1 of 3 entries."],
    ["failed", "FAIL", "The import did not finish."],
  ] as const)("describes %s", (status, state, detail) => {
    const copy = getCadImportCopy({ ...base, status });
    expect(copy.state).toBe(state);
    expect(copy.detail).toContain(detail);
  });

  it("renders the stepped progress and the current counts for a running import", async () => {
    fetchImports.mockResolvedValue([{ ...base, status: "running" }]);
    renderCard();
    // Step 3 of 4 (building the parts list), one of three parts done: (2 + 1/3) / 4.
    expect((await screen.findByRole("progressbar")).getAttribute("value")).toBe("58");
    expect(screen.getByText("3/4 · 58%")).toBeTruthy();
    expect(screen.getByText("Building parts list", { selector: "li" }).getAttribute("aria-current")).toBe("step");
    expect(screen.getByText("Checked 1 of 3 entries.")).toBeTruthy();
  });

  it.each([
    [{ status: "queued" }, 1, 25],
    [{ status: "running", partsTotal: 0, partsDone: 0 }, 1, 25],
    [{ status: "running", partsTotal: 4, partsDone: 2 }, 2, 63],
    [{ status: "running", partsTotal: 3, partsDone: 3 }, 3, 75],
  ] as const)("maps %o to step %i at %i%%", (patch, index, percent) => {
    expect(getCadImportStep({ ...base, ...patch })).toEqual({ index, percent });
  });

  it.each(["succeeded", "partial", "failed"] as const)("has no step once %s", (status) => {
    expect(getCadImportStep({ ...base, status })).toBeNull();
  });

  it("shows a refresh error and recovers after an initial read fails", async () => {
    fetchImports.mockRejectedValueOnce(new Error("offline")).mockResolvedValue([{ ...base, status: "running" }]);
    renderCard();
    expect(await screen.findByText(/Unable to refresh/)).toBeTruthy();
    expect(await screen.findByText("Checked 1 of 3 entries.", {}, { timeout: 8000 })).toBeTruthy();
    expect(fetchImports).toHaveBeenCalledTimes(2);
  }, 10000);

  it.each(["succeeded", "partial"] as const)("invalidates cached lists and previews when the latest import becomes %s", async (status) => {
    vi.useFakeTimers();
    fetchImports.mockResolvedValueOnce([{ ...base, status: "running" }]).mockResolvedValue([{ ...base, status }]);
    const { client } = renderCard();
    for (const key of ["imported-part-collection", "job-imported-assembly", "imported-part-focus", "imported-root-kind"]) {
      client.setQueryDefaults([key], { gcTime: Infinity });
      client.setQueryData([key, "synthetic-scope"], null);
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(client.getQueryState(["job-imported-assembly", "synthetic-scope"])?.isInvalidated).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    for (const key of ["imported-part-collection", "job-imported-assembly", "imported-part-focus", "imported-root-kind"]) {
      expect(client.getQueryState([key, "synthetic-scope"])?.isInvalidated).toBe(true);
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(fetchImports).toHaveBeenCalledTimes(2);
  });

  it("shows the limit for a worker size error with details", () => {
    expect(getCadImportCopy({ ...base, status: "failed", error: "source_too_large: 262144001 bytes, over cap" }).detail).toContain("250 MiB");
  });

  describe("before the import row exists", () => {
    const EMPTY_POLL_MAX_READS = 20;
    const flush = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    it("keeps polling while an upload batch runs, then shows the queued import", async () => {
      vi.useFakeTimers();
      act(() => { beginUploadBatch(readUploadBatchSeal(), { totalGroups: 1, warnings: [], projectId: null }); });
      fetchImports.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([base]);
      renderCard();
      await flush(0);
      expect(fetchImports).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("status")).toBeNull();
      await flush(3_000);
      expect(fetchImports).toHaveBeenCalledTimes(2);
      await flush(6_000);
      expect(fetchImports).toHaveBeenCalledTimes(3);
      await flush(50);
      expect(screen.getByText("Waiting to start.")).toBeTruthy();
    });

    it("keeps polling after the batch finished when it created this job, and stops at the bound", async () => {
      vi.useFakeTimers();
      act(() => { completeUploadBatch({ jobIds: ["job-1"], projectId: null, failed: [], warnings: [] }); });
      fetchImports.mockResolvedValue([]);
      renderCard();
      await flush(60 * 60_000);
      expect(fetchImports).toHaveBeenCalledTimes(EMPTY_POLL_MAX_READS);
      await flush(60 * 60_000);
      expect(fetchImports).toHaveBeenCalledTimes(EMPTY_POLL_MAX_READS);
    });

    it("reads once when no upload could create an import for this job", async () => {
      vi.useFakeTimers();
      act(() => { completeUploadBatch({ jobIds: ["other-job"], projectId: null, failed: [], warnings: [] }); });
      fetchImports.mockResolvedValue([]);
      renderCard();
      await flush(10 * 60_000);
      expect(fetchImports).toHaveBeenCalledTimes(1);
    });
  });
});
