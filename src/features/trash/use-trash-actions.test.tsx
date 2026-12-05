import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { useTrashActions } from "./use-trash-actions";

const mocks = vi.hoisted(() => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }), trash: vi.fn(), restore: vi.fn() }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("./trash-api", () => ({ TRASH_RETENTION_DAYS: 30, trashItems: mocks.trash, restoreItems: mocks.restore, deleteItemsPermanently: vi.fn() }));
vi.mock("@/features/quotes/use-client-workspace-data", () => ({ invalidateClientWorkspaceQueries: vi.fn() }));

describe("useTrashActions", () => {
  it("reports and undoes only the successfully deleted items", async () => {
    mocks.trash.mockResolvedValue({ jobIds: ["one"], projectIds: [], failures: [{ kind: "job", id: "two", message: "failed" }] });
    mocks.restore.mockResolvedValue({ jobIds: ["one"], projectIds: [], failures: [] });
    const client = new QueryClient();
    const { result } = renderHook(() => useTrashActions(), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    await act(async () => { await result.current.moveToTrash({ jobIds: ["one", "two", "three"], projectIds: [] }, "3 parts"); });
    expect(mocks.toast).toHaveBeenCalledWith("1 part deleted", expect.any(Object));
    await act(async () => { mocks.toast.mock.calls[0][1].action.onClick(); });
    expect(mocks.restore).toHaveBeenCalledWith({ jobIds: ["one"], projectIds: [] });
  });
});
