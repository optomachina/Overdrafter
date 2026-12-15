import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { AlertCircle, Box, Download, Expand, FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { CadModelThumbnail } from "@/components/CadModelThumbnail";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

import { AssemblyReferencesPanel, type AssemblyReferenceActions } from "@/features/native-conversion/AssemblyReferencesPanel";
import { buildAssemblyReferenceReport, shouldShowReferenceReport } from "@/features/native-conversion/reference-report";
import { useNativeConversion } from "@/features/native-conversion/use-native-conversion";
import type { BomLine } from "@/features/assembly-viewer/assembly-tree";
import type { DrawingPreviewData, JobFileRecord } from "@/features/quotes/types";
import {
  createCadPreviewSourceFromJobFile,
  isStepPreviewableFile,
} from "@/lib/cad-preview";
import type { StoredFileViewerMode } from "@/lib/file-viewer";
import { resolveStoredFileViewerMode } from "@/lib/file-viewer";
import { downloadStoredFileBlob, loadStoredDrawingPreviewPages } from "@/lib/stored-file";
import { cn } from "@/lib/utils";

const AssemblyViewer = lazy(() => import("@/features/assembly-viewer/AssemblyViewer"));

type DownloadableFile = Pick<JobFileRecord, "storage_bucket" | "storage_path" | "original_name">;
export type DrawingPreviewPage = {
  pageNumber: number;
  url: string;
};

export type DrawingPreviewState = "missing" | "ready" | "pending" | "failed" | "unavailable";

type DrawingViewportProps = Readonly<{
  activePage: DrawingPreviewPage | null;
  drawingName: string;
  emptyState: string;
  fittedPdfUrl: string | null;
  isLoading: boolean;
  state: DrawingPreviewState;
  statusMessage: string | null | undefined;
  viewerMode: StoredFileViewerMode;
}>;

function DrawingViewport({
  activePage,
  drawingName,
  emptyState,
  fittedPdfUrl,
  isLoading,
  state,
  statusMessage,
  viewerMode,
}: DrawingViewportProps) {
  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (activePage) {
    return (
      <img
        src={activePage.url}
        alt={`${drawingName} page ${activePage.pageNumber}`}
        className="h-full w-full object-contain p-2"
      />
    );
  }

  if (fittedPdfUrl && viewerMode === "pdf") {
    return (
      <iframe
        src={fittedPdfUrl}
        title={`${drawingName} PDF preview`}
        className="h-full w-full border-0 bg-background"
      />
    );
  }

  const showErrorIcon = state === "failed" || state === "unavailable";
  return (
    <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
      {showErrorIcon ? <AlertCircle className="h-6 w-6 text-muted-foreground" /> : null}
      <div>{emptyState}</div>
      {state === "unavailable" && statusMessage ? (
        <div className="text-xs text-muted-foreground">{statusMessage}</div>
      ) : null}
    </div>
  );
}

function fitPdfPreviewToViewport(url: string) {
  const separator = url.includes("#") ? "&" : "#";
  return `${url}${separator}view=FitH&zoom=page-fit`;
}

async function downloadStoredFile(file: DownloadableFile) {
  const blob = await downloadStoredFileBlob(file);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.original_name;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function ClientDrawingPreviewPanel({
  drawingFile,
  drawingPreview,
  viewerMode,
  pdfUrl,
  pages,
  state,
  statusMessage,
  isLoading = false,
  onOpenDialog,
  className,
  layout = "stacked",
}: {
  drawingFile: JobFileRecord | null;
  drawingPreview: DrawingPreviewData;
  viewerMode?: StoredFileViewerMode;
  pdfUrl?: string | null;
  pages?: DrawingPreviewPage[];
  state?: DrawingPreviewState;
  statusMessage?: string | null;
  isLoading?: boolean;
  onOpenDialog?: () => void;
  className?: string;
  /** `fill` (OVD-1227): the drawing takes its container's height and its actions overlay it. */
  layout?: "stacked" | "fill";
}) {
  const fill = layout === "fill";
  const [activePageNumber, setActivePageNumber] = useState<number | null>(null);
  const [localPages, setLocalPages] = useState<DrawingPreviewPage[]>([]);
  const [isLocalLoading, setIsLocalLoading] = useState(false);
  const resolvedState: DrawingPreviewState =
    state ?? (!drawingFile ? "missing" : drawingPreview.pages.length > 0 ? "ready" : "pending");
  const resolvedPages = pages ?? localPages;
  const resolvedLoading = pages ? isLoading : isLocalLoading;
  const hasPdfPreview = typeof pdfUrl === "string" && pdfUrl.length > 0;
  const fittedPdfUrl = hasPdfPreview ? fitPdfPreviewToViewport(pdfUrl) : null;
  const resolvedViewerMode = viewerMode ?? resolveStoredFileViewerMode(drawingFile);

  useEffect(() => {
    if (pages) {
      return;
    }

    let isActive = true;
    let objectUrls: string[] = [];

    if (!drawingFile || drawingPreview.pages.length === 0) {
      setLocalPages([]);
      setIsLocalLoading(false);
      return;
    }

    setIsLocalLoading(true);

    void loadStoredDrawingPreviewPages(drawingFile, drawingPreview.pages)
      .then((nextPages) => {
        objectUrls = nextPages.map((page) => page.url);

        if (!isActive) {
          objectUrls.forEach((url) => URL.revokeObjectURL(url));
          return;
        }

        setLocalPages(nextPages);
      })
      .catch(() => {
        if (!isActive) {
          return;
        }

        setLocalPages([]);
      })
      .finally(() => {
        if (isActive) {
          setIsLocalLoading(false);
        }
      });

    return () => {
      isActive = false;
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [drawingFile, drawingPreview.pages, pages]);

  useEffect(() => {
    setActivePageNumber((current) =>
      current !== null && resolvedPages.some((page) => page.pageNumber === current)
        ? current
        : resolvedPages[0]?.pageNumber ?? null,
    );
  }, [resolvedPages]);

  const activePage =
    resolvedPages.find((page) => page.pageNumber === activePageNumber) ?? resolvedPages[0] ?? null;

  const emptyState = useMemo(() => {
    switch (resolvedState) {
      case "missing":
        return "PDF drawing missing. Upload a drawing file to validate extracted dimensions and notes.";
      case "pending":
        return "Drawing preview is still processing. The original PDF can still be downloaded.";
      case "failed":
        return "Drawing preview generation failed. Download the original PDF while this is investigated.";
      case "unavailable":
        return statusMessage ?? "Drawing preview could not be loaded. The original PDF can still be downloaded.";
      default:
        return resolvedViewerMode === "text"
          ? "Text previews are not available in the drawing pane. Download the original file instead."
          : "Preview not available yet. The original PDF can still be downloaded.";
    }
  }, [resolvedState, resolvedViewerMode, statusMessage]);

  const drawingActions = drawingFile ? (
    <div className={cn("flex flex-wrap gap-2 sm:shrink-0 sm:flex-nowrap", fill && "absolute left-2 top-2 z-10 gap-1")}>
      {onOpenDialog && resolvedState !== "missing" ? (
        <Button
          type="button"
          variant="outline"
          className={cn(
            "border-border text-foreground hover:bg-accent",
            fill
              ? "h-11 rounded-[2px] bg-paper-surface px-2.5 font-mono text-[11px] uppercase tracking-[0.08em] md:h-8"
              : "rounded-full bg-transparent",
          )}
          onClick={onOpenDialog}
        >
          <Expand className={cn("h-4 w-4", fill ? "mr-1" : "mr-2")} />
          Expand
        </Button>
      ) : null}
      <Button
        type="button"
        size="icon"
        variant="outline"
        aria-label="Download drawing"
        title={`Download ${drawingFile.original_name}`}
        className={cn(
          "rounded-[2px] border-border text-foreground hover:bg-accent",
          fill ? "h-11 w-11 bg-paper-surface md:h-8 md:w-8" : "h-9 w-9 bg-transparent",
        )}
        onClick={() => {
          void downloadStoredFile(drawingFile).catch((error) => {
            console.error("Failed to download drawing file", error);
            toast.error("Failed to download drawing file.");
          });
        }}
      >
        <Download className="h-4 w-4" />
      </Button>
    </div>
  ) : null;

  return (
    <section
      className={cn(
        fill ? "relative flex h-full min-h-0 flex-col" : "rounded-[26px] border border-border bg-ws-card p-5",
        className,
      )}
    >
      {fill ? drawingActions : (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Drawing</p>
          </div>
          {drawingActions}
        </div>
      )}

      <div
        className={cn(
          "overflow-hidden border border-border bg-muted",
          fill ? "flex min-h-0 flex-1 flex-col rounded-[2px]" : "mt-4 rounded-[22px]",
        )}
      >
        <div
          data-artifact-viewport="drawing"
          className={cn("bg-background", fill ? "min-h-0 flex-1" : "h-[clamp(360px,58vh,680px)]")}
        >
          <DrawingViewport
            activePage={activePage}
            drawingName={drawingFile?.original_name ?? "Drawing"}
            emptyState={emptyState}
            fittedPdfUrl={fittedPdfUrl}
            isLoading={resolvedLoading}
            state={resolvedState}
            statusMessage={statusMessage}
            viewerMode={resolvedViewerMode}
          />
        </div>

        {resolvedPages.length > 1 ? (
          <div className={cn("flex flex-wrap gap-2 border-t border-border", fill ? "px-2 py-1.5" : "px-4 py-3")}>
            {resolvedPages.map((page) => (
              <button
                key={page.pageNumber}
                type="button"
                onClick={() => setActivePageNumber(page.pageNumber)}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs transition",
                  activePageNumber === page.pageNumber
                    ? "border-border bg-primary text-primary-foreground"
                    : "border-border bg-transparent text-foreground/80 hover:bg-accent",
                )}
              >
                Page {page.pageNumber}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function ClientCadPreviewPanel({
  cadFile,
  className,
  referenceActions,
  onAssemblyBom,
  excludedBomGroups,
  layout = "stacked",
}: {
  cadFile: JobFileRecord | null;
  className?: string;
  /** `fill` (OVD-1227): the model takes its container's height and its controls overlay it. */
  layout?: "stacked" | "fill";
  /** Upload and reconvert controls for a native assembly's referenced files; omitted where the page is read-only. */
  referenceActions?: AssemblyReferenceActions;
  /** Instance counts from the 3D viewer's STEP parse, reported once the viewer has read the file, with that file's id. */
  onAssemblyBom?: (bom: BomLine[], previewJobFileId: string) => void;
  excludedBomGroups?: ReadonlySet<string>;
}) {
  const [viewerOpen, setViewerOpen] = useState(false);
  const fill = layout === "fill";
  const emptyHeight = fill ? "h-full" : "min-h-[320px]";
  const isNative = Boolean(cadFile && /\.(sldasm|sldprt)$/i.test(cadFile.original_name));
  const isAssembly = Boolean(cadFile && /\.sldasm$/i.test(cadFile.original_name));
  const conversion = useNativeConversion(cadFile?.id ?? null, isNative);
  const conversionRow = conversion.data?.conversion ?? null;
  const conversionStatus = conversionRow?.status;
  // A reconversion keeps the last output until the new run completes, so show it in any status.
  const convertedFile = conversion.data?.derivedFile ?? null;
  const previewFile = isNative ? convertedFile : cadFile;
  const exportedConfiguration = convertedFile ? conversionRow?.exportedConfiguration ?? null : null;
  const converting = conversion.isLoading || conversionStatus === "queued" || conversionStatus === "claimed";
  // The latest run failed but an earlier one left a STEP: keep showing it, flagged as possibly out of date.
  const staleAfterFailure = isNative && conversionStatus === "failed" && Boolean(convertedFile);
  const referenceReport = useMemo(() => buildAssemblyReferenceReport(conversionRow), [conversionRow]);
  const showReferences = Boolean(cadFile) && isAssembly && shouldShowReferenceReport(conversionStatus, referenceReport);
  const referencesPanel = (actions?: AssemblyReferenceActions, panelClassName?: string) => showReferences && cadFile ? (
    <AssemblyReferencesPanel
      sourceJobFileId={cadFile.id}
      status={conversionStatus ?? null}
      report={referenceReport}
      exportedConfiguration={conversionRow?.exportedConfiguration ?? null}
      actions={actions}
      className={panelClassName}
    />
  ) : null;
  const previewSource = useMemo(
    () => (previewFile ? createCadPreviewSourceFromJobFile(previewFile) : null),
    [previewFile],
  );
  const previewable = previewFile ? isStepPreviewableFile(previewFile.original_name) : false;
  // The viewer reports counts for the source it parsed; tag them with that file so a reconversion's new STEP is never mixed in.
  const previewFileId = previewFile?.id ?? null;
  const handleBom = useMemo(
    () => (onAssemblyBom && previewFileId ? (bom: BomLine[]) => onAssemblyBom(bom, previewFileId) : undefined),
    [onAssemblyBom, previewFileId],
  );

  const conversionNote = isNative && previewable && previewSource && !staleAfterFailure
    ? <p className={cn("text-xs text-muted-foreground", fill ? "absolute bottom-2 left-2 z-10 max-w-[60%] truncate font-mono text-[11px]" : "mt-2")}>{converting ? "Converted by SOLIDWORKS · converting again…" : "Converted by SOLIDWORKS"}{exportedConfiguration && <> · Configuration: {exportedConfiguration}</>}</p>
    : null;
  // Advisory, so no alert role: Playwright journeys assert that a page has no alert.
  const staleNote = staleAfterFailure
    ? <p className={cn("rounded-[2px] border border-amber-600/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-950 dark:text-amber-100", fill ? "absolute left-2 right-36 top-2 z-10" : "mt-2 rounded-[8px]")}>Couldn't convert this file again. Showing the previous conversion, which may be out of date. Upload a STEP export to see the latest version in 3D.</p>
    : null;
  const openViewer = previewable && previewSource
    ? <Button type="button" variant="outline" className={fill ? "absolute bottom-2 right-2 z-10 h-11 rounded-[2px] border-border bg-paper-surface px-3 font-mono text-[11px] uppercase tracking-[0.08em] md:h-8" : "mt-3"} onClick={() => setViewerOpen(true)}>Open 3D viewer</Button>
    : null;

  return (
    <section className={cn(fill ? "relative flex h-full min-h-0 flex-col" : "rounded-[26px] border border-border bg-ws-card p-5", className)}>
      {fill ? null : (
        <div className="flex items-center gap-3">
          <p className="rounded-full border border-border bg-accent px-3 py-1 text-xs text-foreground">CAD preview</p>
        </div>
      )}
      {conversionNote}
      {staleNote}
      {openViewer}
      <Dialog open={viewerOpen} onOpenChange={setViewerOpen}><DialogContent aria-describedby={undefined} className="h-[100dvh] w-screen max-w-none p-0"><DialogTitle className="sr-only">3D viewer</DialogTitle>{previewSource && <Suspense fallback={<p>Loading 3D viewer…</p>}><AssemblyViewer excludedBomGroups={excludedBomGroups} source={previewSource} onClose={() => setViewerOpen(false)} onBom={handleBom} references={referencesPanel(undefined, "border-0 bg-transparent p-0")} /></Suspense>}</DialogContent></Dialog>
      <div className={cn("overflow-hidden border border-border bg-muted", fill ? "min-h-0 flex-1 rounded-[2px]" : "mt-4 rounded-[22px]")}>
        {!cadFile ? (
          <div className={cn("flex flex-col items-center justify-center px-6 text-center", emptyHeight)}>
            <div className="rounded-full border border-border bg-accent p-3 text-foreground/80">
              <Box className="h-6 w-6" />
            </div>
            <p className="mt-4 text-sm font-medium text-foreground">CAD missing</p>
            <p className="mt-2 max-w-[18rem] text-sm text-muted-foreground">
              Upload a STEP or native CAD file to review geometry beside the drawing.
            </p>
          </div>
        ) : isNative && !previewable ? (
          <div className={cn("flex items-center justify-center px-6 text-center text-sm text-muted-foreground", emptyHeight)}>
            {converting
              ? "Converting to 3D… (usually under a minute when the converter is online)"
              : "Couldn't convert this file. Upload a STEP export to see it in 3D."}
          </div>
        ) : previewable && previewSource && previewFile ? (
          <CadModelThumbnail
            source={previewSource}
            className={fill ? "h-full w-full !rounded-none !border-0 !bg-transparent !shadow-none" : "h-[320px] w-full"}
            framing={fill ? "fit" : "default"}
            fallbackActionLabel={`Download ${previewFile.original_name}`}
            onFallbackAction={() => {
              void downloadStoredFile(previewFile).catch((error) => {
                console.error("Failed to download CAD file", error);
                toast.error("Failed to download CAD file.");
              });
            }}
          />
        ) : (
          <div className={cn("flex flex-col items-center justify-center px-6 text-center", emptyHeight)}>
            <div className="rounded-full border border-border bg-accent p-3 text-foreground/80">
              <FileText className="h-6 w-6" />
            </div>
            <p className="mt-4 text-sm font-medium text-foreground">{cadFile.original_name}</p>
            <p className="mt-2 max-w-[18rem] text-sm text-muted-foreground">
              Interactive preview currently supports `.step` and `.stp`. Other CAD formats remain downloadable.
            </p>
          </div>
        )}
      </div>
      {/* The one-screen page (fill) shows the referenced-file report in its Files tab, not under the viewer. */}
      {fill ? null : referencesPanel(referenceActions, "mt-4")}
    </section>
  );
}
