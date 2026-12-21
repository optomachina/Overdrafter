import { useFocusedImportedPart } from "@/features/quotes/use-focused-imported-part";
import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { applyPartTypeToCachedReads } from "@/features/quotes/part-sourcing-cache";
import { setCustomOrCots } from "@/features/quotes/api/part-sourcing-api";
import { invalidateClientWorkspaceQueries } from "@/features/quotes/use-client-workspace-data";
import type { CustomOrCots } from "@/features/quotes/part-sourcing";
import { Link, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { fetchImportedPartCollection } from "@/features/quotes/api/imported-part-collection-api";
import { VersionHistoryPanel } from "@/features/pdm-history/VersionHistoryPanel";
import { CadPreviewThumbnail } from "@/components/CadPreviewThumbnail";
import { ClientCadPreviewPanel } from "@/components/quotes/ClientQuoteAssetPanels";
import type { JobFileRecord } from "@/features/quotes/types";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BOM_LOOKUP_CONCURRENCY, fetchImportedAssembly, mapWithConcurrency } from "@/features/quotes/api/cad-import-assembly-api";
import { buildAppAwareHref } from "@/features/quotes/quote-intelligence-view-model";
import { isCadPackageImportEnabled } from "@/features/quotes/cad-package-import";
import { STATUS_TONE } from "@/components/quotes/status-tone";
import { cn } from "@/lib/utils";
import { PartSourcingControl } from "@/components/quotes/PartSourcingControl";

const INITIAL_ROWS = 25;

type ImportedAssemblyPanelProps = {
  jobId: string;
  files?: readonly JobFileRecord[];
  className?: string;
  reviewRequest?: number;
  reviewedItems?: Set<string>;
  onReviewed?: (ids: string[]) => void;
  onReviewHandled?: () => void;
  focusDetail: boolean;
  showPreview: boolean;
};

/**
 * OVD-1205: what a finished Pack and Go or assembly-STEP import recorded for this upload, the
 * top-level assembly and its bill of materials. Renders nothing when the flag is off, the job has no
 * finished import, or the read fails (the progress card reports status).
 */
export function ImportedAssemblyPanel({ jobId, files = [], className, focusDetail, showPreview, reviewRequest = 0, reviewedItems, onReviewed, onReviewHandled }: ImportedAssemblyPanelProps) {
  const location = useLocation();
  const search = new URLSearchParams(location.search);
  const focusedItemId = search.get("item");
  const appMode = search.get("app") === "ios" ? "ios" : null;
  const assemblyPath = `/assemblies/${encodeURIComponent(jobId)}`;
  const focusRef = useRef<HTMLElement>(null);
  const enabled = isCadPackageImportEnabled() && Boolean(jobId);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [localReviewed, setLocalReviewed] = useState<Set<string>>(new Set());
  const reviewed = reviewedItems ?? localReviewed;
  const markReviewed = (ids: string[]) => {
    setLocalReviewed((old) => new Set([...old, ...ids]));
    onReviewed?.(ids);
  };
  const [bulkError, setBulkError] = useState("");
  const [bulkPending, setBulkPending] = useState(false);
  const anchor = useRef<number | null>(null);
  const rows = useRef(new Map<string, HTMLTableRowElement>());
  const panelRef = useRef<HTMLElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const handledReview = useRef(0);
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["job-imported-assembly", jobId],
    queryFn: () => fetchImportedAssembly(jobId),
    enabled,
    retry: false,
  });
  const focused = useFocusedImportedPart(jobId, focusedItemId, files, enabled);
  const { part, file: partFile } = focused;
  const panelParts = useQuery({
    queryKey: ["imported-part-focus", jobId],
    queryFn: () => fetchImportedPartCollection([jobId]),
    enabled: enabled && Boolean(openKey),
    retry: false,
  });
  const detailReady = Boolean(data && part);
  useEffect(() => {
    if (detailReady && focusDetail) {
      focusRef.current?.scrollIntoView?.({ block: "start" });
      focusRef.current?.focus({ preventScroll: true });
    }
  }, [detailReady, focusedItemId, focusDetail]);
  useEffect(() => {
    if (!reviewRequest) { handledReview.current = 0; return; }
    if (!data || handledReview.current === reviewRequest) return;
    handledReview.current = reviewRequest;
    const line = data.lines.find((entry) => !entry.purchased && entry.partType !== "reference" && !reviewed.has(entry.itemId ?? entry.key)) ?? data.lines[0];
    if (!line) return;
    setExpanded(true);
    setSelected(new Set([line.key]));
    setOpenKey(line.key);
    if (line.key === openKey) {
      rows.current.get(line.key)?.scrollIntoView?.({ block: "nearest" });
      panelRef.current?.focus();
    }
    markReviewed([line.itemId ?? line.key]);
    onReviewHandled?.();
  // The request is consumed once even if query data refreshes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, reviewRequest, reviewed]);
  useEffect(() => {
    if (openKey) {
      rows.current.get(openKey)?.scrollIntoView?.({ block: "nearest" });
      panelRef.current?.focus();
    }
  }, [openKey]);
  useEffect(() => {
    if (selectAllRef.current && data) selectAllRef.current.indeterminate = selected.size > 0 && selected.size < data.lines.length;
  }, [selected, data]);
  useEffect(() => {
    if (!data) return;
    const keys = new Set(data.lines.map((line) => line.key));
    setSelected((old) => {
      const next = new Set([...old].filter((key) => keys.has(key)));
      return next.size === old.size ? old : next;
    });
    setOpenKey((key) => key && !keys.has(key) ? null : key);
    anchor.current = null;
  }, [data]);
  useEffect(() => {
    if (!openKey) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpenKey(null);
        rows.current.get(openKey)?.focus();
      }
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [openKey]);
  if (!enabled || !data) return null;

  const openLine = (key: string) => {
    const line = data.lines.find((entry) => entry.key === key);
    if (!line) return;
    if (data.lines.findIndex((entry) => entry.key === key) >= INITIAL_ROWS) setExpanded(true);
    setOpenKey(key);
    setSelected(new Set([key]));
    markReviewed([line.itemId ?? line.key]);
  };
  const closePanel = () => {
    const key = openKey;
    setOpenKey(null);
    if (key) rows.current.get(key)?.focus();
  };
  const toggleRow = (index: number, shift: boolean, toggle: boolean) => {
    const line = data.lines[index];
    if (shift && anchor.current !== null) {
      const start = Math.min(anchor.current, index);
      const end = Math.max(anchor.current, index);
      setSelected(new Set(data.lines.slice(start, end + 1).map((entry) => entry.key)));
    } else if (toggle) {
      setSelected((old) => {
        const next = new Set(old);
        if (next.has(line.key)) next.delete(line.key); else next.add(line.key);
        return next;
      });
      anchor.current = index;
    } else {
      setSelected(new Set([line.key]));
      anchor.current = index;
      openLine(line.key);
    }
  };
  const updateSelected = async (selection: CustomOrCots, keys = selected) => {
    const targets = [...new Set(data.lines.filter((line) => keys.has(line.key) && line.itemId).map((line) => line.itemId!))];
    setBulkPending(true);
    setBulkError("");
    try {
      const results = await mapWithConcurrency(targets, BOM_LOOKUP_CONCURRENCY, async (itemId) => {
        let saved: Awaited<ReturnType<typeof setCustomOrCots>>;
        try { saved = await setCustomOrCots({ itemId, selection }); }
        catch { return false; }
        // Show each part as soon as its own save lands, so a long bulk update does not hold back the rows.
        await applyPartTypeToCachedReads(queryClient, [itemId], selection, saved?.sequence);
        return true;
      });
      const failed = results.filter((success) => !success).length;
      const missing = data.lines.filter((line) => keys.has(line.key) && !line.itemId).length;
      if (failed || missing) setBulkError(`${failed} update(s) failed; ${missing} selected row(s) have no editable part.`);
      markReviewed(targets.filter((_, index) => results[index]));
      await Promise.all([
        ...["job-imported-assembly", "imported-part-focus", "imported-part-collection", "part-detail"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
        invalidateClientWorkspaceQueries(queryClient),
      ]);
    } catch {
      setBulkError("Could not refresh parts after the update.");
    } finally {
      setBulkPending(false);
    }
  };
  const currentIndex = data.lines.findIndex((line) => line.key === openKey);
  const current = data.lines[currentIndex];
  const currentPart = panelParts.data?.find((entry) => entry.jobId === jobId)?.parts.find((entry) => entry.itemId === current?.itemId);

  const bomLines = data.lines.filter((line) => line.partType !== "reference");
  const bomQuantity = bomLines.reduce((sum, line) => sum + line.quantity, 0);
  const shown = expanded || focusedItemId ? data.lines : data.lines.slice(0, INITIAL_ROWS);
  const hidden = data.lines.length - shown.length;
  const placeholderKeys = data.lines.filter((line) => selected.has(line.key) && line.itemId && /placeholder/i.test(line.name) && line.partType !== "reference").map((line) => line.key);

  return (
    <section aria-label="Imported assembly" className={cn(STATUS_TONE.callout, "px-3 py-3", className)}>
      {data.newerPackage || data.missingFiles?.length ? (
        <div role="note" aria-label={data.newerPackage ? "Earlier assembly" : "Missing from this upload"} className="mb-3 rounded-[2px] border border-border bg-card p-3 text-xs">
          {data.newerPackage ? <p className="mb-1">The latest completed import has no single assembly. This BOM is from an earlier upload.</p> : null}
          <MissingFiles title="Missing from the latest completed import" files={data.newerPackage?.missingFiles} />
          <MissingFiles title={data.newerPackage ? "Missing from the earlier upload" : "Missing from this upload"} files={data.missingFiles} />
          <p>The assembly may show an earlier version. Check the files before requesting quotes.</p>
        </div>
      ) : null}
      {focusedItemId ? <section ref={focusRef} tabIndex={-1} aria-label="Imported part detail" className="mb-4 rounded-[2px] border border-border p-3 focus:outline-none">
        {part ? <>
          <h2 className="text-base font-semibold">{part.name}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {part.partNumber ? <span>{part.partNumber}</span> : null}
            <PartSourcingControl target={{ itemId: part.itemId }} value={part.partType ?? (part.purchased ? "cots" : "custom")} />
            <span>Used in {data.name}</span>
          </div>
          {showPreview && (partFile ? <ClientCadPreviewPanel key={partFile.id} cadFile={partFile} className="mt-3" />
            : part.preview ? <div className="mt-3 h-24 w-24"><CadPreviewThumbnail asset={part.preview} fallbackSource={null} /></div> : null)}
          {part.jobFileId ? <VersionHistoryPanel jobFileId={part.jobFileId} className="mt-3" /> : null}
        </> : focused.isLoading && !showPreview ? null : <p className="text-xs text-muted-foreground">{focused.isLoading ? "Loading imported part…" : "This imported part could not be loaded. The assembly bill of materials is below."}</p>}
      </section> : null}
      <p className="text-sm font-medium">{data.name}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {data.configurationName ? `Configuration ${data.configurationName} · ` : ""}
        {bomLines.length} {bomLines.length === 1 ? "part" : "parts"} · {bomQuantity} pcs
        {data.status === "partial" ? " · some files were missing or unreadable" : ""}
      </p>
      {selected.size >= 2 ? <div className="mt-3 flex flex-wrap items-center gap-2 text-xs" aria-label="Bulk actions">
        <span>{selected.size} selected</span>
        <span>Set part type</span>
        {([ ["custom", "Custom"], ["cots", "COTS"], ["reference", "Reference"] ] as const).map(([value, label]) => <Button key={value} type="button" variant="outline" size="sm" disabled={bulkPending} onClick={() => void updateSelected(value)}>{label}</Button>)}
        <Button type="button" variant="outline" size="sm" onClick={() => setSelected(new Set())}>Clear selection</Button>
        {placeholderKeys.length ? <button type="button" disabled={bulkPending} onClick={() => void updateSelected("reference", new Set(placeholderKeys))}>Set {placeholderKeys.length} placeholder parts to Reference</button> : null}
        {bulkError ? <span role="alert">{bulkError}</span> : null}
      </div> : null}
      {data.lines.length > 0 ? (
        <table className="mt-3 w-full text-left text-xs">
          <caption className="sr-only">Bill of materials</caption>
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col"><input ref={selectAllRef} type="checkbox" aria-label="Select all parts" checked={selected.size === data.lines.length && data.lines.length > 0} onChange={(event) => setSelected(event.target.checked ? new Set(data.lines.map((line) => line.key)) : new Set())} /></th>
              <th scope="col" className="py-1 pr-2 font-normal">Part</th>
              <th scope="col" className="py-1 pr-2 font-normal">Configuration</th>
              <th scope="col" className="py-1 pr-2 text-right font-normal">Qty</th>
              <th scope="col" className="py-1 font-normal">Source</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((line, index) => (
              <tr key={line.key} ref={(node) => { if (node) rows.current.set(line.key, node); else rows.current.delete(line.key); }} tabIndex={0} onMouseDown={(event) => { if (event.shiftKey) event.preventDefault(); }} onClick={(event) => toggleRow(index, event.shiftKey, event.ctrlKey || event.metaKey)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggleRow(index, event.shiftKey, event.ctrlKey || event.metaKey); } }} aria-selected={selected.has(line.key) || line.itemId === focusedItemId || undefined} className={cn("cursor-pointer border-b border-border/50 last:border-0", line.partType === "reference" && "text-muted-foreground opacity-60", (selected.has(line.key) || line.itemId === focusedItemId) && "bg-muted ring-1 ring-border")}>
                <td onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}><input type="checkbox" aria-label={`Select ${line.name}`} checked={selected.has(line.key)} onChange={() => toggleRow(index, false, true)} /></td>
                <td className="py-1 pr-2">
                  {line.name} {line.partType === "reference" ? <span>Reference · excluded from BOM and quotes</span> : null}
                  {line.partNumber ? <span className="ml-2 font-mono text-muted-foreground">{line.partNumber}</span> : null}
                </td>
                <td className="py-1 pr-2 text-muted-foreground">{line.configuration ?? "—"}</td>
                <td className="py-1 pr-2 text-right font-mono">{line.quantity}</td>
                <td className="py-1" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>{line.itemId ? <PartSourcingControl target={{ itemId: line.itemId }} value={line.partType ?? (line.purchased ? "cots" : "custom")} onSuccess={() => markReviewed([line.itemId!])} /> : (line.purchased ? "COTS" : "Custom")}</td>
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
      {current ? <aside ref={panelRef} tabIndex={-1} aria-label="Part panel" className="fixed inset-y-0 right-0 z-50 w-full max-w-sm overflow-auto border-l border-border bg-background p-4 shadow-lg">
        <div className="flex justify-end"><Button type="button" variant="outline" size="sm" onClick={closePanel}>Close</Button></div>
        <h2 className="mt-3 text-base font-semibold">{current.name}</h2>
        {currentPart?.preview ? <div className="mt-3 h-24 w-24"><CadPreviewThumbnail asset={currentPart.preview} fallbackSource={null} /></div> : null}
        <dl className="mt-2 space-y-1 text-sm"><div>Part number: {current.partNumber ?? "—"}</div><div>Configuration: {current.configuration ?? "—"}</div><div>Quantity: {current.quantity}</div></dl>
        {current.itemId ? <PartSourcingControl target={{ itemId: current.itemId }} value={current.partType ?? (current.purchased ? "cots" : "custom")} onSuccess={() => markReviewed([current.itemId!])} className="mt-3" /> : null}
        {/placeholder/i.test(current.name) && current.partType !== "reference" && current.itemId ? <Button type="button" variant="outline" size="sm" className="mt-2" disabled={bulkPending} onClick={() => void updateSelected("reference", new Set([current.key]))}>Suggested: Reference · Accept</Button> : null}
        <p className="mt-2 text-xs text-muted-foreground">{current.partType === "reference" ? "Reference: for fit only; excluded from BOM and quotes." : current.purchased ? "COTS: purchased and included on the BOM; excluded from machining quotes." : "Custom: made to drawing, included on the BOM and quoted."}</p>
        {current.itemId ? <p className="mt-3 text-xs"><Link className="underline underline-offset-2" to={buildAppAwareHref(`${assemblyPath}?item=${encodeURIComponent(current.itemId)}`, appMode)} onClick={() => setOpenKey(null)}>Open part page</Link></p> : null}
        <p className="mt-2 text-xs"><Link className="underline underline-offset-2" to={buildAppAwareHref(assemblyPath, appMode)} onClick={closePanel}>Back to assembly</Link></p>
        <div className="mt-4 flex items-center gap-3 text-sm"><Button type="button" variant="outline" size="sm" disabled={currentIndex === 0} onClick={() => openLine(data.lines[currentIndex - 1].key)}>Previous part</Button><span>{currentIndex + 1} of {data.lines.length}</span><Button type="button" variant="outline" size="sm" disabled={currentIndex === data.lines.length - 1} onClick={() => openLine(data.lines[currentIndex + 1].key)}>Next part</Button></div>
      </aside> : null}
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

function MissingFiles({ title, files }: { title: string; files?: string[] }) {
  if (!files?.length) return null;
  return (
    <>
      <p className="font-medium">{title}</p>
      <ul aria-label={title} className="my-1 max-h-32 list-disc overflow-y-auto pl-4 [overflow-wrap:anywhere]">
        {files.map((name) => <li key={name}>{name}</li>)}
      </ul>
    </>
  );
}
