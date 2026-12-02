import "@testing-library/jest-dom/vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createClientQuoteWorkspaceItemFixture } from "@/features/quotes/client-workspace-fixtures";
import type { ClientQuoteWorkspaceItem } from "@/features/quotes/types";
import { AssemblyDetailSection } from "./AssemblyDetail";
import { assemblyDetailConversion, dollyCadFile, renderWithProviders } from "./dolly-assembly.fixture";
import { parseNativeConversion } from "./use-native-conversion";

const restoreItems = vi.hoisted(() => vi.fn());
vi.mock("@/features/trash/trash-api", () => ({ restoreItems }));

const workspace = vi.hoisted(() => ({ data: undefined as ClientQuoteWorkspaceItem[] | undefined, isError: false, enabled: [] as boolean[] }));

vi.mock("./use-native-conversion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./use-native-conversion")>()),
  useNativeConversion: () => ({ data: { conversion: parseNativeConversion(assemblyDetailConversion()), derivedFile: null } }),
}));
vi.mock("@/features/quotes/use-quote-intelligence-workspace", () => ({
  useQuoteIntelligenceWorkspace: (_jobIds: readonly string[], enabled: boolean) => {
    workspace.enabled.push(enabled);
    return { workspaceQuery: { data: enabled ? workspace.data : undefined, isError: workspace.isError } };
  },
}));

const renderSection = (enabled: boolean) =>
  renderWithProviders(<AssemblyDetailSection cadFile={dollyCadFile} accessScope="client" enabled={enabled} />);
const quoteCell = (name: string) =>
  within(within(screen.getByRole("table")).getByText(name).closest("tr") as HTMLElement).getAllByRole("cell")[2].textContent;
const unreadable = (jobId: string): ClientQuoteWorkspaceItem => {
  const item = createClientQuoteWorkspaceItemFixture();
  return { ...item, job: { ...item.job, id: jobId }, quoteDataStatus: "schema_unavailable", quoteDataMessage: "Quote tables unavailable." };
};

describe("AssemblyDetailSection quote status", () => {
  beforeEach(() => {
    workspace.data = undefined;
    workspace.isError = false;
    workspace.enabled = [];
  });

  it("does not stay loading when the quote query is disabled", () => {
    renderSection(false);
    expect(workspace.enabled).toContain(false);
    expect(screen.queryByText("Checking quotes…")).not.toBeInTheDocument();
    expect(screen.getByText("Quotes are not available in this view.")).toBeInTheDocument();
    expect(quoteCell("Dolly Deck HDPE")).toBe("Unavailable");
  });

  it("shows Unavailable for jobs whose quote data came back unreadable, not Needs quote", () => {
    workspace.data = [unreadable("job-tray"), unreadable("job-deck"), unreadable("job-pad"), unreadable("job-handle")];
    renderSection(true);
    expect(quoteCell("Dolly Enclosure SM One-Piece Tray r3")).toBe("Unavailable");
    expect(quoteCell("Dolly Handle")).toBe("Unavailable");
    // The owner-tier caster has no job to read, so it still needs a quote.
    expect(quoteCell("Caster 4in")).toBe("Needs quote");
    expect(screen.queryByText("No quotes yet.")).not.toBeInTheDocument();
    expect(screen.getByText("Quote data is unavailable for 4 parts.")).toBeInTheDocument();
  });
});

it("shows a trashed part in both views and restores it with workspace refresh", async () => {
  restoreItems.mockResolvedValue({ jobIds: ["job-tray"], projectIds: [], failures: [] });
  const props = { cadFile: dollyCadFile, accessScope: "client" as const, enabled: true };
  const view = renderWithProviders(<AssemblyDetailSection {...props} archivedJobIds={new Set(["job-tray"])} />);
  const invalidate = vi.spyOn(view.queryClient, "invalidateQueries");
  const bom = within(screen.getByRole("table"));
  const deleted = bom.getByTestId("deleted-part-row");
  expect(deleted).toHaveTextContent("Deleted part");
  expect(deleted).toHaveTextContent("Dolly Enclosure SM One-Piece Tray r3");
  expect(deleted).not.toHaveTextContent("$");
  expect(within(screen.getByRole("region", { name: "Nested parts" })).getByText("Deleted part")).toBeInTheDocument();
  fireEvent.click(within(deleted).getByRole("button", { name: "Restore" }));
  await waitFor(() => expect(restoreItems).toHaveBeenCalledWith({ jobIds: ["job-tray"], projectIds: [] }));
  await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["archived-jobs"] }));
});
