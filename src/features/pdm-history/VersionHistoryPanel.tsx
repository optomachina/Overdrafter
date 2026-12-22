import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useVersionActions, useWritable, useReleasePreview } from "./use-release";
import { useBomLines, useItemHistory } from "./use-item-history";
import { shortDate, stateLabel } from "./format";
import { VersionCompareDialog } from "./VersionCompareDialog";

type HistoryProps = Readonly<{ jobFileId: string | null; itemId?: string; className?: string }>;

export function VersionHistoryPanel(props: HistoryProps) {
  // Switching components must also dismiss comparisons and unconfirmed version actions.
  return <FileHistory key={JSON.stringify([props.jobFileId, props.itemId])} {...props} />;
}

function FileHistory({ jobFileId, itemId, className }: HistoryProps) {
  const history = useItemHistory(jobFileId, itemId);
  const [ids, setIds] = useState<string[]>([]);
  const writable = useWritable(history.data?.versions[0]);
  const actions = useVersionActions();
  const [releaseId, setReleaseId] = useState<string | null>(null);
  const [obsoleteId, setObsoleteId] = useState<string | null>(null);
  const releaseTarget = history.data?.versions.find((version) => version.id === releaseId);
  const preview = useReleasePreview(history.data?.item.id, Boolean(releaseTarget));
  const isAssembly = history.data?.item.kind === "assembly";
  const bom = useBomLines(releaseId ? [releaseId] : [], Boolean(releaseTarget && isAssembly));
  const unreleased = (bom.data ?? []).filter((line) => line.child.state !== "released");
  const [open, setOpen] = useState(false);
  const selected = (history.data?.versions ?? []).filter((version) => ids.includes(version.id));
  function toggle(id: string) {
    const next = ids.includes(id) ? ids.filter((entry) => entry !== id) : [...ids, id];
    setIds(next);
  }
  return <section className={cn("rounded-[26px] border border-border bg-ws-card p-5", className)}>
    <div className="flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">Version history</h2><Button type="button" variant="outline" size="sm" disabled={selected.length !== 2} onClick={() => setOpen(true)}>Compare</Button></div>
    {history.isLoading && jobFileId && <p className="mt-4 text-sm text-muted-foreground">Loading version history…</p>}
    {history.isError && <p role="alert" className="mt-4 text-sm">Could not load version history.</p>}
    {(!jobFileId || (!history.isLoading && !history.isError && !history.data)) && <p className="mt-4 text-sm text-muted-foreground">No version history yet.</p>}
    {history.data && <ul className="mt-4 space-y-3">{history.data.versions.map((version, position) => <li key={version.id} className="rounded-lg border border-border bg-muted p-3">
      <div className="flex items-start gap-3"><input type="checkbox" aria-label={`Select version ${version.version_number}`} checked={ids.includes(version.id)} disabled={!ids.includes(version.id) && ids.length >= 2} onChange={() => toggle(version.id)} className="mt-1" />
        <div className="min-w-0 space-y-2"><div className="flex flex-wrap items-center gap-2"><span className="font-semibold">v{version.version_number}</span>{position === 0 && <Badge variant="secondary">Latest</Badge>}{version.revision && <Badge variant="outline">Rev {version.revision.label}</Badge>}<Badge variant="outline">{stateLabel(version.state)}</Badge></div>
          <p className="text-xs text-muted-foreground">{shortDate(version.created_at)} · {version.cadName ?? "No CAD file"}</p>{version.comment && <p className="break-words text-sm">{version.comment}</p>}</div></div>
      {writable.data && (version.state === "work_in_progress" || version.state === "pending_approval") && <div className="mt-3 flex flex-wrap gap-2">
        {version.state === "work_in_progress" && <Button size="sm" disabled={actions.isPending} onClick={() => actions.mutate({ action: "submit", id: version.id })}>Submit for approval</Button>}
        {version.state === "pending_approval" && <><Button size="sm" disabled={actions.isPending} onClick={() => setReleaseId(version.id)}>Release</Button><Button variant="outline" size="sm" disabled={actions.isPending} onClick={() => actions.mutate({ action: "return", id: version.id })}>Return to work in progress</Button></>}
        <Button variant="outline" size="sm" disabled={actions.isPending} onClick={() => setObsoleteId(version.id)}>Mark obsolete</Button>
      </div>}
    </li>)}</ul>}
    <Dialog open={Boolean(releaseTarget)} onOpenChange={(value) => { if (!value && !actions.isPending) setReleaseId(null); }}>
      <DialogContent><DialogHeader><DialogTitle>Release v{releaseTarget?.version_number} as Rev {preview.data ?? "…"}?</DialogTitle><DialogDescription>Released versions are locked. Later changes become a new version.</DialogDescription></DialogHeader>
        {preview.isError && <p role="alert">Could not preview the next revision. Try again.</p>}
        {isAssembly && bom.isError && <p role="alert">Could not load child versions. Try again.</p>}
        {isAssembly && unreleased.length > 0 && <div><p>These child versions are not released. Release still proceeds:</p><ul>{unreleased.map((line) => <li key={line.id}>{line.item.display_name} (v{line.child.version_number})</li>)}</ul></div>}
        <DialogFooter><Button variant="outline" disabled={actions.isPending} onClick={() => setReleaseId(null)}>Cancel</Button><Button disabled={actions.isPending || !preview.data || preview.isFetching || (isAssembly && (!bom.isSuccess || bom.isFetching))} onClick={() => { if (releaseId) actions.mutate({ action: "release", id: releaseId }, { onSuccess: () => setReleaseId(null) }); }}>{actions.isPending ? "Releasing…" : `Release as Rev ${preview.data ?? "…"}`}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={Boolean(obsoleteId)} onOpenChange={(value) => { if (!value && !actions.isPending) setObsoleteId(null); }}><DialogContent><DialogHeader><DialogTitle>Mark this version obsolete?</DialogTitle><DialogDescription>Obsolete versions cannot be changed.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" disabled={actions.isPending} onClick={() => setObsoleteId(null)}>Cancel</Button><Button disabled={actions.isPending} onClick={() => { if (obsoleteId) actions.mutate({ action: "obsolete", id: obsoleteId }, { onSuccess: () => setObsoleteId(null) }); }}>Mark obsolete</Button></DialogFooter></DialogContent></Dialog>
    <VersionCompareDialog open={open && selected.length === 2} onOpenChange={setOpen} selected={selected} isAssembly={history.data?.item.kind === "assembly"} />
  </section>;
}
