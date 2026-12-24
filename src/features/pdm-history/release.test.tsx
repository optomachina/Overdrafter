import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { VersionHistoryPanel } from "./VersionHistoryPanel";
import { releaseErrorMessage } from "./release-api";
import * as api from "./release-api";
import { useBomLines, useItemHistory } from "./use-item-history";
import type { HistoryVersion, ItemHistory } from "./api";

vi.mock("./use-item-history", () => ({ useItemHistory: vi.fn(), useBomLines: vi.fn() }));
vi.mock("./release-api", async (original) => ({ ...await original<typeof import("./release-api")>(), canEditVersion: vi.fn(), previewNextReleaseLabel: vi.fn(), releaseVersion: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const version = (id: string, state: string) => ({ id, state, item_id: "item", organization_id: "org", job_file_id: "file", version_number: Number(id), revision: null, cadName: null, comment: null, created_at: "2026-01-01" }) as HistoryVersion;
const history = { item: { id: "item", kind: "assembly" }, versions: [version("4", "pending_approval"), version("3", "work_in_progress"), version("2", "released"), version("1", "obsolete")] } as ItemHistory;
function show() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><VersionHistoryPanel jobFileId="file" /></QueryClientProvider>);
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useItemHistory).mockReturnValue({ data: history, isLoading: false, isError: false } as ReturnType<typeof useItemHistory>);
  vi.mocked(useBomLines).mockReturnValue({ data: [{ id: "line", child: { state: "work_in_progress", version_number: 2 }, item: { display_name: "Bolt" } }], isSuccess: true } as ReturnType<typeof useBomLines>);
  vi.mocked(api.canEditVersion).mockResolvedValue(true);
  vi.mocked(api.previewNextReleaseLabel).mockResolvedValue("C");
  vi.mocked(api.releaseVersion).mockResolvedValue();
});
describe("release actions", () => {
  it("shows only permitted state actions and releases with the warning", async () => {
    show();
    expect(await screen.findByRole("button", { name: "Submit for approval" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Mark obsolete" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Return to work in progress" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Release" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Release v4 as Rev C?")).toBeInTheDocument();
    expect(within(dialog).getByText(/Bolt \(v2\)/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Release as Rev C" }));
    await waitFor(() => expect(api.releaseVersion).toHaveBeenCalledWith("4"));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Version released."));
    expect(api.canEditVersion).toHaveBeenCalledWith(history.versions[0]);
  });
  it("drops a pending confirmation and comparison when switching items on a shared file", async () => {
    const client = new QueryClient();
    const panel = (itemId: string) => (
      <QueryClientProvider client={client}>
        <VersionHistoryPanel jobFileId="shared" itemId={itemId} />
      </QueryClientProvider>
    );
    const { rerender } = render(panel("left"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select version 4" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select version 3" }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Mark obsolete" }))[0]);
    expect(screen.getByRole("dialog")).toBeVisible();
    rerender(panel("right"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Compare" })).toBeDisabled();
    expect(useItemHistory).toHaveBeenLastCalledWith("shared", "right");
  });
  it("hides actions when not writable", async () => {
    vi.mocked(api.canEditVersion).mockResolvedValue(false);
    show();
    await waitFor(() => expect(api.canEditVersion).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Release" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Submit for approval" })).not.toBeInTheDocument();
  });
});
it.each([
  ["pdm_item_write_denied", "You don't have permission to change this part."],
  ["pdm_release_requires_pending_approval", "Submit this version for approval before releasing."],
  ["pdm_version_state_transition", "That change isn't allowed from the current state."],
  ["pdm_released_version_locked", "Released versions can't be changed."],
  ["other", "Couldn't update this version. Try again."],
])("maps %s", (code, message) => expect(releaseErrorMessage({ message: code })).toBe(message));
