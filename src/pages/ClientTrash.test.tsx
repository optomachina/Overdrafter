import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import ClientTrash from "./ClientTrash";
import type { ArchivedJobSummary, ArchivedProjectSummary } from "@/features/quotes/types";

const state = vi.hoisted(() => ({ jobs: [] as ArchivedJobSummary[], projects: [] as ArchivedProjectSummary[], restore: vi.fn(), remove: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: state.success, error: state.error }) }));
vi.mock("@/components/quote-intelligence/ClientWorkspaceListFrame", () => ({ ClientWorkspaceListFrame: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/features/quotes/client-workspace-fixtures", () => ({ getActiveClientWorkspaceGateway: () => null }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: async () => ({ data: "2026-11-01T00:00:00Z", error: null }) } }));
vi.mock("@/features/quotes/use-client-home-controller", () => ({ useClientHomeController: () => ({
  archivedJobsQuery: useQuery({ queryKey: ["test-jobs"], queryFn: async () => [...state.jobs] }),
  archivedProjectsQuery: useQuery({ queryKey: ["test-projects"], queryFn: async () => [...state.projects] }),
}) }));
vi.mock("@/features/quotes/use-client-workspace-data", () => ({ invalidateClientWorkspaceQueries: async (client: QueryClient) => { await client.invalidateQueries({ queryKey: ["test-jobs"] }); await client.invalidateQueries({ queryKey: ["test-projects"] }); } }));
vi.mock("@/features/trash/trash-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/features/trash/trash-api")>()), restoreItems: state.restore, deleteItemsPermanently: state.remove }));

const makeJob = (id: string, title: string, fileNames: string[]) => ({ job: { id, title, description: null, tags: [], archived_at: "2026-11-20T00:00:00Z" }, summary: null, projectNames: [], fileNames }) as unknown as ArchivedJobSummary;
const target = { jobIds: ["assembly", "part"], projectIds: ["project"] };
function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter><ClientTrash /></MemoryRouter></QueryClientProvider>);
}
const row = (name: string) => screen.getByText(name).closest('[role="listitem"]') as HTMLElement;
const confirmDelete = () => fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete permanently" }));

describe("Trash interactions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    state.jobs = [makeJob("assembly", "Gearbox", ["Gearbox.SLDASM"]), makeJob("part", "Plate", ["Plate.SLDPRT"])];
    state.projects = [{ project: { id: "project", name: "Fixture", description: null, archived_at: "2026-11-20T00:00:00Z" }, partCount: 2 } as unknown as ArchivedProjectSummary];
    const perform = async (ids: typeof target) => {
      state.jobs = state.jobs.filter((item) => !ids.jobIds.includes(item.job.id));
      state.projects = state.projects.filter((item) => !ids.projectIds.includes(item.project.id));
      return { ...ids, failures: [] };
    };
    state.restore.mockImplementation(perform); state.remove.mockImplementation(perform);
  });
  it("renders labels and retention and filters search", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }); vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
    renderPage();
    expect(await screen.findByText("Gearbox")).toBeInTheDocument();
    expect(within(row("Gearbox")).getByText("Assembly")).toBeInTheDocument();
    expect(within(row("Plate")).getByText("Part")).toBeInTheDocument();
    expect(within(row("Fixture")).getByText("Project · 2 parts")).toBeInTheDocument();
    expect(within(row("Plate")).getByText(/19 days left/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "gear" } });
    expect(screen.queryByText("Plate")).not.toBeInTheDocument();
  });
  it("restores a single assembly", async () => {
    renderPage(); await screen.findByText("Gearbox");
    fireEvent.click(within(row("Gearbox")).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(state.restore).toHaveBeenCalledWith({ jobIds: ["assembly"], projectIds: [] }));
    await waitFor(() => expect(screen.queryByText("Gearbox")).not.toBeInTheDocument());
    expect(state.success).toHaveBeenCalledWith("Restored.");
  });
  it("confirms a single permanent deletion", async () => {
    renderPage(); await screen.findByText("Plate");
    fireEvent.click(screen.getByRole("button", { name: "Delete Plate permanently" }));
    expect(state.remove).not.toHaveBeenCalled(); confirmDelete();
    await waitFor(() => expect(state.remove).toHaveBeenCalledWith({ jobIds: ["part"], projectIds: [] }));
  });
  it("restores selected rows via checkbox and select all", async () => {
    renderPage(); await screen.findByText("Plate");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Plate" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all visible items in Trash" }));
    fireEvent.click(within(screen.getByRole("region", { name: "Bulk actions" })).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(state.restore).toHaveBeenCalledWith(target));
  });
  it("deletes selected rows after confirmation", async () => {
    renderPage(); await screen.findByText("Plate");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all visible items in Trash" }));
    fireEvent.click(within(screen.getByRole("region", { name: "Bulk actions" })).getByRole("button", { name: "Delete permanently" }));
    confirmDelete(); await waitFor(() => expect(state.remove).toHaveBeenCalledWith(target));
  });
  it("empties all items even when search filters the list", async () => {
    renderPage(); await screen.findByText("Plate");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "plate" } });
    fireEvent.click(screen.getByRole("button", { name: "Empty Trash" }));
    expect(within(screen.getByRole("alertdialog")).getByText(/3 items and their files/)).toBeInTheDocument();
    confirmDelete(); await waitFor(() => expect(state.remove).toHaveBeenCalledWith(target));
  });
  it("names failed items and removes successful ones on partial restore", async () => {
    state.restore.mockImplementation(async () => { state.jobs = state.jobs.filter((item) => item.job.id !== "assembly"); return { jobIds: ["assembly"], projectIds: [], failures: [{ kind: "job", id: "part", message: "Access denied" }] }; });
    renderPage(); await screen.findByText("Plate");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all visible items in Trash" }));
    fireEvent.click(within(screen.getByRole("region", { name: "Bulk actions" })).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(state.error).toHaveBeenCalledWith(expect.stringContaining("Plate: Access denied")));
    expect(screen.queryByText("Gearbox")).not.toBeInTheDocument(); expect(screen.getByText("Plate")).toBeInTheDocument();
  });
});
