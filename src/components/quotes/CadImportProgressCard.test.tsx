import { render, screen, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CadImportProgressCard, getCadImportCopy } from "./CadImportProgressCard";
import type { CadImport } from "@/features/quotes/api/cad-imports-api";

const fetchImports = vi.hoisted(() => vi.fn());
vi.mock("@/features/quotes/api/cad-imports-api", () => ({ fetchJobCadImports: fetchImports }));
vi.mock("@/features/quotes/cad-package-import", () => ({
  isCadPackageImportEnabled: () => true,
  cadPackageTooLargeMessage: () => "250 MiB limit",
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const base: CadImport = { id: "synthetic", sourceKind: "packgo_zip", status: "queued", partsDone: 1, partsTotal: 3, error: null };
function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  return render(<QueryClientProvider client={client}><CadImportProgressCard jobId="job-1" /></QueryClientProvider>);
}

describe("CAD import progress", () => {
  it.each([
    ["queued", "QUEUE", "Waiting to start."],
    ["running", "RUN", "1 of 3 parts imported."],
    ["succeeded", "OK", "1 parts imported."],
    ["partial", "PART", "1 of 3 parts imported."],
    ["failed", "FAIL", "The import did not finish."],
  ] as const)("describes %s", (status, state, detail) => {
    const copy = getCadImportCopy({ ...base, status });
    expect(copy.state).toBe(state);
    expect(copy.detail).toContain(detail);
  });

  it("renders a progress bar and the current counts for a running import", async () => {
    fetchImports.mockResolvedValue([{ ...base, status: "running" }]);
    renderCard();
    expect((await screen.findByRole("progressbar")).getAttribute("value")).toBe("1");
  });

  it("shows a refresh error and recovers after an initial read fails", async () => {
    fetchImports.mockRejectedValueOnce(new Error("offline")).mockResolvedValue([{ ...base, status: "running" }]);
    renderCard();
    expect(await screen.findByText(/Unable to refresh/)).toBeTruthy();
    expect(await screen.findByText("1 of 3 parts imported.", {}, { timeout: 8000 })).toBeTruthy();
    expect(fetchImports).toHaveBeenCalledTimes(2);
  }, 10000);

  it("shows the limit for a worker size error with details", () => {
    expect(getCadImportCopy({ ...base, status: "failed", error: "source_too_large: 262144001 bytes, over cap" }).detail).toContain("250 MiB");
  });
});
