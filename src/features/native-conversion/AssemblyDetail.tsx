import { useId, useMemo } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { DeletedPartRow } from "@/components/bulk/DeletedPartRow";
import { markDeletedBomParts, type BomRowState } from "@/features/trash/deleted-bom-parts";
import { useTrashActions } from "@/features/trash/use-trash-actions";
import type { BomLine } from "@/features/assembly-viewer/assembly-tree";
import { withLocalFixtureContext } from "@/features/quotes/fixture-navigation";
import { summarizeLinkedPartQuotes, unavailableQuoteJobIds, type LinkedPartQuote } from "@/features/quotes/linked-part-quotes";
import type { JobFileRecord } from "@/features/quotes/types";
import { useQuoteIntelligenceWorkspace } from "@/features/quotes/use-quote-intelligence-workspace";
import type { WorkspaceAccessScope } from "@/features/quotes/workspace-navigation";
import { cn } from "@/lib/utils";
import {
  buildAssemblyBom,
  buildAssemblyPartTree,
  exportReportState,
  stepBomForConversion,
  type AssemblyBomRow,
  type AssemblyPartState,
  type AssemblyTreeNode,
  type ExportReportState,
  type KeyedStepBom,
} from "./assembly-bom";
import { buildAssemblyReferenceReport, type AssemblyReferenceReport, type ConversionStatus, type DropReason } from "./reference-report";
import { useNativeConversion, type NativeConversion } from "./use-native-conversion";

/**
 * Real quote data for the linked part jobs; a job missing from byJobId has no quote the viewer can read.
 * "unavailable": quotes cannot be read in this view (the query is disabled). unavailableJobIds: jobs whose quote data
 * came back unreadable (schema_unavailable), so "needs quote" would be a guess.
 */
export type AssemblyQuoteState = Readonly<{
  status: "loading" | "error" | "unavailable" | "ready";
  byJobId: ReadonlyMap<string, LinkedPartQuote>;
  unavailableJobIds: ReadonlySet<string>;
}>;

const partHref = (jobId: string) => withLocalFixtureContext(`/parts/${jobId}`);
const DROP_SUFFIX: Record<DropReason, string> = { suppressed: "suppressed", excluded: "excluded", failed_load: "did not load" };
const micro = "font-mono text-[10px] font-medium uppercase tracking-[0.1em]";
const DASH = "—";

function PartName({ name, jobId, className }: Readonly<{ name: string; jobId: string | null; className?: string }>) {
  // Owner-tier entries carry no ids: the viewer may not be able to open the uploader's other jobs.
  return jobId
    ? <Link className={cn("min-w-0 break-words underline-offset-2 hover:text-paper-red hover:underline", className)} to={partHref(jobId)}>{name}</Link>
    : <span className={cn("min-w-0 break-words", className)}>{name}</span>;
}

const STATE_FLAG: Record<AssemblyPartState, string> = {
  in_view: "In view",
  unknown: "In view not confirmed",
  dropped: "Not in 3D view",
  not_found: "Not found",
};

function TreeNodes({ nodes, quantityByKey, deletedJobIds, onRestore, nested = false }: Readonly<{
  nodes: AssemblyTreeNode[];
  quantityByKey: ReadonlyMap<string, number | null>;
  deletedJobIds: ReadonlySet<string>;
  onRestore: (jobId: string) => Promise<unknown>;
  nested?: boolean;
}>) {
  return (
    <ul className={cn(nested && "ml-3 border-l border-paper-hairline pl-3")}>
      {nodes.map((node) => {
        const quantity = quantityByKey.get(node.key);
        const suffix = node.dropReason ? DROP_SUFFIX[node.dropReason] : null;
        return (
          <li key={node.id} className="border-t border-paper-hairline first:border-t-0">
            {node.jobId && deletedJobIds.has(node.jobId) ? (
              <DeletedPartRow name={node.name} quantity={quantity} onRestore={() => onRestore(node.jobId!)} />
            ) : <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-2 py-2">
              <span className={cn("min-w-0", node.state !== "in_view" && "text-paper-muted")}>
                {node.state === "not_found"
                  ? <span className="min-w-0 break-words">{node.name}</span>
                  : <PartName name={node.name} jobId={node.jobId} />}
                <span className={cn("font-mono text-[11px]", node.state === "dropped" ? "text-paper-red" : "text-paper-muted")}>
                  {` · ${STATE_FLAG[node.state]}`}{suffix ? ` · ${suffix}` : null}
                </span>
              </span>
              {quantity == null ? null : <span className="whitespace-nowrap font-mono text-[11px] text-paper-muted">×{quantity}</span>}
            </div>}
            {node.children.length > 0 ? <TreeNodes nodes={node.children} quantityByKey={quantityByKey} deletedJobIds={deletedJobIds} onRestore={onRestore} nested /> : null}
          </li>
        );
      })}
    </ul>
  );
}

function NestedParts({ report, rows, stepBom, exportReport, deletedJobIds, onRestore }: Readonly<{
  report: AssemblyReferenceReport;
  rows: AssemblyBomRow[];
  stepBom: readonly BomLine[] | null | undefined;
  exportReport: ExportReportState;
  deletedJobIds: ReadonlySet<string>;
  onRestore: (jobId: string) => Promise<unknown>;
}>) {
  const tree = useMemo(() => buildAssemblyPartTree(report, stepBom, exportReport), [report, stepBom, exportReport]);
  const quantityByKey = new Map(rows.map((row) => [row.key, row.quantity]));
  const anyNotFound = rows.some((row) => row.state === "not_found");
  return (
    <section aria-label="Nested parts" className="min-w-0 rounded-[2px] border border-paper-hairline">
      <p className={cn(micro, "border-b border-paper-hairline px-4 py-2.5 text-paper-muted")}>Nested parts</p>
      <div className="px-4 py-2 text-sm">
        {tree.length > 0
          ? <TreeNodes nodes={tree} quantityByKey={quantityByKey} deletedJobIds={deletedJobIds} onRestore={onRestore} />
          : <p className="py-2 text-paper-muted">No parts recorded yet.</p>}
        {anyNotFound ? <p className="pt-1 text-xs text-paper-muted">Upload or fix the parts not found in the reference check above.</p> : null}
      </div>
    </section>
  );
}

function quoteLabel(row: AssemblyBomRow, quotes: AssemblyQuoteState): string {
  const quote = row.jobId ? quotes.byJobId.get(row.jobId) ?? null : null;
  if (!quote) {
    if (!row.jobId) return "Needs quote";
    if (quotes.status === "loading") return "Checking";
    if (quotes.status !== "ready" || quotes.unavailableJobIds.has(row.jobId)) return "Unavailable";
    return "Needs quote";
  }
  return quote.source === "selected" ? "Selected" : `Lowest of ${quote.optionCount}`;
}

function quotesFooter(rows: AssemblyBomRow[], quotes: AssemblyQuoteState): string | null {
  if (quotes.status === "loading") return "Checking quotes…";
  if (quotes.status === "error") return "Couldn't load quotes.";
  if (quotes.status === "unavailable") return "Quotes are not available in this view.";
  const count = rows.filter((row) => row.jobId && quotes.unavailableJobIds.has(row.jobId)).length;
  if (count === 0) return null;
  return `Quote data is unavailable for ${count} ${count === 1 ? "part" : "parts"}.`;
}

function BillOfMaterials({ rows, quotes, onRestore }: Readonly<{ rows: BomRowState<AssemblyBomRow>[]; quotes: AssemblyQuoteState; onRestore: (jobId: string) => Promise<unknown> }>) {
  const headingId = useId();
  const footer = quotesFooter(rows.filter((row) => !row.isDeleted), quotes);
  const th = cn(micro, "border-b border-paper-hairline bg-paper-surface px-4 py-2.5 text-left text-paper-muted");
  const td = "border-b border-paper-hairline px-4 py-3 align-top";
  const num = "text-right tabular-nums whitespace-nowrap";
  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <h3 id={headingId} className="mb-3 text-base font-medium">Bill of materials</h3>
      <div className="overflow-x-auto rounded-[2px] border border-paper-hairline">
        <table className="w-full min-w-[480px] border-collapse font-mono text-[13px] text-paper-data">
          <thead>
            <tr>
              <th scope="col" className={th}>Part</th>
              <th scope="col" className={cn(th, "text-right")}>Qty</th>
              <th scope="col" className={th}>Quote</th>
              <th scope="col" className={th}>3D</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="last:[&>td]:border-b-0">
                {row.isDeleted && row.jobId ? <td className={td} colSpan={4}><DeletedPartRow name={row.name} quantity={row.quantity} onRestore={() => onRestore(row.jobId!)} /></td> : <>
                <td className={td}><PartName name={row.name} jobId={row.jobId} /></td>
                <td className={cn(td, num, row.quantity == null && "text-paper-muted")}>{row.quantity ?? DASH}</td>
                <td className={td}>{quoteLabel(row, quotes)}</td>
                <td className={cn(td, "whitespace-nowrap", !row.inView && "text-paper-muted")}>{row.state === "in_view" || row.state === "unknown" ? STATE_FLAG[row.state] : "Not in 3D view"}</td>
                </>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {footer ? (
        <div role="status" className="mt-3 border border-paper-hairline bg-paper px-4 py-3 text-[13px] text-paper-muted">
          <p>{footer}</p>
        </div>
      ) : null}
    </section>
  );
}

type Props = Readonly<{
  conversion: NativeConversion;
  /** Instance counts from the 3D viewer's STEP parse; absent until the viewer has read the file. */
  stepBom?: readonly BomLine[] | null;
  quotes: AssemblyQuoteState;
  className?: string;
  deletedJobIds?: ReadonlySet<string>;
  onRestore?: (jobId: string) => Promise<unknown>;
}>;

const EXPORT_REPORT_NOTE: Record<ConversionStatus, string> = {
  queued: "Incomplete report: the conversion is queued, so no part is confirmed in view yet.",
  claimed: "Incomplete report: the conversion is running, so no part is confirmed in view yet.",
  failed: "Incomplete report: the last conversion failed, so no part is confirmed in view.",
  succeeded: "This conversion did not report which parts it exported; parts are confirmed in view once the 3D viewer has read them.",
};

const EMPTY_JOB_IDS: ReadonlySet<string> = new Set();
const noopRestore = async () => {};

/** Read-only assembly overview: the exported configuration, its nested parts, and a BOM without prices (prices ship in a follow-up). */
export function AssemblyDetail({ conversion, stepBom, quotes, className, deletedJobIds = EMPTY_JOB_IDS, onRestore = noopRestore }: Props) {
  const headingId = useId();
  const report = useMemo(() => buildAssemblyReferenceReport(conversion), [conversion]);
  const exportReport = exportReportState(conversion, report);
  const rows = useMemo(() => markDeletedBomParts(buildAssemblyBom(report, stepBom, exportReport), deletedJobIds), [report, stepBom, exportReport, deletedJobIds]);
  return (
    <section aria-labelledby={headingId} className={cn("min-w-0 space-y-4 border-t border-paper-hairline pt-4", className)}>
      <div>
        <h2 id={headingId} className={cn(micro, "text-paper-muted")}>Assembly</h2>
        <p className="mt-2 break-words font-mono text-[13px]">Configuration · {conversion.exportedConfiguration ?? "not reported"}</p>
        <p className="mt-1 text-xs text-paper-muted">Other configurations need their own conversion.</p>
        {exportReport === "reported" ? null : <p className="mt-1 text-xs text-paper-muted">{EXPORT_REPORT_NOTE[conversion.status]}</p>}
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <NestedParts report={report} rows={rows} stepBom={stepBom} exportReport={exportReport} deletedJobIds={deletedJobIds} onRestore={onRestore} />
        <BillOfMaterials rows={rows} quotes={quotes} onRestore={onRestore} />
      </div>
    </section>
  );
}

/** The part page's assembly section: shown for a native assembly once its conversion row exists. */
export function AssemblyDetailSection({ cadFile, stepBom, accessScope, enabled, className, archivedJobIds }: Readonly<{
  cadFile: JobFileRecord | null | undefined;
  /** The viewer's STEP counts, used only while they belong to this conversion's current output. */
  stepBom?: KeyedStepBom | null;
  accessScope: WorkspaceAccessScope;
  enabled: boolean;
  className?: string;
  archivedJobIds?: ReadonlySet<string>;
}>) {
  const { restore } = useTrashActions();
  const onRestore = async (jobId: string) => {
    try {
      await restore({ jobIds: [jobId], projectIds: [] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Restore failed.");
    }
  };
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
  const queryEnabled = enabled && isAssembly;
  const { workspaceQuery } = useQuoteIntelligenceWorkspace(jobIds, queryEnabled, accessScope);
  const quotes = useMemo<AssemblyQuoteState>(() => ({
    // A disabled query never resolves, so it is reported as unavailable rather than left loading.
    status: jobIds.length === 0 || workspaceQuery.data ? "ready"
      : !queryEnabled ? "unavailable"
      : workspaceQuery.isError ? "error"
      : "loading",
    byJobId: summarizeLinkedPartQuotes(workspaceQuery.data ?? []),
    unavailableJobIds: unavailableQuoteJobIds(workspaceQuery.data ?? []),
  }), [jobIds.length, queryEnabled, workspaceQuery.data, workspaceQuery.isError]);
  if (!isAssembly || !conversion) return null;
  return <AssemblyDetail conversion={conversion} stepBom={stepBomForConversion(stepBom, conversion)} quotes={quotes} className={className} deletedJobIds={archivedJobIds} onRestore={onRestore} />;
}
