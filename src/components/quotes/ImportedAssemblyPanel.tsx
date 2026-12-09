import { useImportedJobFile } from "@/features/quotes/use-imported-job-file";
import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { fetchImportedPartCollection } from "@/features/quotes/api/imported-part-collection-api";
import { VersionHistoryPanel } from "@/features/pdm-history/VersionHistoryPanel";
import { CadPreviewThumbnail } from "@/components/CadPreviewThumbnail";
import { ClientCadPreviewPanel } from "@/components/quotes/ClientQuoteAssetPanels";
import type { JobFileRecord } from "@/features/quotes/types";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchImportedAssembly } from "@/features/quotes/api/cad-import-assembly-api";
import { isCadPackageImportEnabled } from "@/features/quotes/cad-package-import";
import { STATUS_TONE } from "@/components/quotes/status-tone";
import { cn } from "@/lib/utils";
import { PartSourcingControl } from "@/components/quotes/PartSourcingControl";

const INITIAL_ROWS = 25;

type ImportedAssemblyPanelProps = {
  jobId: string;
  files?: readonly JobFileRecord[];
  className?: string;
};

/**
 * OVD-1205: what a finished Pack and Go or assembly-STEP import recorded for this upload, the
 * top-level assembly and its bill of materials. Imported parts are items, not job parts, so
 * nothing else on the part page shows them. Renders nothing when the flag is off, the job has no
 * finished import, or the read fails (the progress card reports status).
 */
export function ImportedAssemblyPanel({ jobId, files = [], className }: ImportedAssemblyPanelProps) {
  const location = useLocation();
  const focusedItemId = new URLSearchParams(location.search).get("item");
  const focusRef = useRef<HTMLElement>(null);
  const enabled = isCadPackageImportEnabled() && Boolean(jobId);
  const [expanded, setExpanded] = useState(false);
  const { data } = useQuery({
    queryKey: ["job-imported-assembly", jobId],
    queryFn: () => fetchImportedAssembly(jobId),
    enabled,
    retry: false,
  });
  const focused = useQuery({
    queryKey: ["imported-part-focus", jobId],
    queryFn: () => fetchImportedPartCollection([jobId]),
    enabled: enabled && Boolean(focusedItemId),
    retry: false,
  });
  const part = focused.data?.[0]?.parts.find((entry) => entry.itemId === focusedItemId);
  const partFile = useImportedJobFile(part?.jobFileId, files, enabled);
  const detailReady = Boolean(data && part);
  useEffect(() => {
    if (detailReady) {
      focusRef.current?.scrollIntoView?.({ block: "start" });
      focusRef.current?.focus({ preventScroll: true });
    }
  }, [detailReady, focusedItemId]);
  if (!enabled || !data) return null;

  const shown = expanded || focusedItemId ? data.lines : data.lines.slice(0, INITIAL_ROWS);
  const hidden = data.lines.length - shown.length;

  return (
    <section aria-label="Imported assembly" className={cn(STATUS_TONE.callout, "px-3 py-3", className)}>
      {focusedItemId ? <section ref={focusRef} tabIndex={-1} aria-label="Imported part detail" className="mb-4 rounded-[2px] border border-border p-3 focus:outline-none">
        {part ? <>
          <h2 className="text-base font-semibold">{part.name}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {part.partNumber ? <span>{part.partNumber}</span> : null}
            <PartSourcingControl target={{ itemId: part.itemId }} value={part.purchased ? "cots" : "custom"} />
            <span>Used in {data.name}</span>
          </div>
          {partFile ? <ClientCadPreviewPanel key={partFile.id} cadFile={partFile} className="mt-3" />
            : part.preview ? <div className="mt-3 h-24 w-24"><CadPreviewThumbnail asset={part.preview} fallbackSource={null} /></div> : null}
          {part.jobFileId ? <VersionHistoryPanel jobFileId={part.jobFileId} className="mt-3" /> : null}
        </> : <p className="text-xs text-muted-foreground">{focused.isLoading ? "Loading imported part…" : "This imported part could not be loaded. The assembly bill of materials is below."}</p>}
      </section> : null}
      <p className="text-sm font-medium">{data.name}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {data.configurationName ? `Configuration ${data.configurationName} · ` : ""}
        {data.lines.length} {data.lines.length === 1 ? "part" : "parts"} · {data.placements}{" "}
        {data.placements === 1 ? "placement" : "placements"}
        {data.status === "partial" ? " · some files were missing or unreadable" : ""}
      </p>
      {data.lines.length > 0 ? (
        <table className="mt-3 w-full text-left text-xs">
          <caption className="sr-only">Bill of materials</caption>
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col" className="py-1 pr-2 font-normal">Part</th>
              <th scope="col" className="py-1 pr-2 font-normal">Configuration</th>
              <th scope="col" className="py-1 pr-2 text-right font-normal">Qty</th>
              <th scope="col" className="py-1 font-normal">Source</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((line) => (
              <tr key={line.key} aria-selected={line.itemId === focusedItemId || undefined} className={cn("border-b border-border/50 last:border-0", line.itemId === focusedItemId && "bg-muted ring-1 ring-border")}>
                <td className="py-1 pr-2">
                  {line.name}
                  {line.partNumber ? <span className="ml-2 font-mono text-muted-foreground">{line.partNumber}</span> : null}
                </td>
                <td className="py-1 pr-2 text-muted-foreground">{line.configuration ?? "—"}</td>
                <td className="py-1 pr-2 text-right font-mono">{line.quantity}</td>
                <td className="py-1">{line.itemId ? <PartSourcingControl target={{ itemId: line.itemId }} value={line.purchased ? "cots" : "custom"} /> : (line.purchased ? "COTS" : "Custom")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">No bill of materials was recorded.</p>
      )}
      {hidden > 0 || expanded ? (
        <button
          type="button"
          className="mt-2 text-xs underline underline-offset-2"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show fewer" : `Show all ${data.lines.length} parts`}
        </button>
      ) : null}
      {data.warnings.length > 0 ? (
        <ul className="mt-3 list-disc pl-4 text-xs text-muted-foreground">
          {data.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
