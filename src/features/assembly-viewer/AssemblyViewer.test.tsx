import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { OcctReadResult } from "occt-import-js";
import AssemblyViewer from "./AssemblyViewer";
const partialDolly = {
  success: true,
  meshes: [{ index: { array: [0, 1, 2] } }],
  // Shape of the prod "Dolly Configs r3" conversion: SOLIDWORKS dropped 6 unresolved components.
  root: { name: "", meshes: [], children: [{ name: "Dolly Enclosure SM One-Piece Tray r3_Rivet", meshes: [0], children: [] }] },
} as unknown as OcctReadResult;
const loadOverride = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("./parse-step", () => ({
  loadAssembly: () => loadOverride.value ? Promise.resolve(loadOverride.value) : Promise.resolve({
    success: true,
    meshes: [{ index: { array: [0, 1, 2] } }, { index: { array: [0, 1, 2] } }, { index: { array: [0, 1, 2] } }],
    root: {
      name: "Assembly", meshes: [], children: [
        { name: "Bolt", meshes: [0], children: [] },
        { name: "Bolt", meshes: [1], children: [] },
        { name: "Plate", meshes: [2], children: [] },
      ]
    },
  } as OcctReadResult),
}));
vi.mock("three", async (importOriginal) => ({
  ...await importOriginal<typeof import("three")>(),
  WebGLRenderer: class {
    constructor() {
      throw new Error("WebGL unavailable");
    }
  },
}));
describe("AssemblyViewer", () => {
  it("keeps the tree and BOM usable without WebGL", async () => {
    render(<AssemblyViewer source={{ cacheKey: "test", fileName: "test.step", loadStepBuffer: async () => new Uint8Array() }} />);
    expect(await screen.findByText("3D needs WebGL")).toBeInTheDocument();
    const tree = screen.getByRole("tree");
    expect(within(tree).getByText("Assembly")).toBeInTheDocument();
    expect(within(tree).getAllByText("Bolt")).toHaveLength(2);
    expect(within(tree).getByText("Plate")).toBeInTheDocument();
    fireEvent.click(within(tree).getAllByRole("button", { name: "Hide Bolt" })[0]);
    expect(within(tree).getByRole("button", { name: "Show Bolt" })).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "BOM" }), { button: 0, ctrlKey: false });
    expect(screen.getByText("Bolt × 2")).toBeInTheDocument();
    expect(screen.getByText("Plate × 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Costed BOM" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Explode" })).toBeInTheDocument();
  });
  it("says which referenced files a partial native conversion dropped", async () => {
    loadOverride.value = partialDolly;
    try {
      render(<AssemblyViewer source={{ cacheKey: "partial", fileName: "Dolly Configs r3.step", loadStepBuffer: async () => new Uint8Array() }} missingReferences={["Dolly Frame 1515 v2.SLDPRT", "Pad Hanger Rod 1-4-20 Nylon.SLDPRT"]} />);
      expect(await screen.findByText("3D needs WebGL")).toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("Incomplete assembly: 2 referenced files were not found in this project");
      expect(screen.getByText("Pad Hanger Rod 1-4-20 Nylon.SLDPRT")).toBeInTheDocument();
      // The side panel is hidden on small screens for a one-part result, so the notice must sit outside it.
      expect(screen.getByRole("status").closest("details")).toBeNull();
      // One component left: explode and the costed BOM stay hidden, which is what prod showed.
      expect(screen.queryByRole("slider", { name: "Explode" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Costed BOM" })).not.toBeInTheDocument();
    } finally {
      loadOverride.value = null;
    }
  });
  it("says which found parts the exported configuration turned off", async () => {
    loadOverride.value = partialDolly;
    try {
      render(<AssemblyViewer source={{ cacheKey: "dropped", fileName: "Dolly Configs r3.step", loadStepBuffer: async () => new Uint8Array() }} exportedConfiguration="SheetMetal-Rivet"
        droppedReferences={[{ name: "Dolly Deck HDPE.SLDPRT", reason: "suppressed", instances: 1 }, { name: "Dolly Frame Weldment TS1.5.SLDPRT", reason: "suppressed", instances: 1 }]} />);
      expect(await screen.findByText("3D needs WebGL")).toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("Not in the 3D view: 2 parts are turned off in configuration SheetMetal-Rivet");
      expect(screen.getByRole("status").closest("details")).toBeNull();
    } finally {
      loadOverride.value = null;
    }
  });
});
