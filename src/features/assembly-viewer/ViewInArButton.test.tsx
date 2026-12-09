import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OcctReadResult } from "occt-import-js";
import { ViewInArButton } from "./ViewInArButton";
import { CAD_AR_SAFARI, CAD_AR_UNAVAILABLE, deviceStatus, fileBaseName, getArDeviceHint } from "./view-in-ar-helpers";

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.querySelectorAll("model-viewer").forEach((node) => node.remove());
});

const result = { success: true, meshes: [{ attributes: { position: { array: [0, 0, 0, 1, 0, 0, 0, 1, 0] } }, index: { array: [0, 1, 2] } }] } as unknown as OcctReadResult;
const assembly = { ...result, meshes: [result.meshes[0], result.meshes[0], result.meshes[0]] };
const mobileDevice = { userAgent: "Mozilla/5.0 (iPhone) AppleWebKit/605" };
const exported = {
  glb: new Uint8Array([103, 108, 84, 70, 2, 0, 0, 0]).buffer,
  usdz: new Uint8Array([80, 75, 3, 4]),
  triangleCount: 1,
  sizeMeters: { x: 0.1, y: 0.1, z: 0.1 },
};

function mockExport() {
  exportArModel.mockResolvedValue(exported);
}

async function openViewer(buttonName = "View in AR") {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: buttonName }));
  });
  const viewer = document.querySelector("model-viewer") as HTMLElement;
  expect(viewer).toBeTruthy();
  return viewer;
}

async function finishViewer(viewer: HTMLElement) {
  const activateAR = vi.fn(async () => undefined);
  Object.assign(viewer, { canActivateAR: true, activateAR });
  await act(async () => {
    viewer.dispatchEvent(new Event("load"));
  });
  expect(activateAR).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Ready, tap to open" })).toBeEnabled();
  expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
  expect(screen.getByRole("status")).toHaveTextContent("AR view ready. Tap to open.");
  return activateAR;
}

async function activateViewer(activateAR: ReturnType<typeof vi.fn>, buttonName = "Ready, tap to open") {
  const calls = activateAR.mock.calls.length;
  // Assert before flushing promises: activation must happen within the click.
  fireEvent.click(screen.getByRole("button", { name: buttonName }));
  expect(activateAR).toHaveBeenCalledTimes(calls + 1);
  await act(async () => {});
}

describe("deviceStatus and file names", () => {
  it.each([
    { standalone: true, displayMode: false, expected: true },
    { standalone: false, displayMode: true, expected: true },
    { standalone: false, displayMode: false, expected: false },
  ])("reads navigator standalone=$standalone and display-mode=$displayMode", ({ standalone, displayMode, expected }) => {
    vi.stubGlobal("navigator", { ...mobileDevice, maxTouchPoints: 5, standalone });
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: displayMode })));
    const device = getArDeviceHint();
    expect(device).toEqual({ ...mobileDevice, maxTouchPoints: 5, standalone: expected });
    expect(deviceStatus(device)).toBe(expected ? "safari" : "ready");
  });

  it("reads a browser without matchMedia and is safe without browser globals", () => {
    vi.stubGlobal("navigator", { ...mobileDevice, maxTouchPoints: 1 });
    vi.stubGlobal("matchMedia", undefined);
    expect(getArDeviceHint()).toEqual({ ...mobileDevice, maxTouchPoints: 1, standalone: false });
    vi.stubGlobal("navigator", undefined);
    vi.stubGlobal("window", undefined);
    expect(deviceStatus(getArDeviceHint())).toBe("unsupported");
  });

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
  it("exports lazily on the first supported-device click", async () => {
    let finishExport: (value: typeof exported) => void = () => {};
    exportArModel.mockImplementationOnce(() => new Promise((resolve) => {
      finishExport = resolve;
    }));
    render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={mobileDevice} />);
    expect(screen.getByRole("button", { name: "View in AR" })).toBeInTheDocument();
    expect(exportArModel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "View in AR" }));
    expect(screen.getByRole("status")).toHaveTextContent("Preparing AR view");
    expect(exportArModel).toHaveBeenCalledOnce();
    expect(loadCadArModelViewer).not.toHaveBeenCalled();
    await act(async () => finishExport(exported));
    expect(screen.getByRole("button", { name: "Preparing AR…" })).toBeDisabled();
    await finishViewer(document.querySelector("model-viewer") as HTMLElement);
  });

  it.each([
    { label: "desktop", device: { userAgent: "Mozilla/5.0 (Macintosh) Chrome/131", maxTouchPoints: 0 }, explanation: CAD_AR_UNAVAILABLE },
    { label: "installed iPhone app", device: { ...mobileDevice, standalone: true }, explanation: CAD_AR_SAFARI },
  ])("keeps the $label explanation stable across hidden-set changes without exporting", ({ device, explanation }) => {
    const { rerender } = render(<ViewInArButton result={assembly} hidden={[]} name="Plate.step" device={device} />);
    fireEvent.click(screen.getByRole("button", { name: "View in AR" }));
    expect(screen.getByText(explanation)).toBeInTheDocument();
    rerender(<ViewInArButton result={assembly} hidden={[0]} name="Plate.step" device={device} />);
    expect(screen.getByText(explanation)).toBeInTheDocument();
    rerender(<ViewInArButton result={assembly} hidden={[]} name="Plate.step" device={device} />);
    expect(screen.getByText(explanation)).toBeInTheDocument();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(exportArModel).not.toHaveBeenCalled();
    expect(loadCadArModelViewer).not.toHaveBeenCalled();
  });

  it("prepares the exported files, then activates synchronously on the second tap", async () => {
    mockExport();
    render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={mobileDevice} />);
    const viewer = await openViewer();
    expect(loadCadArModelViewer).toHaveBeenCalledOnce();
    expect(viewer.getAttribute("ar-modes")).toBe("webxr quick-look");
    expect(viewer.getAttribute("ar-scale")).toBe("fixed");
    expect(viewer.getAttribute("ios-src")).toMatch(/^blob:/);
    expect(viewer.getAttribute("src")).toMatch(/^blob:/);
    const activateAR = await finishViewer(viewer);
    await activateViewer(activateAR);
  });

  it.each([
    { label: "empty", hidden: [], equalHidden: [] },
    { label: "reordered and duplicated", hidden: [0, 1], equalHidden: [1, 0, 1] },
  ])("reuses cached files with a new $label hidden-set array", async ({ hidden, equalHidden }) => {
    mockExport();
    const { rerender } = render(<ViewInArButton result={assembly} hidden={hidden} name="Plate.step" device={mobileDevice} />);
    const viewer = await openViewer();
    const activateAR = await finishViewer(viewer);
    await activateViewer(activateAR);
    await activateViewer(activateAR, "View in AR");
    rerender(<ViewInArButton result={assembly} hidden={equalHidden} name="Plate.step" device={mobileDevice} />);
    await activateViewer(activateAR, "View in AR");
    expect(exportArModel).toHaveBeenCalledOnce();
    expect(loadCadArModelViewer).toHaveBeenCalledOnce();
    expect(document.querySelector("model-viewer")).toBe(viewer);
  });

  it("invalidates cached files only when the visible set changes and waits for another click", async () => {
    mockExport();
    const { rerender } = render(<ViewInArButton result={assembly} hidden={[]} name="Plate.step" device={mobileDevice} />);
    const viewer = await openViewer();
    const activateAR = await finishViewer(viewer);
    rerender(<ViewInArButton result={assembly} hidden={[0]} name="Plate.step" device={mobileDevice} />);
    expect(screen.getByRole("button", { name: "View in AR" })).toBeInTheDocument();
    expect(exportArModel).toHaveBeenCalledOnce();
    expect(viewer.isConnected).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(activateAR).not.toHaveBeenCalled();
    await finishViewer(await openViewer());
    expect(exportArModel).toHaveBeenCalledTimes(2);
    expect(exportArModel.mock.calls[0][0]).toHaveLength(3);
    expect(exportArModel.mock.calls[1][0]).toHaveLength(2);
  });

  it("offers retry when export fails", async () => {
    exportArModel.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(exported);
    render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={mobileDevice} />);
    fireEvent.click(screen.getByRole("button", { name: "View in AR" }));
    expect(await screen.findByText("AR view could not open.")).toBeInTheDocument();
    const activateAR = await finishViewer(await openViewer("Try again"));
    await activateViewer(activateAR);
    expect(screen.getByRole("button", { name: "View in AR" })).toBeInTheDocument();
    expect(exportArModel).toHaveBeenCalledTimes(2);
  });

  it("ignores a stale retry after the visible set changes", async () => {
    let finishRetry: (value: typeof exported) => void = () => {};
    exportArModel.mockRejectedValueOnce(new Error("boom"));
    exportArModel.mockImplementationOnce(() => new Promise((resolve) => {
      finishRetry = resolve;
    }));
    const { rerender } = render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={mobileDevice} />);
    fireEvent.click(screen.getByRole("button", { name: "View in AR" }));
    expect(await screen.findByText("AR view could not open.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("status")).toHaveTextContent("Preparing AR view");
    rerender(<ViewInArButton result={result} hidden={[0]} name="Plate.step" device={mobileDevice} />);
    await act(async () => finishRetry(exported));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(loadCadArModelViewer).not.toHaveBeenCalled();
    rerender(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={mobileDevice} />);
    mockExport();
    await finishViewer(await openViewer());
    expect(exportArModel).toHaveBeenCalledTimes(3);
  });

  it("keeps an in-flight export when Show all supplies another empty array", async () => {
    let finishExport: (value: typeof exported) => void = () => {};
    exportArModel.mockImplementationOnce(() => new Promise((resolve) => {
      finishExport = resolve;
    }));
    const { rerender } = render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={mobileDevice} />);
    fireEvent.click(screen.getByRole("button", { name: "View in AR" }));
    rerender(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={mobileDevice} />);
    expect(screen.getByRole("status")).toHaveTextContent("Preparing AR view");
    await act(async () => finishExport(exported));
    await finishViewer(document.querySelector("model-viewer") as HTMLElement);
    expect(exportArModel).toHaveBeenCalledOnce();
  });

  it("does not restart AR when the button is clicked again while opening", async () => {
    mockExport();
    render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={mobileDevice} />);
    const activateAR = await finishViewer(await openViewer());
    activateAR.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Ready, tap to open" }));
    expect(screen.getByRole("button", { name: "Opening AR…" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Opening AR…" }));
    expect(document.querySelectorAll("model-viewer")).toHaveLength(1);
    expect(loadCadArModelViewer).toHaveBeenCalledOnce();
    expect(exportArModel).toHaveBeenCalledOnce();
    expect(activateAR).toHaveBeenCalledOnce();
  });

  it("shows a distinct activation error and retries the prepared model within the click", async () => {
    mockExport();
    render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={mobileDevice} />);
    const viewer = await openViewer();
    const activateAR = await finishViewer(viewer);
    activateAR.mockRejectedValueOnce(new Error("AR failed"));
    await activateViewer(activateAR);
    expect(screen.getByRole("status")).toHaveTextContent("Couldn't open AR. Tap to try again.");
    expect(viewer.isConnected).toBe(true);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    await activateViewer(activateAR, "Try again");
    expect(screen.getByRole("button", { name: "View in AR" })).toBeEnabled();
    expect(document.querySelector("model-viewer")).toBe(viewer);
    expect(exportArModel).toHaveBeenCalledOnce();
    expect(loadCadArModelViewer).toHaveBeenCalledOnce();
  });

  it.each(["visible set", "result", "name", "unmount"])("invalidates a failed activation's model after a change to %s", async (change) => {
    mockExport();
    const props = { result: assembly, hidden: [], name: "Plate.step", device: mobileDevice };
    const { rerender, unmount } = render(<ViewInArButton {...props} />);
    const viewer = await openViewer();
    const activateAR = await finishViewer(viewer);
    activateAR.mockRejectedValueOnce(new Error("AR failed"));
    await activateViewer(activateAR);
    if (change === "unmount") {
      unmount();
    } else {
      rerender(<ViewInArButton {...props}
        hidden={change === "visible set" ? [0] : []}
        result={change === "result" ? { ...assembly } : assembly}
        name={change === "name" ? "Updated.step" : props.name}
      />);
      expect(screen.queryByText("Couldn't open AR. Tap to try again.")).not.toBeInTheDocument();
      await finishViewer(await openViewer());
      expect(exportArModel).toHaveBeenCalledTimes(2);
    }
    expect(viewer.isConnected).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(activateAR).toHaveBeenCalledOnce();
  });

  it.each(["unmount", "visible-set change"])("clears the load timeout and listeners on %s", async (action) => {
    vi.useFakeTimers();
    mockExport();
    const { rerender, unmount } = render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={mobileDevice} />);
    const viewer = await openViewer();
    const removeListener = vi.spyOn(viewer, "removeEventListener");
    const activateAR = vi.fn();
    Object.assign(viewer, { canActivateAR: true, activateAR });
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => {
      if (action === "unmount")
        unmount();
      else
        rerender(<ViewInArButton result={result} hidden={[0]} name="Plate.step" device={mobileDevice} />);
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(removeListener).toHaveBeenCalledWith("load", expect.any(Function));
    expect(removeListener).toHaveBeenCalledWith("error", expect.any(Function));
    expect(viewer.isConnected).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    await act(async () => {
      viewer.dispatchEvent(new Event("load"));
      vi.advanceTimersByTime(20000);
    });
    expect(activateAR).not.toHaveBeenCalled();
    expect(screen.queryByText("AR view could not open.")).not.toBeInTheDocument();
  });

  it.each(["load", "error", "timeout"])("removes both listeners and the timer after %s", async (event) => {
    vi.useFakeTimers();
    mockExport();
    render(<ViewInArButton result={result} hidden={[]} name="Plate.step" device={mobileDevice} />);
    const viewer = await openViewer();
    const removeListener = vi.spyOn(viewer, "removeEventListener");
    Object.assign(viewer, { canActivateAR: true, activateAR: vi.fn(async () => undefined) });
    await act(async () => {
      if (event === "timeout")
        vi.advanceTimersByTime(20000);
      else
        viewer.dispatchEvent(new Event(event));
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(removeListener).toHaveBeenCalledWith("load", expect.any(Function));
    expect(removeListener).toHaveBeenCalledWith("error", expect.any(Function));
    if (event === "load") {
      expect(screen.getByRole("button", { name: "Ready, tap to open" })).toBeEnabled();
    } else {
      expect(screen.getByText("AR view could not open.")).toBeInTheDocument();
      expect(viewer.isConnected).toBe(false);
      expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
      await finishViewer(await openViewer("Try again"));
      expect(exportArModel).toHaveBeenCalledTimes(2);
    }
  });
});
