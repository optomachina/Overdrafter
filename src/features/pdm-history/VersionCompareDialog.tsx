import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { diffBom, type BomEntry, type HistoryVersion } from "./api";
import { shortDate, stateLabel } from "./format";
import { useBomLines } from "./use-item-history";

function versions(entry: BomEntry) { return entry.versions.map((v) => `v${v.version} (qty ${v.quantity})`).join(", "); }
function name(entry: BomEntry) { return [entry.name, entry.partNumber, entry.configuration].filter(Boolean).join(" · "); }

export function VersionCompareDialog({ open, onOpenChange, selected, isAssembly }: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void; selected: HistoryVersion[]; isAssembly: boolean }>) {
  const sorted = [...selected].sort((a, b) => a.version_number - b.version_number);
  const [older, newer] = sorted;
  const bom = useBomLines(sorted.map((v) => v.id), open && isAssembly && sorted.length === 2);
  const diff = diffBom((bom.data ?? []).filter((line) => line.assembly_item_version_id === older?.id), (bom.data ?? []).filter((line) => line.assembly_item_version_id === newer?.id));
  let content = "Content comparison unavailable";
  if (older?.content_sha256 && newer?.content_sha256) content = older.content_sha256 === newer.content_sha256 ? "Same file content" : "Geometry changed";
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent aria-describedby={undefined} className="max-h-[90vh] max-w-3xl overflow-y-auto">
    <DialogTitle>Compare versions</DialogTitle>
    <div className="grid grid-cols-2 gap-4">{sorted.map((version) => <section key={version.id} aria-label={`Version ${version.version_number}`} className="rounded-lg border border-border p-4 text-sm">
      <h3 className="font-semibold">v{version.version_number}</h3>
      <dl className="mt-3 space-y-2">{Object.entries({ Revision: version.revision ? `Rev ${version.revision.label}` : "—", State: stateLabel(version.state), Created: shortDate(version.created_at), "CAD file": version.cadName ?? "—", "Drawing file": version.drawingName ?? "—", Configuration: version.configuration_name ?? "—", Comment: version.comment ?? "—" }).map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="break-words">{value}</dd></div>)}</dl>
    </section>)}</div>
    <p className="text-sm"><strong>Content:</strong> {content}</p>
    {isAssembly && <section aria-label="BOM changes" className="space-y-2 text-sm"><h3 className="font-semibold">BOM changes</h3>
      {bom.isLoading && <p>Loading BOM changes…</p>}{bom.isError && <p role="alert">Could not load BOM changes.</p>}
      {bom.isSuccess && <><ul className="space-y-1">{diff.added.map((line) => <li key={line.key}>Added: {name(line)} — qty {line.quantity}, {versions(line)}</li>)}{diff.removed.map((line) => <li key={line.key}>Removed: {name(line)} — qty {line.quantity}, {versions(line)}</li>)}{diff.changed.map(({ from, to }) => <li key={from.key}>Changed: {name(to)} — qty {from.quantity} → {to.quantity}; {versions(from)} → {versions(to)}</li>)}</ul><p>{diff.unchanged} unchanged</p></>}
    </section>}
  </DialogContent></Dialog>;
}
