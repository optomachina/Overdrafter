import { ClientCadPreviewPanel, ClientDrawingPreviewPanel } from "@/components/quotes/ClientQuoteAssetPanels";
import { ClientArtifactWorkspace } from "@/components/quotes/ClientArtifactWorkspace";
import type { DrawingPreviewPage, DrawingPreviewState } from "@/components/quotes/ClientQuoteAssetPanels";
import type { BomLine } from "@/features/assembly-viewer/assembly-tree";
import type { AssemblyReferenceActions } from "@/features/native-conversion/AssemblyReferencesPanel";
import type { DrawingPreviewData, JobFileRecord } from "@/features/quotes/types";
import { isStepPreviewableFile } from "@/lib/cad-preview";
import type { StoredFileViewerMode } from "@/lib/file-viewer";

type PartViewerRowProps = {
  readonly itemKey: string;
  readonly cadFile: JobFileRecord | null | undefined;
  readonly drawingFile: JobFileRecord | null | undefined;
  readonly drawingPreview: DrawingPreviewData | null | undefined;
  readonly drawingPdfUrl: string | null;
  readonly drawingPreviewPageUrls: DrawingPreviewPage[];
  readonly drawingViewerMode: StoredFileViewerMode;
  readonly drawingPreviewState: DrawingPreviewState;
  readonly drawingPreviewStatusMessage: string | null;
  readonly isLoading: boolean;
  readonly onOpenDialog?: () => void;
  readonly referenceActions?: AssemblyReferenceActions;
  readonly excludedBomGroups?: ReadonlySet<string>;
  readonly onAssemblyBom?: (bom: BomLine[], previewJobFileId: string) => void;
  /** `fill` (OVD-1227): the viewer takes its container's height with overlaid controls. */
  readonly layout?: "stacked" | "fill";
  readonly className?: string;
};

export function PartViewerRow({
  itemKey,
  cadFile,
  drawingFile,
  drawingPreview,
  drawingPdfUrl,
  drawingPreviewPageUrls,
  drawingViewerMode,
  drawingPreviewState,
  drawingPreviewStatusMessage,
  isLoading,
  onOpenDialog,
  referenceActions,
  onAssemblyBom,
  excludedBomGroups,
  layout = "stacked",
  className,
}: PartViewerRowProps) {
  const panelClassName = layout === "fill" ? undefined : "rounded-[8px] border-0 bg-transparent p-0";
  const hasCadPreview = Boolean(cadFile && isStepPreviewableFile(cadFile.original_name));

  return (
    <ClientArtifactWorkspace
      itemKey={itemKey}
      hasCad={Boolean(cadFile)}
      hasCadPreview={hasCadPreview}
      hasDrawing={Boolean(drawingFile)}
      layout={layout}
      className={className}
      cadPanel={(
        <ClientCadPreviewPanel
          cadFile={cadFile ?? null}
          className={panelClassName}
          layout={layout}
          referenceActions={referenceActions}
          onAssemblyBom={onAssemblyBom}
          excludedBomGroups={excludedBomGroups}
        />
      )}
      drawingPanel={<ClientDrawingPreviewPanel
        drawingFile={drawingFile ?? null}
        drawingPreview={drawingPreview ?? { pageCount: 0, thumbnail: null, pages: [] }}
        viewerMode={drawingViewerMode}
        pdfUrl={drawingPdfUrl}
        pages={drawingPreviewPageUrls.length > 0 ? drawingPreviewPageUrls : undefined}
        state={drawingPreviewState}
        statusMessage={drawingPreviewStatusMessage}
        isLoading={isLoading}
        onOpenDialog={onOpenDialog}
        className={panelClassName}
        layout={layout}
      />}
    />
  );
}
