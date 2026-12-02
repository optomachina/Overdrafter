import { describe, expect, it, vi } from "vitest";
import { createTrashPurgeHandler } from "./trash-purge";

function setup(options: { storageError?: boolean; rpcError?: boolean; secret?: string } = {}) {
  const rpc = vi.fn(async (name: string) => {
    if (options.rpcError) return { data: null, error: true };
    if (name === "purge_expired_trash") return { data: { deletedJobIds: [], deletedProjectIds: [], failures: [] }, error: null };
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
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["purge_expired_trash", "claim_storage_cleanup", "complete_storage_cleanup"]);
    expect(remove).toHaveBeenCalledWith(["path"]);
    expect(rpc).toHaveBeenLastCalledWith("complete_storage_cleanup", { p_done: [1], p_failed: [] });
    expect(remove.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[2]);
  });
  it("records storage failures for retry", async () => {
    const { handler, rpc } = setup({ secret: "secret", storageError: true });
    expect((await handler(request("Bearer secret"))).status).toBe(500);
    expect(rpc).toHaveBeenLastCalledWith("complete_storage_cleanup", { p_done: [], p_failed: [{ id: 1, error: "Storage removal failed" }] });
  });
  it("returns 500 on an RPC error", async () => {
    const { handler, rpc } = setup({ secret: "secret", rpcError: true });
    expect((await handler(request("Bearer secret"))).status).toBe(500);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
