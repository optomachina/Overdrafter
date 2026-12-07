import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildPartCollection } from "@/features/quotes/quote-intelligence-view-model";
import { usePartCollectionBulk } from "./use-part-collection-bulk";
const move = vi.hoisted(() => vi.fn());
const assign = vi.hoisted(() => vi.fn());
vi.mock("./use-trash-actions", () => ({ useTrashActions: () => ({ moveToTrash: move }) }));
vi.mock("./use-part-usage", () => ({ usePartUsage: () => ({ assemblyUsesByPartId: new Map(), isLoading: false, isError: false, isIncomplete: false }) }));
vi.mock("@/features/quotes/api/projects-api", () => ({ assignJobToProject: assign }));
vi.mock("@/features/quotes/use-client-workspace-data", () => ({ invalidateClientWorkspaceQueries: vi.fn() }));

function setup() {
  const jobs = ["package", "ordinary"].map((id) => ({ id, title: id, description: null, status: "uploaded" as const,
    tags: [], requested_service_kinds: [], primary_service_kind: null, created_at: "2026-12-01", updated_at: "2026-12-01" }));
  const collection = buildPartCollection({ jobs, summariesByJobId: new Map(), importedAssemblies: [{ jobId: "package", name: "Synthetic assembly",
    parts: [{ itemId: "child", name: "Synthetic bracket", partNumber: null, purchased: false, preview: null }] }] });
  const create = vi.fn(async () => undefined);
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(() => usePartCollectionBulk({ scope: "parts", collection, projectIdsByJobId: new Map(), workspaceItems: [], onCreateProject: create }), { wrapper });
  return { bulk: hook.result.current, rows: collection.map(hook.result.current.toBulkRow), create };
}
beforeEach(() => vi.clearAllMocks());
describe("imported item bulk safety", () => {
  it("treats imported children as used and omits selection while preserving ordinary job behavior", () => {
    const { bulk, rows } = setup();
    expect([...bulk.unusedIds]).toEqual(["ordinary"]);
    expect(rows.find((row) => row.importedItemId)?.selectable).toBe(false);
    expect(rows.find((row) => row.id === "ordinary")?.selectable).toBe(true);
  });
  it("never sends an imported item id to job trash, project assignment, or project creation", async () => {
    const { bulk, rows, create } = setup();
    const child = rows.filter((row) => row.importedItemId);
    await bulk.onDelete(child);
    await bulk.onAddToProject(child, "synthetic-project");
    await bulk.onCreateProject(child);
    expect(move).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    const parts = rows.filter((row) => !row.isAssembly);
    await bulk.onDelete(parts);
    expect(move).toHaveBeenCalledWith({ jobIds: ["ordinary"], projectIds: [] }, "1 part");
    await bulk.onAddToProject(parts, "synthetic-project");
    expect(assign).toHaveBeenCalledExactlyOnceWith({ jobId: "ordinary", projectId: "synthetic-project" });
    await bulk.onCreateProject(parts);
    expect(create).toHaveBeenCalledExactlyOnceWith(["ordinary"]);
  });
});
