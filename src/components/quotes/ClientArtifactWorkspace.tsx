import { useEffect, useState, type ReactNode } from "react";
import { Box, FileText } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export type ArtifactWorkspaceView = "cad" | "drawing";

type ClientArtifactWorkspaceProps = {
  itemKey: string;
  hasCad: boolean;
  hasCadPreview?: boolean;
  hasDrawing: boolean;
  cadPanel: ReactNode;
  drawingPanel: ReactNode;
  title?: string;
  description?: string;
  className?: string;
  /** `fill` (OVD-1227): the viewer takes its container's height and the CAD/Drawing switch overlays it. */
  layout?: "stacked" | "fill";
};

function getDefaultArtifactView(
  hasCad: boolean,
  hasCadPreview: boolean,
  hasDrawing: boolean,
): ArtifactWorkspaceView {
  if (hasCad && hasCadPreview) {
    return "cad";
  }

  if (hasDrawing) {
    return "drawing";
  }

  if (hasCad) {
    return "cad";
  }

  return "cad";
}

function WorkspaceEmptyState({
  title,
  body,
  fill,
}: {
  title: string;
  body: string;
  fill: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-center rounded-surface-lg border border-dashed border-ws-border bg-ws-inset p-8",
        fill ? "h-full" : "min-h-[460px]",
      )}
    >
      <div className="max-w-md text-center">
        <p className="text-lg font-medium text-foreground">{title}</p>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">{body}</p>
      </div>
    </div>
  );
}

export function ClientArtifactWorkspace({
  itemKey,
  hasCad,
  hasCadPreview = hasCad,
  hasDrawing,
  cadPanel,
  drawingPanel,
  title = "Part preview",
  description,
  className,
  layout = "stacked",
}: ClientArtifactWorkspaceProps) {
  const fill = layout === "fill";
  const availableStateKey = `${itemKey}:${hasCad ? "cad" : "no-cad"}:${hasCadPreview ? "preview" : "no-preview"}:${hasDrawing ? "drawing" : "no-drawing"}`;
  const [activeView, setActiveView] = useState<ArtifactWorkspaceView>(
    getDefaultArtifactView(hasCad, hasCadPreview, hasDrawing),
  );

  useEffect(() => {
    setActiveView(getDefaultArtifactView(hasCad, hasCadPreview, hasDrawing));
  }, [availableStateKey, hasCad, hasCadPreview, hasDrawing]);

  const viewList = (
    <TabsList
      className={cn(
        "rounded-[2px] border border-border p-0.5",
        fill ? "absolute right-2 top-2 z-10 h-auto bg-paper-surface" : "h-12 rounded-[4px] bg-muted sm:h-9",
      )}
    >
      <TabsTrigger
        value="cad"
        disabled={!hasCad}
        className={cn(
          "text-foreground/80 data-[state=active]:text-foreground data-[state=active]:shadow-none",
          fill
            ? "h-11 rounded-[2px] px-2.5 font-mono text-[11px] uppercase tracking-[0.08em] data-[state=active]:bg-paper-inset md:h-7"
            : "h-11 rounded-[3px] px-3 data-[state=active]:bg-background sm:h-8",
        )}
      >
        <Box className={cn("h-4 w-4", fill ? "mr-1.5 h-3.5 w-3.5" : "mr-2")} strokeWidth={fill ? 1.5 : 2} />
        CAD
      </TabsTrigger>
      <TabsTrigger
        value="drawing"
        disabled={!hasDrawing}
        className={cn(
          "text-foreground/80 data-[state=active]:text-foreground data-[state=active]:shadow-none",
          fill
            ? "h-11 rounded-[2px] px-2.5 font-mono text-[11px] uppercase tracking-[0.08em] data-[state=active]:bg-paper-inset md:h-7"
            : "h-11 rounded-[3px] px-3 data-[state=active]:bg-background sm:h-8",
        )}
      >
        <FileText className={cn("h-4 w-4", fill ? "mr-1.5 h-3.5 w-3.5" : "mr-2")} strokeWidth={fill ? 1.5 : 2} />
        Drawing
      </TabsTrigger>
    </TabsList>
  );

  return (
    <section
      className={cn(fill ? "relative flex h-full min-h-0 flex-col" : "border-t border-border pt-4", className)}
      aria-label={title}
    >
      <Tabs
        value={activeView}
        onValueChange={(value) => setActiveView(value as ArtifactWorkspaceView)}
        className={fill ? "flex min-h-0 flex-1 flex-col" : undefined}
      >
        {fill ? (
          <>
            <h2 className="sr-only">{title}</h2>
            {viewList}
          </>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-medium text-foreground">{title}</h2>
              {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
            </div>
            {viewList}
          </div>
        )}

        <TabsContent value="cad" className={fill ? "mt-0 min-h-0 flex-1" : "mt-4"}>
          {hasCad ? (
            cadPanel
          ) : (
            <WorkspaceEmptyState
              fill={fill}
              title={hasDrawing ? "CAD model not available" : "Artifacts will appear here"}
              body={hasDrawing
                ? "Attach a CAD file to add the 3D model to this part."
                : "CAD and drawing previews will populate as files become available."}
            />
          )}
        </TabsContent>

        <TabsContent value="drawing" className={fill ? "mt-0 min-h-0 flex-1" : "mt-4"}>
          {hasDrawing ? (
            drawingPanel
          ) : (
            <WorkspaceEmptyState
              fill={fill}
              title="Drawing not available"
              body="A PDF drawing will appear here once the part package includes one."
            />
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}
