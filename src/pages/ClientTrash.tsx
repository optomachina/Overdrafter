import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { getActiveClientWorkspaceGateway } from "@/features/quotes/client-workspace-fixtures";
import { useSearchParams } from "react-router-dom";
import { Search } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { HeaderCheckbox, RowCheckbox } from "@/components/bulk/BulkSelectList";
import { BUTTON, DANGER } from "@/components/bulk/trash-dialog-styles";
import { ClientWorkspaceListFrame } from "@/components/quote-intelligence/ClientWorkspaceListFrame";
import { useClientHomeController } from "@/features/quotes/use-client-home-controller";
import { TRASH_RETENTION_DAYS, daysLeftInTrash, effectiveTrashedAt, type TrashTarget } from "@/features/trash/trash-api";
import { buildTrashItems, filterTrashItems, type TrashItem } from "@/features/trash/trash-items";
import { useTrashActions } from "@/features/trash/use-trash-actions";
import { useListSelection } from "@/hooks/use-list-selection";
import { cn } from "@/lib/utils";

const toTarget = (items: readonly TrashItem[]): TrashTarget => ({
  jobIds: items.filter((item) => item.kind === "part").map((item) => item.id),
  projectIds: items.filter((item) => item.kind === "project").map((item) => item.id),
});

const targetNames = (items: readonly TrashItem[]) => new Map(items.map((item) => [`${item.kind === "project" ? "project" : "job"}:${item.id}`, item.name]));

const itemsLabel = (count: number) => (count === 1 ? "1 item" : `${count} items`);

function formatTrashed(item: TrashItem, cutover: string | null): string {
  const effective = effectiveTrashedAt(item.trashedAt, cutover);
  const left = daysLeftInTrash(effective);
  const date = item.trashedAt ? new Date(item.trashedAt) : null;
  const deleted =
    date && !Number.isNaN(date.getTime())
      ? `Deleted ${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date)}`
      : "Deleted";
  return left === null ? deleted : `${deleted} · ${left === 1 ? "1 day" : `${left} days`} left`;
}

type PermanentDelete = { items: TrashItem[]; title: string };

/** Trash: items deleted from Projects, Assemblies and Parts, kept 30 days before the purge. */
export default function ClientTrash() {
  const cutover = useQuery({
    queryKey: ["trash-cutover"],
    queryFn: async () => {
      if (getActiveClientWorkspaceGateway()) return null;
      const { data, error } = await supabase.rpc("trash_cutover_at");
      if (error) throw error;
      return data;
    },
    staleTime: Infinity,
  });
  const controller = useClientHomeController({ warmWorkspaceNavigation: false });
  const { restore, deletePermanently } = useTrashActions();
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState(() => searchParams.get("q") ?? "");
  const [confirm, setConfirm] = useState<PermanentDelete | null>(null);
  const [busy, setBusy] = useState(false);

  const allItems = useMemo(
    () => buildTrashItems(controller.archivedJobsQuery.data, controller.archivedProjectsQuery.data),
    [controller.archivedJobsQuery.data, controller.archivedProjectsQuery.data],
  );
  const items = useMemo(() => filterTrashItems(allItems, query), [allItems, query]);
  const selection = useListSelection(items.map((item) => item.key), { enabled: confirm === null });
  const selected = items.filter((item) => selection.isSelected(item.key));
  const isLoading = controller.archivedJobsQuery.isLoading || controller.archivedProjectsQuery.isLoading;
  const isError = controller.archivedJobsQuery.isError || controller.archivedProjectsQuery.isError;

  const updateQuery = (value: string) => {
    setQuery(value);
    const next = new URLSearchParams(searchParams);
    if (value.trim()) next.set("q", value.trim());
    else next.delete("q");
    setSearchParams(next, { replace: true });
  };

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Trash could not be updated.");
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = (targets: TrashItem[]) =>
    void run(async () => {
      await restore(toTarget(targets), { names: targetNames(targets) });
      selection.clear();
    });

  const confirmPermanentDelete = () => {
    if (!confirm) return;
    const targets = confirm.items;
    void run(async () => {
      await deletePermanently(toTarget(targets), targetNames(targets));
      setConfirm(null);
      selection.clear();
    });
  };

  function renderList() {
    if (isLoading) {
      return (
        <p className="border-b border-paper-hairline py-12 text-center text-body-sm text-paper-muted" role="status">
          Loading Trash…
        </p>
      );
    }
    if (isError) {
      return (
        <div className="border-b border-paper-hairline py-12 text-center" role="alert">
          <p className="text-body-sm">Trash could not be loaded.</p>
          <button
            type="button"
            className="mt-4 min-h-11 border border-paper-ink px-4 text-[12px] font-semibold"
            onClick={() => {
              void controller.archivedJobsQuery.refetch();
              void controller.archivedProjectsQuery.refetch();
            }}
          >
            Try again
          </button>
        </div>
      );
    }
    if (items.length === 0) {
      return (
        <div className="border-b border-paper-hairline py-14 text-center">
          <p className="font-display text-subsection">{allItems.length === 0 ? "Trash is empty" : "No matches in Trash"}</p>
          <p className="mx-auto mt-2 max-w-lg text-body-sm text-paper-muted">
            {allItems.length === 0
              ? `Deleted projects, assemblies and parts stay here for ${TRASH_RETENTION_DAYS} days.`
              : "Change the search to find a deleted item."}
          </p>
        </div>
      );
    }

    return (
      <>
        <div className="grid min-h-10 grid-cols-[32px_minmax(0,1fr)] items-center gap-4 border-t border-paper-hairline py-1.5 sm:grid-cols-[36px_minmax(0,1fr)]">
          <span className="flex justify-center">
            <HeaderCheckbox
              state={selection.headerState}
              label="Select all visible items in Trash"
              disabled={busy}
              onChange={selection.setAllFromHeader}
            />
          </span>
          <span className="font-mono text-micro uppercase text-paper-muted">{itemsLabel(items.length)}</span>
        </div>
        <div role="list" aria-label="Trash" className="border-b border-paper-hairline">
          {items.map((item) => {
            const isSelected = selection.isSelected(item.key);
            return (
              <div
                key={item.key}
                role="listitem"
                data-selected={isSelected ? "true" : undefined}
                onClick={(event) => {
                  if ((event.target as HTMLElement).closest("button, [data-bulk-check]")) return;
                  if (!selection.onRowClick(item.key, event)) selection.toggle(item.key);
                }}
                className={cn(
                  "relative grid min-h-[64px] select-none grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-x-4 border-t border-paper-hairline py-3 pr-3 sm:grid-cols-[36px_minmax(0,1fr)_auto]",
                  isSelected && "bg-paper-surface",
                )}
              >
                {isSelected ? <span aria-hidden="true" className="absolute inset-y-0 left-0 w-[2px] bg-paper-ink" /> : null}
                <RowCheckbox
                  checked={isSelected}
                  label={`Select ${item.name}`}
                  quiet={selection.selectedCount === 0}
                  onClick={(event, checked) => selection.onCheckboxClick(item.key, event, checked)}
                />
                <span className="min-w-0">
                  <span className="block truncate font-display text-[16px] font-bold">{item.name}</span>
                  <span className="mt-1 flex flex-wrap gap-x-3 font-mono text-[10px] uppercase text-paper-muted">
                    <span>{item.meta}</span>
                    <span>{formatTrashed(item, cutover.data ?? null)}</span>
                  </span>
                </span>
                <span className="flex flex-wrap justify-end gap-2">
                  <button type="button" className={BUTTON} disabled={busy} onClick={() => handleRestore([item])}>
                    Restore
                  </button>
                  <button
                    type="button"
                    className={BUTTON}
                    disabled={busy}
                    aria-label={`Delete ${item.name} permanently`}
                    onClick={() => setConfirm({ items: [item], title: `Delete ${item.name} permanently?` })}
                  >
                    Delete permanently
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      </>
    );
  }

  return (
    <ClientWorkspaceListFrame controller={controller} title="Trash" bootstrapMessage="Restoring Trash.">
      <div className="border-b border-paper-hairline pb-5">
        <p className="mb-4 text-body-sm text-paper-muted">
          Deleted projects, assemblies and parts stay here for {TRASH_RETENTION_DAYS} days, then they are deleted for good.
          Restore puts an item back where it was.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block min-w-0 flex-1">
            <span className="mb-2 block font-mono text-micro uppercase text-paper-muted">Search Trash</span>
            <span className="relative block">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-paper-muted" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(event) => updateQuery(event.target.value)}
                placeholder="Name, part number, or project"
                className="h-12 w-full rounded-[2px] border border-paper-hairline bg-paper-surface pl-10 pr-3 text-[14px] outline-none placeholder:text-paper-muted focus:border-paper-red focus:ring-1 focus:ring-paper-red"
              />
            </span>
          </label>
          <button
            type="button"
            className={cn(BUTTON, "min-h-12")}
            disabled={busy || allItems.length === 0}
            onClick={() => setConfirm({ items: allItems, title: "Empty Trash?" })}
          >
            Empty Trash
          </button>
        </div>
      </div>

      <div className="pb-24">{renderList()}</div>

      {selection.selectedCount > 0 ? (
        <div
          role="region"
          aria-label="Bulk actions"
          className="sticky bottom-4 z-30 mt-5 flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-[2px] border border-paper-hairline bg-paper-surface px-3.5 py-2.5"
        >
          <p className="mr-auto font-display text-[16px] font-bold">{itemsLabel(selection.selectedCount)} selected</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BUTTON} disabled={busy} onClick={() => handleRestore(selected)}>
              Restore
            </button>
            <button type="button" className={BUTTON} disabled={busy} onClick={selection.clear}>
              Clear
            </button>
            <button
              type="button"
              className={cn(BUTTON, DANGER)}
              disabled={busy}
              onClick={() => setConfirm({ items: selected, title: `Delete ${itemsLabel(selected.length)} permanently?` })}
            >
              Delete permanently
            </button>
          </div>
        </div>
      ) : null}

      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirm(null);
        }}
      >
        <AlertDialogContent className="w-[min(520px,calc(100%-32px))] rounded-[2px] border-paper-hairline bg-paper-surface p-6 shadow-none">
          <AlertDialogTitle className="font-display text-[24px] font-bold leading-tight">{confirm?.title}</AlertDialogTitle>
          <AlertDialogDescription className="text-[14px] text-paper-muted">
            {confirm ? `${itemsLabel(confirm.items.length)} and their files are erased. This cannot be undone.` : null}
          </AlertDialogDescription>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel className={BUTTON} disabled={busy}>
              Cancel
            </AlertDialogCancel>
            <button type="button" className={cn(BUTTON, DANGER)} disabled={busy} onClick={confirmPermanentDelete}>
              Delete permanently
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ClientWorkspaceListFrame>
  );
}
