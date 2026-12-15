import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OcctReadResult } from "occt-import-js";
import AssemblyViewer from "./AssemblyViewer";
import { ViewInArButton } from "./ViewInArButton";
vi.mock("./ViewInArButton", () => ({ ViewInArButton: vi.fn(() => null) }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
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
  it("passes the actual browser device hint to the AR button and memoizes it", async () => {
    const userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605";
    vi.stubGlobal("navigator", { userAgent, maxTouchPoints: 5 });
    const matchMedia = vi.fn(() => ({ matches: true }));
    vi.stubGlobal("matchMedia", matchMedia);
    render(<AssemblyViewer source={{ cacheKey: "ar", fileName: "sample.step", loadStepBuffer: async () => new Uint8Array() }} />);
    await screen.findByText("3D needs WebGL");
    const device = vi.mocked(ViewInArButton).mock.calls.at(-1)?.[0].device;
    expect(device).toEqual({ userAgent, maxTouchPoints: 5, standalone: true });
    expect(matchMedia).toHaveBeenCalledWith("(display-mode: standalone)");
    fireEvent.click(screen.getAllByRole("button", { name: "Hide Bolt" })[0]);
    expect(vi.mocked(ViewInArButton).mock.calls.at(-1)?.[0].device).toBe(device);
    expect(matchMedia).toHaveBeenCalledOnce();
  });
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
  it("reports the parsed STEP's instance counts once, for the page's bill of materials", async () => {
    const onBom = vi.fn();
    render(<AssemblyViewer source={{ cacheKey: "bom", fileName: "test.step", loadStepBuffer: async () => new Uint8Array() }} onBom={onBom} />);
    await waitFor(() => expect(onBom).toHaveBeenCalledTimes(1));
    expect(onBom).toHaveBeenCalledWith([{ name: "Bolt", quantity: 2 }, { name: "Plate", quantity: 1 }]);
  });
  it("shows the reference check outside the side panel when a partial native conversion dropped files", async () => {
    loadOverride.value = partialDolly;
    try {
      render(<AssemblyViewer source={{ cacheKey: "partial", fileName: "Dolly Configs r3.step", loadStepBuffer: async () => new Uint8Array() }} references={<p>Pad Hanger Rod 1-4-20 Nylon.SLDPRT</p>} />);
      expect(await screen.findByText("3D needs WebGL")).toBeInTheDocument();
      const references = screen.getByRole("complementary", { name: "Reference check" });
      expect(references).toHaveTextContent("Pad Hanger Rod 1-4-20 Nylon.SLDPRT");
      // The side panel is hidden on small screens for a one-part result, so the reference check must sit outside it.
      expect(references.closest("details")).toBeNull();
      // One component left: explode and the costed BOM stay hidden, which is what prod showed.
      expect(screen.queryByRole("slider", { name: "Explode" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Costed BOM" })).not.toBeInTheDocument();
    } finally {
      loadOverride.value = null;
    }
  });
});
