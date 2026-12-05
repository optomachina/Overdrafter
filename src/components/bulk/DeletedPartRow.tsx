import { useState } from "react";

/**
 * A BOM or tree row whose part is in Trash. The assembly keeps the row so the structure stays
 * readable, shows no price, and offers Restore. Render it in place of the normal part row.
 */
export function DeletedPartRow({
  name,
  quantity,
  onRestore,
}: Readonly<{ name: string; quantity?: number | null; onRestore: () => Promise<unknown> }>) {
  const [busy, setBusy] = useState(false);
  return (
    <div
      data-testid="deleted-part-row"
      className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-t border-paper-hairline py-2 text-paper-muted"
    >
      <span className="min-w-0">
        <span className="block truncate font-display text-[14px] font-bold line-through decoration-paper-hairline">{name}</span>
        <span className="mt-0.5 flex gap-3 font-mono text-[10px] uppercase">
          <span>Deleted part</span>
          {quantity ? <span>Qty {quantity}</span> : null}
          <span aria-label="No price">—</span>
        </span>
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void onRestore().finally(() => setBusy(false));
        }}
        className="inline-flex min-h-8 items-center rounded-[2px] border border-paper-hairline bg-paper-surface px-3 font-mono text-[11px] uppercase tracking-[0.06em] text-paper-ink hover:bg-paper-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-red disabled:opacity-50"
      >
        Restore
      </button>
    </div>
  );
}
