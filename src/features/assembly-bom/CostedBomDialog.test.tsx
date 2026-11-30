import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { OcctMesh, OcctReadResult } from "occt-import-js";
import { CostedBomDialog } from "./CostedBomDialog";

function box(x: number, y: number, z: number): OcctMesh {
  return {
    attributes: { position: { array: [0, 0, 0, x, 0, 0, x, y, 0, 0, y, 0, 0, 0, z, x, 0, z, x, y, z, 0, y, z] } },
    index: { array: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7] },
  };
}

const result: OcctReadResult = {
  success: true,
  meshes: [box(5, 5, 10), box(100, 50, 10), box(20, 20, 20)],
  root: {
    name: "Assembly", meshes: [], children: [
      { name: "91251A540 screw", meshes: [0], children: [] },
      { name: "91251A540 screw", meshes: [0], children: [] },
      { name: "Plate", meshes: [1], children: [] },
      { name: "Battery placeholder", meshes: [2], children: [] },
    ],
  },
};

describe("CostedBomDialog", () => {
  it("shows costs and retains the last valid build quantity", () => {
    render(<CostedBomDialog result={result} open onOpenChange={vi.fn()} />);
    const screw = screen.getByText("91251A540 screw").closest("tr")!;
    const plate = screen.getByText("Plate").closest("tr")!;
    expect(screen.getByText("Battery placeholder")).toBeInTheDocument();
    expect(within(screw).getByText("hardware")).toBeInTheDocument();
    expect(within(screw).getByRole("link", { name: "91251A540" })).toHaveAttribute("href", "https://www.mcmaster.com/91251A540/");
    expect(within(screw).getByText("Price needs review")).toBeInTheDocument();
    expect(within(plate).getAllByText(/^\$\d+\.\d{2}$/)).toHaveLength(3);
    const builds = screen.getByLabelText("Builds");
    fireEvent.change(builds, { target: { value: "3" } });
    expect(within(screw).getAllByRole("cell")[2]).toHaveTextContent("6");
    fireEvent.change(builds, { target: { value: "" } });
    expect(screen.getByText("Enter a whole number of 1 or more.")).toBeInTheDocument();
    expect(within(screw).getAllByRole("cell")[2]).toHaveTextContent("6");
  });
});
