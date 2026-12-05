import "@testing-library/jest-dom/vitest";
import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ClientCadPreviewPanel, ClientDrawingPreviewPanel } from "./ClientQuoteAssetPanels";
import type { DrawingPreviewData, JobFileRecord } from "@/features/quotes/types";
import { downloadStoredFileBlob } from "@/lib/stored-file";
import {
  DECK, FRAME, SHEET_METAL_RIVET, dollyCadFile, dollyConversion, renderWithProviders, sheetMetalRivetConversion,
} from "@/features/native-conversion/dolly-assembly.fixture";

const conversionMock = vi.hoisted(() => vi.fn(() => ({ data: null, isLoading: false })));
vi.mock("@/features/native-conversion/use-native-conversion", () => ({ useNativeConversion: conversionMock }));

const toastMock = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@/features/assembly-viewer/AssemblyViewer", () => ({
  default: ({ references }: { references?: ReactNode }) => <div>Mock assembly viewer{references}</div>,
}));

vi.mock("sonner", () => ({ toast: toastMock }));

vi.mock("@/components/CadModelThumbnail", () => ({
  CadModelThumbnail: ({
    fallbackActionLabel,
    onFallbackAction,
  }: {
    fallbackActionLabel?: string;
    onFallbackAction?: () => void;
  }) => (
    <div>
      <div>CAD Preview</div>
      {onFallbackAction ? (
        <button type="button" onClick={onFallbackAction}>
          {fallbackActionLabel ?? "Download CAD file"}
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock("@/lib/stored-file", () => ({
  downloadStoredFileBlob: vi.fn(),
  loadStoredDrawingPreviewPages: vi.fn(),
}));

const drawingFile = {
  storage_bucket: "job-files",
  storage_path: "org/drawing.pdf",
  original_name: "drawing.pdf",
} as unknown as JobFileRecord;

const cadFile = {
  id: "cad-1",
  storage_bucket: "job-files",
  storage_path: "org/model.step",
  original_name: "model.step",
} as unknown as JobFileRecord;

const emptyPreview = {
  pageCount: 0,
  thumbnail: null,
  pages: [],
} satisfies DrawingPreviewData;

describe("ClientDrawingPreviewPanel", () => {
  it("shows an explicit pending message when preview generation has not finished", () => {
    render(
      <ClientDrawingPreviewPanel
        drawingFile={drawingFile}
        drawingPreview={emptyPreview}
        state="pending"
        statusMessage="Drawing preview is still processing. The original PDF can still be downloaded."
      />,
    );

    expect(screen.getByText(/still processing/i)).toBeInTheDocument();
  });

  it("shows an explicit failed message when extraction failed", () => {
    render(
      <ClientDrawingPreviewPanel
        drawingFile={drawingFile}
        drawingPreview={emptyPreview}
        state="failed"
      />,
    );

    expect(screen.getByText(/generation failed/i)).toBeInTheDocument();
  });

  it("shows the preview load error when assets are unavailable", () => {
    render(
      <ClientDrawingPreviewPanel
        drawingFile={drawingFile}
        drawingPreview={emptyPreview}
        state="unavailable"
        statusMessage="Storage policy denied access."
      />,
    );

    expect(screen.getAllByText("Storage policy denied access.")).toHaveLength(2);
  });

  it("renders preview imagery when pages are available", () => {
    render(
      <ClientDrawingPreviewPanel
        drawingFile={drawingFile}
        drawingPreview={{
          pageCount: 1,
          thumbnail: null,
          pages: [
            {
              pageNumber: 1,
              storageBucket: "quote-artifacts",
              storagePath: "preview/page-1.png",
              width: 100,
              height: 100,
            },
          ],
        }}
        pages={[{ pageNumber: 1, url: "blob:preview" }]}
        state="ready"
      />,
    );

    const previewImage = screen.getByRole("img", { name: /drawing\.pdf page 1/i });
    expect(previewImage).toHaveClass("h-full", "w-full", "object-contain");
    expect(previewImage.parentElement).toHaveClass("h-[clamp(360px,58vh,680px)]");
  });

  it("prefers fitted preview imagery over the embedded PDF viewer", () => {
    render(
      <ClientDrawingPreviewPanel
        drawingFile={drawingFile}
        drawingPreview={emptyPreview}
        viewerMode="pdf"
        pdfUrl="blob:drawing-pdf"
        pages={[{ pageNumber: 1, url: "blob:preview" }]}
        state="ready"
      />,
    );

    expect(screen.getByRole("img", { name: /drawing\.pdf page 1/i })).toBeInTheDocument();
    expect(screen.queryByTitle("drawing.pdf PDF preview")).not.toBeInTheDocument();
  });

  it("renders the original PDF when a pdfUrl is provided", () => {
    render(
      <ClientDrawingPreviewPanel
        drawingFile={drawingFile}
        drawingPreview={emptyPreview}
        viewerMode="pdf"
        pdfUrl="blob:drawing-pdf"
        state="ready"
      />,
    );

    expect(screen.getByTitle("drawing.pdf PDF preview")).toHaveAttribute(
      "src",
      "blob:drawing-pdf#view=FitH&zoom=page-fit",
    );
  });

  it("keeps drawing actions compact and downloads from the icon action", () => {
    vi.mocked(downloadStoredFileBlob).mockImplementation(() => new Promise(() => {}));

    render(
      <ClientDrawingPreviewPanel
        drawingFile={drawingFile}
        drawingPreview={emptyPreview}
        state="ready"
        onOpenDialog={vi.fn()}
      />,
    );

    const actionRow = screen.getByRole("button", { name: "Expand" }).parentElement;
    expect(actionRow).toHaveClass("flex-wrap", "sm:flex-nowrap");
    const downloadButton = screen.getByRole("button", { name: "Download drawing" });
    expect(downloadButton).toHaveAttribute("title", "Download drawing.pdf");
    expect(downloadButton).toHaveClass("rounded-[2px]");
    expect(downloadButton).not.toHaveTextContent(/download/i);
    fireEvent.click(downloadButton);
    expect(downloadStoredFileBlob).toHaveBeenCalledWith(drawingFile);
    expect(screen.queryByText(/drawing remains the source of truth/i)).not.toBeInTheDocument();
  });

  it("reports drawing download failures from the icon action", async () => {
    const downloadError = new Error("storage unavailable");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    toastMock.error.mockClear();
    vi.mocked(downloadStoredFileBlob).mockRejectedValueOnce(downloadError);

    render(
      <ClientDrawingPreviewPanel
        drawingFile={drawingFile}
        drawingPreview={emptyPreview}
        state="ready"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Download drawing" }));

    try {
      await waitFor(() => {
        expect(toastMock.error).toHaveBeenCalledWith("Failed to download drawing file.");
      });
      expect(consoleError).toHaveBeenCalledWith("Failed to download drawing file", downloadError);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("never renders raw PDF header text when PDF mode is selected", () => {
    render(
      <ClientDrawingPreviewPanel
        drawingFile={drawingFile}
        drawingPreview={emptyPreview}
        viewerMode="pdf"
        pdfUrl="blob:drawing-pdf"
        state="ready"
      />,
    );

    expect(screen.queryByText("PDF-1.4")).not.toBeInTheDocument();
    expect(screen.queryByText(/xref/i)).not.toBeInTheDocument();
  });
});

describe("ClientCadPreviewPanel", () => {
  it("opens the STEP viewer and offers native export guidance", async () => {
    const { unmount } = render(<ClientCadPreviewPanel cadFile={cadFile} />);
    fireEvent.click(screen.getByRole("button", { name: "Open 3D viewer" }));
    expect(await screen.findByText("Mock assembly viewer")).toBeInTheDocument();
    unmount();
    render(<ClientCadPreviewPanel cadFile={{ ...cadFile, original_name: "model.sldasm" }} />);
    expect(screen.queryByRole("button", { name: "Open 3D viewer" })).not.toBeInTheDocument();
    expect(screen.getByText(/Couldn.t convert this file/)).toBeInTheDocument();
  });
  it("shows conversion progress for queued and claimed files", () => {
    for (const status of ["queued", "claimed"]) {
      conversionMock.mockReturnValueOnce({ data: { conversion: { status }, derivedFile: null }, isLoading: false } as never);
      const { unmount } = render(<ClientCadPreviewPanel cadFile={{ ...cadFile, original_name: "model.sldprt" }} />);
      expect(screen.getByText(/Converting to 3D/)).toBeInTheDocument();
      unmount();
    }
  });

  it("opens the derived STEP preview after conversion", async () => {
    conversionMock.mockReturnValue({ data: { conversion: { status: "succeeded" }, derivedFile: cadFile }, isLoading: false } as never);
    render(<ClientCadPreviewPanel cadFile={{ ...cadFile, original_name: "model.sldasm" }} />);
    expect(screen.getByText("Converted by SOLIDWORKS")).toBeInTheDocument();
    expect(screen.getByText("CAD Preview")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open 3D viewer" }));
    expect(await screen.findByText("Mock assembly viewer")).toBeInTheDocument();
    conversionMock.mockReturnValue({ data: null, isLoading: false });
  });

  it("lists the missing files of a conversion that has only missing_references, in the panel and in the viewer", async () => {
    // Shape of the prod "Dolly Configs r3" conversion, which ran before reference_resolutions existed.
    conversionMock.mockReturnValue({ data: { conversion: { status: "succeeded", missing_references: ["2426T65_Cardinal Caster.SLDPRT", "Dolly Frame Weldment TS1.5.SLDPRT"], reference_resolutions: [] }, derivedFile: cadFile }, isLoading: false } as never);
    renderWithProviders(<ClientCadPreviewPanel cadFile={{ ...cadFile, original_name: "Dolly Configs r3.SLDASM" }} />);
    expect(screen.getByRole("heading", { name: "This assembly needs these 2 files" })).toBeInTheDocument();
    expect(screen.getByText("0 found · 2 missing · 0 not sure")).toBeInTheDocument();
    expect(screen.getByText("Dolly Frame Weldment TS1.5.SLDPRT")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open 3D viewer" }));
    expect(await within(screen.getByRole("dialog")).findByText("2426T65_Cardinal Caster.SLDPRT")).toBeInTheDocument();
    conversionMock.mockReturnValue({ data: null, isLoading: false });
  });

  it("names the exported configuration and lists the parts it turned off in the reference check", async () => {
    conversionMock.mockReturnValue({ data: { conversion: { ...sheetMetalRivetConversion(), exportedConfiguration: SHEET_METAL_RIVET }, derivedFile: cadFile }, isLoading: false } as never);
    renderWithProviders(<ClientCadPreviewPanel cadFile={dollyCadFile} />);
    expect(screen.getByText(`Converted by SOLIDWORKS · Configuration: ${SHEET_METAL_RIVET}`)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("2 found · 4 missing · 0 not sure · 2 not in 3D view");
    expect(screen.getByText(`Configuration: ${SHEET_METAL_RIVET}`)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Not in the 3D view" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: DECK })).toHaveAttribute("href", "/parts/job-deck");
    // The panel covers the dropped parts; there is no second notice.
    expect(screen.queryByText(/turned off in configuration/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open 3D viewer" }));
    expect(await screen.findByText("Mock assembly viewer")).toBeInTheDocument();
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("heading", { name: "Not in the 3D view" })).toBeInTheDocument();
    expect(dialog.getAllByText(`suppressed in configuration ${SHEET_METAL_RIVET}`)).toHaveLength(2);
    expect(dialog.getByText(FRAME)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    conversionMock.mockReturnValue({ data: null, isLoading: false });
  });

  it("shows no reference check when a finished conversion has no references", () => {
    conversionMock.mockReturnValue({ data: { conversion: { status: "succeeded", missing_references: [], reference_resolutions: [] }, derivedFile: cadFile }, isLoading: false } as never);
    renderWithProviders(<ClientCadPreviewPanel cadFile={{ ...cadFile, original_name: "model.sldasm" }} />);
    expect(screen.queryByRole("heading", { name: /This assembly needs/ })).not.toBeInTheDocument();
    conversionMock.mockReturnValue({ data: null, isLoading: false });
  });

  it("shows the reference check for a native assembly in the panel and in the viewer", async () => {
    conversionMock.mockReturnValue({ data: { conversion: dollyConversion(), derivedFile: cadFile }, isLoading: false } as never);
    renderWithProviders(<ClientCadPreviewPanel cadFile={dollyCadFile} />);
    expect(screen.getByRole("heading", { name: "This assembly needs these 6 files" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open 3D viewer" }));
    expect(await screen.findByText("Mock assembly viewer")).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).getByRole("heading", { name: "This assembly needs these 6 files" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    conversionMock.mockReturnValue({ data: null, isLoading: false });
  });

  it("keeps the previous STEP visible with a failure notice", async () => {
    conversionMock.mockReturnValue({ data: { conversion: { status: "failed" }, derivedFile: cadFile }, isLoading: false } as never);
    render(<ClientCadPreviewPanel cadFile={{ ...cadFile, original_name: "model.sldprt" }} />);
    expect(screen.getByText(/Couldn't convert this file again/)).toHaveTextContent("Showing the previous conversion");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open 3D viewer" }));
    expect(await screen.findByText("Mock assembly viewer")).toBeInTheDocument();
    conversionMock.mockReturnValue({ data: null, isLoading: false });
  });

  it("shows STEP export guidance on failure", () => {
    conversionMock.mockReturnValueOnce({ data: { conversion: { status: "failed" }, derivedFile: null }, isLoading: false } as never);
    render(<ClientCadPreviewPanel cadFile={{ ...cadFile, original_name: "model.sldprt" }} />);
    expect(screen.getByText(/Couldn't convert this file/)).toBeInTheDocument();
  });
  it("keeps only the preview fallback CAD download inside the panel", async () => {
    vi.mocked(downloadStoredFileBlob).mockImplementation(() => new Promise(() => {}));

    render(<ClientCadPreviewPanel cadFile={cadFile} />);

    expect(screen.queryByText("CAD / isometric")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Manufacturing view" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "CAD preview" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download CAD file" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /download model\.step/i }));

    expect(downloadStoredFileBlob).toHaveBeenCalledWith(cadFile);
  });

  it("reports CAD download failures from the preview fallback action", async () => {
    const downloadError = new Error("storage unavailable");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    toastMock.error.mockClear();
    vi.mocked(downloadStoredFileBlob).mockRejectedValueOnce(downloadError);

    render(<ClientCadPreviewPanel cadFile={cadFile} />);
    fireEvent.click(screen.getByRole("button", { name: /download model\.step/i }));

    try {
      await waitFor(() => {
        expect(toastMock.error).toHaveBeenCalledWith("Failed to download CAD file.");
      });
      expect(consoleError).toHaveBeenCalledWith("Failed to download CAD file", downloadError);
    } finally {
      consoleError.mockRestore();
    }
  });
});
