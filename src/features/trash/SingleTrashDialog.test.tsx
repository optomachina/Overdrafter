import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SingleTrashDialog } from "./SingleTrashDialog";

const { useQueryMock, usePartUsageMock } = vi.hoisted(() => ({ useQueryMock: vi.fn(), usePartUsageMock: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useQuery: useQueryMock }));
vi.mock("./use-part-usage", () => ({ usePartUsage: usePartUsageMock }));
vi.mock("@/features/quotes/api/workspace-access", () => ({ fetchClientQuoteWorkspaceByJobIds: vi.fn() }));

describe("single part delete confirmation", () => {
  beforeEach(() => {
    useQueryMock.mockReturnValue({ data: [], isLoading: false, isError: false });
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
});
