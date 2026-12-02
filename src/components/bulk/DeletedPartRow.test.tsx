import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { markDeletedBomParts, sumLiveBomPrices } from "@/features/trash/deleted-bom-parts";
import { DeletedPartRow } from "./DeletedPartRow";

describe("deleted parts in an assembly BOM", () => {
  const rows = [
    { jobId: "part-caster", name: "Cardinal caster", price: 40 },
    { jobId: "part-deck", name: "Deck", price: 120 },
    { jobId: null, name: "Unresolved", price: null },
  ];

  it("keeps the row, marks it deleted and leaves it out of the price", () => {
    const marked = markDeletedBomParts(rows, new Set(["part-deck"]));

    expect(marked.map((row) => row.isDeleted)).toEqual([false, true, false]);
    expect(marked).toHaveLength(3);
    expect(sumLiveBomPrices(marked, (row) => row.price)).toBe(40);
    expect(sumLiveBomPrices(markDeletedBomParts(rows, new Set(["part-caster", "part-deck"])), (row) => row.price)).toBeNull();
  });

  it("renders Deleted part with Restore and no price", async () => {
    const onRestore = vi.fn().mockResolvedValue(undefined);
    render(<DeletedPartRow name="Deck" quantity={2} onRestore={onRestore} />);

    const row = screen.getByTestId("deleted-part-row");
    expect(row).toHaveTextContent("Deleted part");
    expect(row).toHaveTextContent("Qty 2");
    expect(screen.getByLabelText("No price")).toHaveTextContent("—");
    expect(row).not.toHaveTextContent("$");

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(screen.getByRole("button", { name: "Restore" })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Restore" })).toBeEnabled());
    expect(onRestore).toHaveBeenCalledTimes(1);
  });
});
