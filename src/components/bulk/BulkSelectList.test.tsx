import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BulkSelectList, type BulkDeleteWarning } from "./BulkSelectList";

type Item = { id: string; name: string; meta: string };

const ITEMS: Item[] = [
  { id: "r3", name: "Dolly Configs r3", meta: "WPT2 Dolly" },
  { id: "r2", name: "Dolly Configs r2", meta: "WPT2 Dolly" },
  { id: "pad", name: "RX Pad Assembly", meta: "WPT2 Dolly" },
  { id: "trays", name: "Enclosure Tray Pair", meta: "WPT2 Dolly" },
];

function renderList(overrides: Partial<Parameters<typeof BulkSelectList<Item>>[0]> = {}) {
  const onDelete = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <BulkSelectList<Item>
      items={ITEMS}
      noun={{ one: "assembly", many: "assemblies" }}
      isFiltered={false}
      onDelete={onDelete}
      renderRow={(item) => <a href={`/parts/${item.id}`}>{item.name}</a>}
      {...overrides}
    />,
  );
  return { ...view, onDelete };
}

const bar = () => screen.getByRole("region", { name: "Bulk actions" });
const box = (name: string) => screen.getByRole("checkbox", { name: `Select ${name}` });

describe("BulkSelectList", () => {
  it("shows a checkbox on every row and an indeterminate header for a partial selection", () => {
    renderList();

    expect(screen.getAllByRole("checkbox")).toHaveLength(ITEMS.length + 1);
    fireEvent.click(box("Dolly Configs r2"));
    fireEvent.click(box("Enclosure Tray Pair"), { shiftKey: true });

    expect(bar()).toHaveTextContent("3 assemblies selected");
    const header = screen.getByRole("checkbox", { name: "Select all visible assemblies" }) as HTMLInputElement;
    expect(header.indeterminate).toBe(true);
    fireEvent.click(header);
    expect(bar()).toHaveTextContent("4 assemblies selected");
    expect(bar()).toHaveTextContent("Every assembly currently in this list");
  });

  it("Clear and Escape empty the selection", () => {
    renderList();

    fireEvent.click(box("Dolly Configs r3"));
    fireEvent.click(within(bar()).getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();

    fireEvent.click(box("Dolly Configs r3"));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();
  });

  it("says the selection covers only rows matching the filter", () => {
    renderList({ isFiltered: true });

    fireEvent.keyDown(document.body, { key: "a", metaKey: true });
    expect(bar()).toHaveTextContent("All matching the current filter. Hidden rows were not selected");
  });

  it("confirms with the items and shared-use warning, and Escape closes the dialog before clearing", async () => {
    const warning: BulkDeleteWarning = {
      title: "1 part is used in other assemblies",
      body: "Deleting an assembly keeps its parts.",
      lines: [{ name: "2426T65 Cardinal Caster", detail: "stays, and is also in Dolly Configs r3." }],
    };
    const getDeleteWarning = vi.fn().mockReturnValue(warning);
    renderList({ getDeleteWarning });

    fireEvent.click(box("Dolly Configs r2"));
    fireEvent.click(box("RX Pad Assembly"), { ctrlKey: true });
    fireEvent.click(within(bar()).getByRole("button", { name: "Delete" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Delete 2 assemblies?");
    const listed = within(within(dialog).getByRole("list", { name: "Items to delete" })).getAllByRole("listitem");
    expect(listed.map((item) => item.textContent)).toEqual(["Dolly Configs r2WPT2 Dolly", "RX Pad AssemblyWPT2 Dolly"]);
    expect(within(dialog).getByRole("note")).toHaveTextContent("2426T65 Cardinal Caster stays, and is also in Dolly Configs r3.");
    expect(getDeleteWarning).toHaveBeenCalledWith([ITEMS[1], ITEMS[2]]);

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(bar()).toHaveTextContent("2 assemblies selected");
  });

  it("deletes the confirmed items and clears the selection", async () => {
    const { onDelete } = renderList();

    fireEvent.click(box("Dolly Configs r3"));
    fireEvent.click(within(bar()).getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("alertdialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    });

    expect(onDelete).toHaveBeenCalledWith([ITEMS[0]]);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();
  });

  it("adds the selection to an existing project", async () => {
    const onAddToProject = vi.fn().mockResolvedValue(undefined);
    renderList({ projects: [{ id: "project-1", name: "WPT2 Dolly" }], onAddToProject });

    fireEvent.click(box("Dolly Configs r3"));
    fireEvent.keyDown(within(bar()).getByRole("button", { name: "Add to project" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "WPT2 Dolly" }));

    await waitFor(() => expect(onAddToProject).toHaveBeenCalledWith([ITEMS[0]], "project-1"));
  });
});
