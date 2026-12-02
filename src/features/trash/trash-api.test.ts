import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ callRpc: vi.fn(), deleteArchivedJobs: vi.fn() }));
vi.mock("@/features/quotes/api/shared/rpc", () => ({ callRpc: mocks.callRpc }));
vi.mock("@/features/quotes/client-workspace-fixtures", () => ({ getActiveClientWorkspaceGateway: () => null }));
vi.mock("@/features/quotes/api/archive-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/quotes/api/archive-api")>()),
  deleteArchivedJobs: mocks.deleteArchivedJobs,
}));

import { deleteItemsPermanently } from "./trash-api";

describe("deleteItemsPermanently", () => {
  beforeEach(() => vi.clearAllMocks());

  it("deletes trashed jobs through the row-locking RPC", async () => {
    mocks.callRpc.mockResolvedValue({ data: { deletedJobIds: ["job-1"], failures: [] }, error: null });
    const result = await deleteItemsPermanently({ jobIds: ["job-1", "job-1"], projectIds: [] });
    expect(mocks.callRpc).toHaveBeenCalledWith("api_delete_trashed_jobs", { p_job_ids: ["job-1"] });
    expect(mocks.deleteArchivedJobs).not.toHaveBeenCalled();
    expect(result.jobIds).toEqual(["job-1"]);
  });

  it("refuses instead of using the unlocked delete when the locking RPC is missing", async () => {
    mocks.callRpc.mockResolvedValue({
      data: null,
      error: { code: "PGRST202", message: "Could not find the function public.api_delete_trashed_jobs(p_job_ids) in the schema cache" },
    });
    await expect(deleteItemsPermanently({ jobIds: ["job-2"], projectIds: [] })).rejects.toThrow(/unavailable/);
    expect(mocks.deleteArchivedJobs).not.toHaveBeenCalled();
  });

  it("does not fall back on other errors", async () => {
    mocks.callRpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "You must be signed in to perform this action." } });
    await expect(deleteItemsPermanently({ jobIds: ["job-3"], projectIds: [] })).rejects.toBeTruthy();
    expect(mocks.deleteArchivedJobs).not.toHaveBeenCalled();
  });
});
