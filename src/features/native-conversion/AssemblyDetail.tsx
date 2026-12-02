import { useId, useMemo } from "react";
import { Link } from "react-router-dom";
import type { BomLine } from "@/features/assembly-viewer/assembly-tree";
import { withLocalFixtureContext } from "@/features/quotes/fixture-navigation";
import { summarizeLinkedPartQuotes, type LinkedPartQuote } from "@/features/quotes/linked-part-quotes";
import type { JobFileRecord } from "@/features/quotes/types";
import { useQuoteIntelligenceWorkspace } from "@/features/quotes/use-quote-intelligence-workspace";
import { formatCurrency } from "@/features/quotes/utils";
import type { WorkspaceAccessScope } from "@/features/quotes/workspace-navigation";
import { cn } from "@/lib/utils";
import { buildAssemblyBom, displayPartName, type AssemblyBomRow } from "./assembly-bom";
import {
  buildAssemblyReferenceReport,
  referenceKey,
  type AssemblyReferenceReport,
  type DropReason,
} from "./reference-report";
import { useNativeConversion, type NativeConversion } from "./use-native-conversion";

/** Real quote data for the linked part jobs; a job missing from byJobId has no quote the viewer can read. */
export type AssemblyQuoteState = Readonly<{
  status: "loading" | "error" | "ready";
  byJobId: ReadonlyMap<string, LinkedPartQuote>;
}>;

const partHref = (jobId: string) => withLocalFixtureContext(`/parts/${jobId}`);
const DROP_SUFFIX: Record<DropReason, string | null> = { suppressed: null, excluded: "excluded", failed_load: "did not load" };
const micro = "font-mono text-[10px] font-medium uppercase tracking-[0.1em]";
const DASH = "—";

function PartName({ name, jobId, className }: Readonly<{ name: string; jobId: string | null; className?: string }>) {
  // Owner-tier entries carry no ids: the viewer may not be able to open the uploader's other jobs.
  return jobId
    ? <Link className={cn("min-w-0 break-words underline-offset-2 hover:text-paper-red hover:underline", className)} to={partHref(jobId)}>{name}</Link>
    : <span className={cn("min-w-0 break-words", className)}>{name}</span>;
}

function NestedParts({ report, rows }: Readonly<{ report: AssemblyReferenceReport; rows: AssemblyBomRow[] }>) {
  const quantityByKey = new Map(rows.map((row) => [row.key, row.quantity]));
  const notFound = [...report.missing, ...report.ambiguous];
  const itemClass = "grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-2 border-t border-paper-hairline py-2 first:border-t-0";
  const quantity = (key: string) => {
    const value = quantityByKey.get(key);
    return value == null ? null : <span className="whitespace-nowrap font-mono text-[11px] text-paper-muted">×{value}</span>;
  };
  return (
    <section aria-label="Nested parts" className="min-w-0 rounded-[2px] border border-paper-hairline">
      <p className={cn(micro, "border-b border-paper-hairline px-4 py-2.5 text-paper-muted")}>Nested parts</p>
      <div className="px-4 py-2 text-sm">
        {report.found.length > 0 ? (
          <ul aria-label="In 3D view">
            {report.found.map((entry) => (
              <li key={entry.name} className={itemClass}>
                <PartName name={displayPartName(entry.name)} jobId={entry.jobId} />
                {quantity(referenceKey(entry.name))}
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-2 text-paper-muted">No parts recorded in the 3D view yet.</p>
        )}
        {report.dropped.length > 0 ? (
          <div className="mt-4">
            <h4 className={cn(micro, "pb-1 pt-2 text-paper-red")}>Not in 3D view (suppressed in this configuration)</h4>
            <ul>
              {report.dropped.map((entry) => {
                const suffix = DROP_SUFFIX[entry.reason];
                return (
                  <li key={entry.name} className={itemClass}>
                    <span className="min-w-0 text-paper-muted">
                      <PartName name={displayPartName(entry.name)} jobId={entry.jobId} />
                      {suffix ? <span className="font-mono text-[11px]"> · {suffix}</span> : null}
                    </span>
                    <span className="whitespace-nowrap font-mono text-[11px] text-paper-muted">×{entry.instances}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
        {notFound.length > 0 ? (
          <div className="mt-4 text-paper-muted">
            <h4 className={cn(micro, "pb-1 pt-2")}>Not found</h4>
            <ul>
              {notFound.map((entry) => <li key={entry.name} className={itemClass}><span className="min-w-0 break-words">{displayPartName(entry.name)}</span></li>)}
            </ul>
            <p className="pt-1 text-xs">Upload or fix these in the reference check above.</p>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function quoteCells(row: AssemblyBomRow, quotes: AssemblyQuoteState) {
  const quote = row.jobId ? quotes.byJobId.get(row.jobId) ?? null : null;
  if (!quote) {
    const label = row.jobId && quotes.status === "loading" ? "Checking" : row.jobId && quotes.status === "error" ? "Unavailable" : "Needs quote";
    return { unit: null, ext: null, label };
  }
  const label = quote.source === "selected" ? "Selected" : `Lowest of ${quote.optionCount}`;
  return { unit: quote.unitPriceUsd, ext: row.quantity == null ? null : quote.unitPriceUsd * row.quantity, label };
}

function BillOfMaterials({ rows, quotes }: Readonly<{ rows: AssemblyBomRow[]; quotes: AssemblyQuoteState }>) {
  const headingId = useId();
  const priced = rows.map((row) => ({ row, ...quoteCells(row, quotes) }));
  const known = priced.filter((line) => line.ext !== null);
  const subtotal = known.reduce((sum, line) => sum + (line.ext ?? 0), 0);
  const footer = quotes.status === "loading" ? "Checking quotes…"
    : quotes.status === "error" ? "Couldn't load quotes."
    : known.length === 0 ? "No quotes yet."
    : `Quoted subtotal ${formatCurrency(subtotal)} across ${known.length} of ${rows.length} lines`;
  const th = cn(micro, "border-b border-paper-hairline bg-paper-surface px-4 py-2.5 text-left text-paper-muted");
  const td = "border-b border-paper-hairline px-4 py-3 align-top";
  const num = "text-right tabular-nums whitespace-nowrap";
  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <h3 id={headingId} className="mb-3 text-base font-medium">Bill of materials</h3>
      <div className="overflow-x-auto rounded-[2px] border border-paper-hairline">
        <table className="w-full min-w-[640px] border-collapse font-mono text-[13px] text-paper-data">
          <thead>
            <tr>
              <th scope="col" className={th}>Part</th>
              <th scope="col" className={cn(th, "text-right")}>Qty</th>
              <th scope="col" className={cn(th, "text-right")}>Unit</th>
              <th scope="col" className={cn(th, "text-right")}>Ext.</th>
              <th scope="col" className={th}>Quote</th>
              <th scope="col" className={th}>3D</th>
            </tr>
          </thead>
          <tbody>
            {priced.map(({ row, unit, ext, label }) => (
              <tr key={row.key} className="last:[&>td]:border-b-0">
                <td className={td}><PartName name={row.name} jobId={row.jobId} /></td>
                <td className={cn(td, num, row.quantity == null && "text-paper-muted")}>{row.quantity ?? DASH}</td>
                <td className={cn(td, num, unit === null && "text-paper-muted")}>{unit === null ? DASH : formatCurrency(unit)}</td>
                <td className={cn(td, num, ext === null && "text-paper-muted")}>{ext === null ? DASH : formatCurrency(ext)}</td>
                <td className={td}>{label}</td>
                <td className={cn(td, "whitespace-nowrap", !row.inView && "text-paper-muted")}>{row.inView ? "In view" : "Not in 3D view"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p role="status" className="mt-3 border border-paper-hairline bg-paper px-4 py-3 text-[13px] text-paper-muted">{footer}</p>
    </section>
  );
}

type Props = Readonly<{
  conversion: NativeConversion;
  /** Instance counts from the 3D viewer's STEP parse; absent until the viewer has read the file. */
  stepBom?: readonly BomLine[] | null;
  quotes: AssemblyQuoteState;
  className?: string;
}>;

/** Read-only assembly overview: the exported configuration, its nested parts, and a BOM priced only from real quotes. */
export function AssemblyDetail({ conversion, stepBom, quotes, className }: Props) {
  const headingId = useId();
  const report = useMemo(() => buildAssemblyReferenceReport(conversion), [conversion]);
  const rows = useMemo(() => buildAssemblyBom(report, stepBom), [report, stepBom]);
  return (
    <section aria-labelledby={headingId} className={cn("min-w-0 space-y-4 border-t border-paper-hairline pt-4", className)}>
      <div>
        <h2 id={headingId} className={cn(micro, "text-paper-muted")}>Assembly</h2>
        <p className="mt-2 break-words font-mono text-[13px]">Configuration · {conversion.exportedConfiguration ?? "not reported"}</p>
        <p className="mt-1 text-xs text-paper-muted">Other configurations need their own conversion.</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <NestedParts report={report} rows={rows} />
        <BillOfMaterials rows={rows} quotes={quotes} />
      </div>
    </section>
  );
}

/** The part page's assembly section: shown for a native assembly once its conversion row exists. */
export function AssemblyDetailSection({ cadFile, stepBom, accessScope, enabled, className }: Readonly<{
  cadFile: JobFileRecord | null | undefined;
  stepBom?: readonly BomLine[] | null;
  accessScope: WorkspaceAccessScope;
  enabled: boolean;
  className?: string;
}>) {
  const isAssembly = Boolean(cadFile && /\.sldasm$/i.test(cadFile.original_name));
  // Same query key as the CAD panel, so this reads the cached row instead of a second request.
  const conversionQuery = useNativeConversion(cadFile?.id ?? null, isAssembly);
  const conversion = conversionQuery.data?.conversion ?? null;
  const jobIds = useMemo(
    () => [...new Set((conversion?.reference_resolutions ?? []).flatMap((entry) =>
      (entry.status === "resolved" || entry.status === "dropped") && entry.jobId ? [entry.jobId] : []))],
    [conversion],
  );
  // One batched read for every linked part, through the same workspace query the part and list pages use.
  const { workspaceQuery } = useQuoteIntelligenceWorkspace(jobIds, enabled && isAssembly, accessScope);
  const quotes = useMemo<AssemblyQuoteState>(() => ({
    status: jobIds.length === 0 || workspaceQuery.data ? "ready" : workspaceQuery.isError ? "error" : "loading",
    byJobId: summarizeLinkedPartQuotes(workspaceQuery.data ?? []),
  }), [jobIds.length, workspaceQuery.data, workspaceQuery.isError]);
  if (!isAssembly || !conversion) return null;
  return <AssemblyDetail conversion={conversion} stepBom={stepBom} quotes={quotes} className={className} />;
}
