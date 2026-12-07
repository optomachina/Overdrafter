import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchImportedAssembly } from "@/features/quotes/api/cad-import-assembly-api";
import { isCadPackageImportEnabled } from "@/features/quotes/cad-package-import";
import { STATUS_TONE } from "@/components/quotes/status-tone";
import { cn } from "@/lib/utils";

const INITIAL_ROWS = 25;

type ImportedAssemblyPanelProps = {
  jobId: string;
  className?: string;
};

/**
 * OVD-1205: what a finished Pack and Go or assembly-STEP import recorded for this upload, the
 * top-level assembly and its bill of materials. Imported parts are items, not job parts, so
 * nothing else on the part page shows them. Renders nothing when the flag is off, the job has no
 * finished import, or the read fails (the progress card reports status).
 */
export function ImportedAssemblyPanel({ jobId, className }: ImportedAssemblyPanelProps) {
  const enabled = isCadPackageImportEnabled() && Boolean(jobId);
  const [expanded, setExpanded] = useState(false);
  const { data } = useQuery({
    queryKey: ["job-imported-assembly", jobId],
    queryFn: () => fetchImportedAssembly(jobId),
    enabled,
    retry: false,
  });
  if (!enabled || !data) return null;

  const shown = expanded ? data.lines : data.lines.slice(0, INITIAL_ROWS);
  const hidden = data.lines.length - shown.length;

  return (
    <section aria-label="Imported assembly" className={cn(STATUS_TONE.callout, "px-3 py-3", className)}>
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
              <tr key={line.key} className="border-b border-border/50 last:border-0">
                <td className="py-1 pr-2">
                  {line.name}
                  {line.partNumber ? <span className="ml-2 font-mono text-muted-foreground">{line.partNumber}</span> : null}
                </td>
                <td className="py-1 pr-2 text-muted-foreground">{line.configuration ?? "—"}</td>
                <td className="py-1 pr-2 text-right font-mono">{line.quantity}</td>
                <td className="py-1 text-muted-foreground">{line.purchased ? "Purchased" : "Made"}</td>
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
