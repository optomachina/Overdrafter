import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useImportedPartCollection } from "./use-imported-part-collection";

const reads = vi.hoisted(() => ({ collection: vi.fn(), statuses: vi.fn() }));
vi.mock("./api/imported-part-collection-api", () => ({
  fetchImportedPartCollection: reads.collection,
  fetchVisibleCadImportStatuses: reads.statuses,
}));

function setup(ids = ["synthetic-package"], enabled = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["job-imported-assembly", "synthetic-package"], null);
  client.setQueryData(["imported-part-focus", "synthetic-package"], []);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, ...renderHook(() => useImportedPartCollection(ids, enabled, "synthetic-scope"), { wrapper }) };
}
const flush = (ms = 50) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
  reads.collection.mockResolvedValue([]);
  reads.statuses.mockResolvedValue([]);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("imported collection completion refresh", () => {
  it.each(["succeeded", "partial"])("replaces an in-flight pre-completion collection read on %s", async (status) => {
    let finishOldRead!: (value: unknown[]) => void;
    reads.collection.mockReturnValueOnce(new Promise((resolve) => { finishOldRead = resolve; }))
      .mockResolvedValue([{ jobId: "synthetic-package", rootKind: "assembly", name: "Synthetic completed assembly", parts: [] }]);
    reads.statuses.mockResolvedValueOnce([{ id: "synthetic-import", status: "running" }])
      .mockResolvedValue([{ id: "synthetic-import", status }]);
    const { result } = setup();
    await flush();
    expect(result.current.isPending).toBe(true);
    expect(reads.collection).toHaveBeenCalledTimes(1);
    await flush(5_050);
    expect(reads.collection).toHaveBeenCalledTimes(2);
    await flush();
    expect(result.current.data).toMatchObject([{ name: "Synthetic completed assembly" }]);
    await act(async () => { finishOldRead([]); });
    await flush(10_000);
    expect(result.current.data).toMatchObject([{ name: "Synthetic completed assembly" }]);
    expect(reads.collection).toHaveBeenCalledTimes(2);
  });

  it.each(["succeeded", "partial"])("polls status only while open, invalidates previews and refreshes lists on %s", async (status) => {
    reads.statuses.mockResolvedValueOnce([{ id: "synthetic-import", status: "queued" }])
      .mockResolvedValueOnce([{ id: "synthetic-import", status: "running" }])
      .mockResolvedValue([{ id: "synthetic-import", status }]);
    const { client } = setup();
    await flush();
    expect(reads.collection).toHaveBeenCalledTimes(1);
    await flush(5_000);
    expect(reads.statuses).toHaveBeenCalledTimes(2);
    expect(reads.collection).toHaveBeenCalledTimes(1);
    reads.collection.mockResolvedValue([{ jobId: "synthetic-package", rootKind: "assembly", name: "Synthetic assembly", parts: [] }]);
    await flush(5_000);
    expect(reads.collection).toHaveBeenCalledTimes(2);
    expect(client.getQueryState(["job-imported-assembly", "synthetic-package"])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["imported-part-focus", "synthetic-package"])?.isInvalidated).toBe(true);
    expect(client.getQueryData(["imported-part-collection", "synthetic-scope", ["synthetic-package"]])).toMatchObject([{ name: "Synthetic assembly" }]);
    await flush(30_000);
    expect(reads.statuses).toHaveBeenCalledTimes(3);
    expect(reads.collection).toHaveBeenCalledTimes(2);
  });

  it("recovers from a status read error while the last known import is running", async () => {
    reads.statuses.mockResolvedValueOnce([{ id: "synthetic-import", status: "running" }])
      .mockRejectedValueOnce(new Error("Read unavailable"))
      .mockResolvedValue([{ id: "synthetic-import", status: "succeeded" }]);
    setup();
    await flush(5_050);
    expect(reads.statuses).toHaveBeenCalledTimes(2);
    expect(reads.collection).toHaveBeenCalledTimes(1);
    await flush(5_000);
    expect(reads.statuses).toHaveBeenCalledTimes(3);
    expect(reads.collection).toHaveBeenCalledTimes(2);
    await flush(20_000);
    expect(reads.statuses).toHaveBeenCalledTimes(3);
  });

  it("refreshes a cached collection on a terminal first status read, once per observed completion", async () => {
    reads.statuses.mockResolvedValue([{ id: "synthetic-import", status: "succeeded" }]);
    const { client } = setup();
    await flush();
    expect(client.getQueryState(["job-imported-assembly", "synthetic-package"])?.isInvalidated).toBe(true);
    const collectionReads = reads.collection.mock.calls.length;
    await act(async () => { client.setQueryData(["imported-part-status", "synthetic-scope", ["synthetic-package"]],
      [{ id: "synthetic-import", status: "succeeded" }]); });
    await flush(10_000);
    expect(reads.collection).toHaveBeenCalledTimes(collectionReads);
    expect(reads.statuses).toHaveBeenCalledTimes(1);
  });

  it.each(["failed", "empty", "error"])("stops status polling for %s and keeps the collection off a timer", async (result) => {
    if (result === "failed") reads.statuses.mockResolvedValue([{ id: "synthetic-import", status: "failed" }]);
    if (result === "error") reads.statuses.mockRejectedValue(new Error("Read unavailable"));
    setup();
    await flush(30_000);
    expect(reads.statuses).toHaveBeenCalledTimes(1);
    expect(reads.collection).toHaveBeenCalledTimes(1);
  });

  it.each(["flag off", "disabled", "no jobs"])("has no pending state or reads when %s", async (reason) => {
    if (reason === "flag off") vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "0");
    const { result } = setup(reason === "no jobs" ? [] : undefined, reason !== "disabled");
    expect(result.current.isPending).toBe(false);
    await flush(10_000);
    expect(reads.statuses).not.toHaveBeenCalled();
    expect(reads.collection).not.toHaveBeenCalled();
  });

  it("exposes pending only until an active collection read fails, then allows ordinary rows", async () => {
    reads.collection.mockRejectedValue(new Error("Read unavailable"));
    const { result } = setup();
    expect(result.current.isPending).toBe(true);
    await flush();
    expect(result.current.isPending).toBe(false);
    expect(result.current.isError).toBe(true);
    expect(result.current.data).toBeUndefined();
  });
});
