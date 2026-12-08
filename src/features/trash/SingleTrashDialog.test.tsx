import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SingleTrashDialog } from "./SingleTrashDialog";

const { useQueryMock, usePartUsageMock } = vi.hoisted(() => ({ useQueryMock: vi.fn(), usePartUsageMock: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useQuery: useQueryMock }));
vi.mock("./use-part-usage", () => ({ usePartUsage: usePartUsageMock }));
vi.mock("@/features/quotes/api/workspace-access", () => ({ fetchClientQuoteWorkspaceByJobIds: vi.fn() }));
vi.mock("@/features/quotes/api/imported-part-collection-api", () => ({ fetchImportedRootKinds: vi.fn() }));

type QueryOptions = { queryKey: readonly unknown[] };
const mockQueries = (workspace: unknown[], importedRootKind: string | null) =>
  useQueryMock.mockImplementation(({ queryKey }: QueryOptions) => queryKey[0] === "single-trash-imported-root-kind"
    ? { data: importedRootKind, isLoading: false, isError: false }
    : { data: workspace, isLoading: false, isError: false });
const workspaceEntry = (id: string, fileName: string) => ({ job: { id, title: id }, files: [{ id: `${id}-file`, original_name: fileName }] });

describe("single part delete confirmation", () => {
  beforeEach(() => {
    mockQueries([], null);
  });
  it("names the assemblies using the part", () => {
    usePartUsageMock.mockReturnValue({ assemblyUsesByPartId: new Map([["p", [{ assemblyId: "a", assemblyTitle: "Gearbox" }]]]), isLoading: false, isError: false });
    render(<SingleTrashDialog item={{ id: "p", name: "Bracket", kind: "part" }} jobs={[]} isBusy={false} onClose={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Bracket is used in Gearbox");
  });
  it("shows a confirmation without a usage warning when the part has no uses", () => {
    usePartUsageMock.mockReturnValue({ assemblyUsesByPartId: new Map(), isLoading: false, isError: false });
    render(<SingleTrashDialog item={{ id: "p", name: "Bracket", kind: "part" }} jobs={[]} isBusy={false} onClose={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Bracket");
    expect(screen.queryByText(/used in other assemblies/i)).not.toBeInTheDocument();
  });
  it("warns when usage is incomplete", () => {
    usePartUsageMock.mockReturnValue({ assemblyUsesByPartId: new Map(), isLoading: false, isError: false, isIncomplete: true });
    render(<SingleTrashDialog item={{ id: "p", name: "Part", kind: "part" }} jobs={[]} isBusy={false} onClose={() => {}} onConfirm={() => {}} />);
    expect(screen.getByText(/Usage could not be fully determined/)).toBeTruthy();
  });
  it("names a STEP whose import root is an assembly an assembly", () => {
    mockQueries([workspaceEntry("g", "Synthetic gearbox.step")], "assembly");
    usePartUsageMock.mockReturnValue({ assemblyUsesByPartId: new Map(), isLoading: false, isError: false });
    render(<SingleTrashDialog item={{ id: "g", name: "Synthetic gearbox", kind: "part" }} jobs={[]} isBusy={false} onClose={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Deleting an assembly keeps its parts.");
  });
  it("keeps a single-body STEP a part and a .SLDASM an assembly", () => {
    usePartUsageMock.mockReturnValue({ assemblyUsesByPartId: new Map(), isLoading: false, isError: false });
    mockQueries([workspaceEntry("b", "Synthetic bracket.step")], "part");
    const { unmount } = render(<SingleTrashDialog item={{ id: "b", name: "Synthetic bracket", kind: "part" }} jobs={[]} isBusy={false} onClose={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.queryByText("Deleting an assembly keeps its parts.")).not.toBeInTheDocument();
    unmount();
    mockQueries([workspaceEntry("d", "Synthetic dolly.SLDASM")], null);
    render(<SingleTrashDialog item={{ id: "d", name: "Synthetic dolly", kind: "part" }} jobs={[]} isBusy={false} onClose={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Deleting an assembly keeps its parts.");
  });
});
