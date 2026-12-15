import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildPartCollection } from "@/features/quotes/quote-intelligence-view-model";
import type { ClientQuoteWorkspaceItem } from "@/features/quotes/types";
import { usePartCollectionBulk } from "./use-part-collection-bulk";
const move = vi.hoisted(() => vi.fn());
const assign = vi.hoisted(() => vi.fn());
vi.mock("./use-trash-actions", () => ({ useTrashActions: () => ({ moveToTrash: move }) }));
vi.mock("@/features/quotes/api/projects-api", () => ({ assignJobToProject: assign }));
vi.mock("@/features/quotes/use-client-workspace-data", () => ({ invalidateClientWorkspaceQueries: vi.fn() }));

function setup(nativeAssembly = false, importedSourceName?: string, rootFileId?: string, files: { id: string; original_name: string }[] = []) {
  const jobs = ["package", "ordinary"].map((id) => ({ id, title: id, description: null, status: "uploaded" as const,
    tags: [], requested_service_kinds: [], primary_service_kind: null, created_at: "2026-12-01", updated_at: "2026-12-01" }));
  const collection = buildPartCollection({ jobs, summariesByJobId: new Map(), importedAssemblies: [{ jobId: "package", rootKind: "assembly", name: "Synthetic assembly", jobFileId: rootFileId,
    parts: [{ itemId: "child", name: "Synthetic bracket", partNumber: null, purchased: false, preview: null }] }] });
  if (nativeAssembly) collection.push({ ...collection[0], id: "native-assembly", importedRoot: false });
  const create = vi.fn(async () => undefined);
  const client = new QueryClient();
  const resolved = { status: "succeeded", missing_references: [],
    reference_resolutions: [{ name: "synthetic-part.sldprt", status: "resolved", jobId: "ordinary", jobFileId: "synthetic-part-file" }] };
  client.setQueryData(["part-usage", ["synthetic-source"]], new Map([["synthetic-source", resolved]]));
  client.setQueryData(["part-usage", ["synthetic-root"]], new Map([
    ["synthetic-root", resolved],
    ["synthetic-sub", { status: "failed", missing_references: [], reference_resolutions: [] }],
  ]));
  const workspaceItems = importedSourceName || files.length ? [{
    job: jobs[0], files: [...(importedSourceName ? [{ id: "synthetic-source", original_name: importedSourceName }] : []), ...files],
  }] as ClientQuoteWorkspaceItem[] : [];
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(() => usePartCollectionBulk({ scope: "parts", collection, projectIdsByJobId: new Map(), workspaceItems, onCreateProject: create }), { wrapper });
  return { bulk: hook.result.current, rows: collection.map(hook.result.current.toBulkRow), create };
}
beforeEach(() => vi.clearAllMocks());
describe("imported item bulk safety", () => {
  it("treats imported children as used and omits selection while preserving ordinary job behavior", () => {
    const { bulk, rows } = setup();
    expect([...bulk.unusedIds]).toEqual(["ordinary"]);
    expect(bulk.getDeleteWarning(rows.filter((row) => row.id === "ordinary"))).toBeNull();
    expect(rows.find((row) => row.importedItemId)?.selectable).toBe(false);
    expect(rows.find((row) => row.id === "ordinary")?.selectable).toBe(true);
  });
  it("still treats a native assembly with missing conversion data as incomplete", () => {
    const { bulk, rows } = setup(true);
    expect([...bulk.unusedIds]).toEqual([]);
    expect(bulk.getDeleteWarning(rows.filter((row) => row.id === "ordinary"))?.title).toBe("Assembly usage could not be checked");
  });
  it("retains native assembly uses from an imported root in Unused and delete warnings", () => {
    const { bulk, rows } = setup(false, "synthetic-assembly.sldasm", "synthetic-source");
    expect(bulk.unusedIds.has("ordinary")).toBe(false);
    expect(bulk.getDeleteWarning(rows.filter((row) => row.id === "ordinary"))).toMatchObject({
      title: "1 part is used in other assemblies",
      lines: [{ name: "ordinary", detail: "is used in Synthetic assembly." }],
    });
  });
  it("reads the imported root's conversion, not a failed subassembly listed before it", () => {
    const { bulk, rows } = setup(false, undefined, "synthetic-root", [
      { id: "synthetic-sub", original_name: "synthetic-sub.sldasm" },
      { id: "synthetic-root", original_name: "synthetic-root.sldasm" },
    ]);
    expect(bulk.unusedIds.has("ordinary")).toBe(false);
    expect(bulk.getDeleteWarning(rows.filter((row) => row.id === "ordinary"))).toMatchObject({
      title: "1 part is used in other assemblies",
    });
  });
  it.each(["synthetic-package.zip", "synthetic-assembly.step"])("excludes imported roots with only %s from native completeness", (name) => {
    const { bulk, rows } = setup(false, name);
    expect([...bulk.unusedIds]).toEqual(["ordinary"]);
    expect(bulk.getDeleteWarning(rows.filter((row) => row.id === "ordinary"))).toBeNull();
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
