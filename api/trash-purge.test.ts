import { describe, expect, it, vi } from "vitest";
import { createTrashPurgeHandler } from "./trash-purge";

function setup(options: { storageError?: boolean; rpcError?: boolean; secret?: string; referenced?: boolean; purgeFailure?: boolean; checkError?: boolean } = {}) {
  const rpc = vi.fn(async (name: string) => {
    if (options.rpcError) return { data: null, error: true };
    if (name === "purge_expired_trash") return { data: { deletedJobIds: [], deletedProjectIds: [], failures: options.purgeFailure ? ["failed"] : [] }, error: null };
    if (name === "storage_path_is_referenced") return { data: options.referenced ?? false, error: options.checkError ?? null };
    if (name === "claim_storage_cleanup") return { data: [{ id: 1, bucket: "bucket", path: "path" }], error: null };
    return { data: null, error: null };
  });
  const remove = vi.fn(async () => ({ error: options.storageError ? { message: "failed" } : null }));
  const client = vi.fn(() => ({ rpc, storage: { from: () => ({ remove }) } }));
  const handler = createTrashPurgeHandler({ secret: options.secret, client });
  return { rpc, remove, client, handler };
}
const request = (authorization?: string) => new Request("https://example.test/api/trash-purge", { headers: authorization ? { authorization } : {} });

describe("trash purge cron", () => {
  it("rejects missing and wrong secrets before creating a client", async () => {
    const missing = setup();
    expect((await missing.handler(request("Bearer x"))).status).toBe(401);
    const wrong = setup({ secret: "secret" });
    expect((await wrong.handler(request())).status).toBe(401);
    expect((await wrong.handler(request("Bearer wrong"))).status).toBe(401);
    expect(missing.client).not.toHaveBeenCalled();
    expect(wrong.client).not.toHaveBeenCalled();
  });
  it("purges, claims, removes and completes in order", async () => {
    const { handler, rpc, remove } = setup({ secret: "secret" });
    expect((await handler(request("Bearer secret"))).status).toBe(200);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["purge_expired_trash", "claim_storage_cleanup", "storage_path_is_referenced", "complete_storage_cleanup"]);
    expect(remove).toHaveBeenCalledWith(["path"]);
    expect(rpc).toHaveBeenLastCalledWith("complete_storage_cleanup", { p_done: [1], p_failed: [], p_referenced: [] });
    expect(remove.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[3]);
  });
  it("records storage failures for retry", async () => {
    const { handler, rpc } = setup({ secret: "secret", storageError: true });
    expect((await handler(request("Bearer secret"))).status).toBe(500);
    expect(rpc).toHaveBeenLastCalledWith("complete_storage_cleanup", { p_done: [], p_failed: [{ id: 1, error: "Storage removal failed" }], p_referenced: [] });
  });
  it("skips a newly referenced path and marks it done", async () => {
    const { handler, rpc, remove } = setup({ secret: "secret", referenced: true });
    expect((await handler(request("Bearer secret"))).status).toBe(200);
    expect(remove).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenLastCalledWith("complete_storage_cleanup", { p_done: [], p_failed: [], p_referenced: [1] });
  });
  it("continues cleanup after item failures", async () => {
    const { handler, remove } = setup({ secret: "secret", purgeFailure: true });
    expect((await handler(request("Bearer secret"))).status).toBe(500);
    expect(remove).toHaveBeenCalled();
  });
  it("does not remove when the reference check fails", async () => {
    const { handler, rpc, remove } = setup({ secret: "secret", checkError: true });
    expect((await handler(request("Bearer secret"))).status).toBe(500);
    expect(remove).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenLastCalledWith("complete_storage_cleanup", { p_done: [], p_failed: [{ id: 1, error: "Reference check failed" }], p_referenced: [] });
  });
  it("returns 500 on an RPC error", async () => {
    const { handler, rpc } = setup({ secret: "secret", rpcError: true });
    expect((await handler(request("Bearer secret"))).status).toBe(500);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
  it("does not claim cleanup rows once the deadline has passed", async () => {
    let t = 0;
    const rpc = vi.fn(async (name: string) => {
      if (name === "purge_expired_trash") { t += 25_000; return { data: { deletedJobIds: [], deletedProjectIds: [], failures: [] }, error: null }; }
      return { data: [], error: null };
    });
    const handler = createTrashPurgeHandler({ secret: "secret", now: () => t, client: () => ({ rpc, storage: { from: () => ({ remove: vi.fn() }) } }) });
    expect((await handler(request("Bearer secret"))).status).toBe(200);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["purge_expired_trash"]);
  });
  it("drains cleanup in batches and attempts every claimed row", async () => {
    const batches = [Array.from({ length: 20 }, (_, i) => ({ id: i + 1, bucket: "b", path: `p${i}` })), [{ id: 21, bucket: "b", path: "p20" }]];
    const rpc = vi.fn(async (name: string) => {
      if (name === "purge_expired_trash") return { data: { deletedJobIds: [], deletedProjectIds: [], failures: [] }, error: null };
      if (name === "claim_storage_cleanup") return { data: batches.shift() ?? [], error: null };
      if (name === "storage_path_is_referenced") return { data: false, error: null };
      return { data: null, error: null };
    });
    const remove = vi.fn(async () => ({ error: null }));
    const handler = createTrashPurgeHandler({ secret: "secret", client: () => ({ rpc, storage: { from: () => ({ remove }) } }) });
    const response = await handler(request("Bearer secret"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ removed: 21, failed: 0 });
    expect(rpc.mock.calls.filter(([name]) => name === "claim_storage_cleanup")).toHaveLength(2);
    expect(remove).toHaveBeenCalledTimes(21);
  });
});
