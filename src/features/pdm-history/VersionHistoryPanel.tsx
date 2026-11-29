import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useItemHistory } from "./use-item-history";
import { shortDate, stateLabel } from "./format";
import { VersionCompareDialog } from "./VersionCompareDialog";

export function VersionHistoryPanel({ jobFileId, className }: Readonly<{ jobFileId: string | null; className?: string }>) {
  const history = useItemHistory(jobFileId);
  const [selection, setSelection] = useState<{ fileId: string | null; ids: string[] }>({ fileId: jobFileId, ids: [] });
  const [open, setOpen] = useState(false);
  const ids = selection.fileId === jobFileId ? selection.ids : [];
  const selected = (history.data?.versions ?? []).filter((version) => ids.includes(version.id));
  function toggle(id: string) {
    const next = ids.includes(id) ? ids.filter((entry) => entry !== id) : [...ids, id];
    setSelection({ fileId: jobFileId, ids: next });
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
    </li>)}</ul>}
    <VersionCompareDialog open={open && selected.length === 2} onOpenChange={setOpen} selected={selected} isAssembly={history.data?.item.kind === "assembly"} />
  </section>;
}
