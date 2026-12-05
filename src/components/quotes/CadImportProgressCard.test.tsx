import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CadImportProgressCard, getCadImportCopy } from "./CadImportProgressCard";
import type { CadImport } from "@/features/quotes/api/cad-imports-api";

const query = vi.hoisted(() => ({ data: [] as CadImport[] }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => query }));
vi.mock("@/features/quotes/cad-package-import", () => ({
  isCadPackageImportEnabled: () => true,
  cadPackageTooLargeMessage: () => "250 MiB limit",
}));
afterEach(cleanup);

describe("CAD import progress", () => {
  const base: CadImport = { id: "synthetic", sourceKind: "packgo_zip", status: "queued", partsDone: 1, partsTotal: 3, error: null };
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

  it("renders a progress bar and the current counts for a running import", () => {
    query.data = [{ ...base, status: "running" }];
    render(<CadImportProgressCard jobId="job-1" />);
    expect(screen.getByRole("status").textContent).toContain("1 of 3 parts imported.");
    expect(screen.getByRole("progressbar").getAttribute("value")).toBe("1");
  });
});
