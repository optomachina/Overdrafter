import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OcctReadResult } from "occt-import-js";
import { ViewInArButton } from "./ViewInArButton";
import { CAD_AR_SAFARI, CAD_AR_UNAVAILABLE, deviceStatus, fileBaseName } from "./view-in-ar-helpers";

const exportArModel = vi.hoisted(() => vi.fn());
const loadCadArModelViewer = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("./export-ar-model", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./export-ar-model")>();
  return { ...actual, exportArModel };
});
vi.mock("./model-viewer-loader", () => ({ loadCadArModelViewer }));

beforeEach(() => {
  let serial = 0;
  URL.createObjectURL = vi.fn(() => `blob:https://example.invalid/ar-${++serial}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  exportArModel.mockReset();
  loadCadArModelViewer.mockClear();
  document.querySelectorAll("model-viewer").forEach((node) => node.remove());
});

const result = { success: true, meshes: [{ attributes: { position: { array: [0, 0, 0, 1, 0, 0, 0, 1, 0] } }, index: { array: [0, 1, 2] } }] } as unknown as OcctReadResult;

function mockExport() {
  exportArModel.mockResolvedValue({
    glb: new Uint8Array([103, 108, 84, 70, 2, 0, 0, 0]).buffer,
    usdz: new Uint8Array([80, 75, 3, 4]),
    triangleCount: 1,
    sizeMeters: { x: 0.1, y: 0.1, z: 0.1 },
  });
}

describe("deviceStatus and file names", () => {
  it("selects Quick Look, WebXR, Safari fallback and desktop", () => {
    expect(deviceStatus({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605" })).toBe("ready");
    expect(deviceStatus({ userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/131.0.0.0" })).toBe("ready");
    expect(deviceStatus({ userAgent: "Mozilla/5.0 (iPhone) AppleWebKit/605", standalone: true })).toBe("safari");
    expect(deviceStatus({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/131", maxTouchPoints: 0 })).toBe("unsupported");
  });

  it("turns a file name into a short safe stem", () => {
    expect(fileBaseName("Plate r3.step")).toBe("Plate-r3");
    expect(fileBaseName("///")).toBe("model");
  });
});

describe("ViewInArButton", () => {
  it("shows the action after the model is prepared", async () => {
    mockExport();
    render(<ViewInArButton result={result} hidden={[]} name="Plate.step" />);
    expect(screen.getByRole("status")).toHaveTextContent("Preparing AR view");
    expect(await screen.findByRole("button", { name: "View in AR" })).toBeInTheDocument();
    expect(exportArModel).toHaveBeenCalledOnce();
  });

  it("explains that desktop browsers cannot launch AR", async () => {
    mockExport();
    render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={{ userAgent: "Mozilla/5.0 (Macintosh) Chrome/131", maxTouchPoints: 0 }} />);
    fireEvent.click(await screen.findByRole("button", { name: "View in AR" }));
    expect(screen.getByText(CAD_AR_UNAVAILABLE)).toBeInTheDocument();
    expect(loadCadArModelViewer).not.toHaveBeenCalled();
  });

  it("tells an installed iPhone app to reopen in Safari", async () => {
    mockExport();
    render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={{ userAgent: "Mozilla/5.0 (iPhone) AppleWebKit/605", standalone: true }} />);
    fireEvent.click(await screen.findByRole("button", { name: "View in AR" }));
    expect(screen.getByText(CAD_AR_SAFARI)).toBeInTheDocument();
    expect(loadCadArModelViewer).not.toHaveBeenCalled();
  });

  it("launches model-viewer AR from the exported files", async () => {
    mockExport();
    const activateAR = vi.fn(async () => undefined);
    render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={{ userAgent: "Mozilla/5.0 (iPhone) AppleWebKit/605" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "View in AR" }));
    await waitFor(() => expect(loadCadArModelViewer).toHaveBeenCalledOnce());
    const viewer = document.querySelector("model-viewer") as HTMLElement & { canActivateAR: boolean; activateAR: () => Promise<void> };
    expect(viewer).toBeTruthy();
    expect(viewer.getAttribute("ar-modes")).toBe("webxr quick-look");
    expect(viewer.getAttribute("ar-scale")).toBe("fixed");
    expect(viewer.getAttribute("ios-src")).toMatch(/^blob:/);
    expect(viewer.getAttribute("src")).toMatch(/^blob:/);
    Object.assign(viewer, { canActivateAR: true, activateAR });
    viewer.dispatchEvent(new Event("load"));
    await waitFor(() => expect(activateAR).toHaveBeenCalledOnce());
  });

  it("offers retry when export fails", async () => {
    exportArModel.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({
      glb: new ArrayBuffer(8),
      usdz: new Uint8Array([80, 75]),
      triangleCount: 1,
      sizeMeters: { x: 0.1, y: 0.1, z: 0.1 },
    });
    render(<ViewInArButton result={result} hidden={[]} name="Plate.step" />);
    expect(await screen.findByText("AR view could not open.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "View in AR" })).toBeInTheDocument();
  });

  it("ignores a stale retry after the visible set changes", async () => {
    let finishRetry: (value: unknown) => void = () => {};
    exportArModel.mockRejectedValueOnce(new Error("boom"));
    exportArModel.mockImplementationOnce(() => new Promise((resolve) => {
      finishRetry = resolve;
    }));
    const { rerender } = render(<ViewInArButton result={result} hidden={[]} name="Plate.step" />);
    expect(await screen.findByText("AR view could not open.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("status")).toHaveTextContent("Preparing AR view");
    rerender(<ViewInArButton result={result} hidden={[0]} name="Plate.step" />);
    finishRetry({
      glb: new ArrayBuffer(8),
      usdz: new Uint8Array([80, 75]),
      triangleCount: 1,
      sizeMeters: { x: 0.1, y: 0.1, z: 0.1 },
    });
    await waitFor(() => expect(screen.queryByRole("button", { name: "View in AR" })).not.toBeInTheDocument());
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("does not restart AR when the button is clicked again while opening", async () => {
    mockExport();
    render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={{ userAgent: "Mozilla/5.0 (iPhone) AppleWebKit/605" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "View in AR" }));
    await waitFor(() => expect(loadCadArModelViewer).toHaveBeenCalledOnce());
    expect(screen.getByRole("button", { name: "Opening AR…" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Opening AR…" }));
    expect(document.querySelectorAll("model-viewer")).toHaveLength(1);
    expect(loadCadArModelViewer).toHaveBeenCalledOnce();
  });
});
