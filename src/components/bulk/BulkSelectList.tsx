import { useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useListSelection } from "@/hooks/use-list-selection";
import { TrashDeleteDialog } from "./TrashDeleteDialog";
import { BUTTON, DANGER } from "./trash-dialog-styles";
import { cn } from "@/lib/utils";

export type BulkListItem = { id: string; name: string; meta?: string | null; selectable?: boolean };
export type BulkNoun = { one: string; many: string };
export type BulkDeleteWarning = { title: string; body: string; lines: { name: string; detail: string }[] };

const CHECKBOX =
  "h-4 w-4 cursor-pointer appearance-none rounded-[2px] border border-paper-muted bg-paper-surface checked:border-paper-ink checked:bg-paper-ink indeterminate:border-paper-ink indeterminate:bg-paper-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-red focus-visible:ring-offset-2";

const countLabel = (count: number, noun: BulkNoun) => `${count} ${count === 1 ? noun.one : noun.many}`;

function Check({ checked }: Readonly<{ checked: boolean | "indeterminate" }>) {
  if (!checked) return null;
  return (
    <span aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center text-paper-surface">
      {checked === "indeterminate" ? (
        <span className="h-[1.5px] w-2 bg-current" />
      ) : (
        <span className="mb-[2px] h-[5px] w-2 -rotate-45 border-b-[1.5px] border-l-[1.5px] border-current" />
      )}
    </span>
  );
}

/** A row's square checkbox. onClick carries Shift/Ctrl/Cmd, which change events do not reliably do. */
export function RowCheckbox({
  checked,
  label,
  quiet,
  onClick,
}: Readonly<{
  checked: boolean;
  label: string;
  quiet?: boolean;
  onClick: (event: ReactMouseEvent<HTMLInputElement>, checked: boolean) => void;
}>) {
  return (
    <label data-bulk-check className="relative flex cursor-pointer items-center justify-center">
      <input
        type="checkbox"
        checked={checked}
        aria-label={label}
        onChange={() => undefined}
        onClick={(event) => {
          event.stopPropagation();
          onClick(event, event.currentTarget.checked);
        }}
        className={cn(CHECKBOX, quiet && "opacity-70 hover:opacity-100")}
      />
      <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <span className="relative h-4 w-4">
          <Check checked={checked} />
        </span>
      </span>
    </label>
  );
}

export function HeaderCheckbox({
  state,
  label,
  disabled,
  onChange,
}: Readonly<{ state: boolean | "indeterminate"; label: string; disabled: boolean; onChange: (checked: boolean) => void }>) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "indeterminate";
  }, [state]);
  return (
    <label className="relative flex h-4 w-4 items-center justify-center">
      <input
        ref={ref}
        type="checkbox"
        aria-label={label}
        checked={state === true}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className={CHECKBOX}
      />
      <Check checked={state} />
    </label>
  );
}

export type BulkSelectListProps<T extends BulkListItem> = Readonly<{
  /** Rows after search and filters, in display order. */
  items: readonly T[];
  noun: BulkNoun;
  /** True while a search or filter hides rows, for the bulk bar's scope line. */
  isFiltered: boolean;
  renderRow: (item: T) => ReactNode;
  onDelete: (items: T[]) => Promise<unknown>;
  getDeleteWarning?: (items: T[]) => BulkDeleteWarning | null;
  /** Projects offered by Add to project; the menu is hidden when absent. */
  projects?: readonly { id: string; name: string }[];
  onAddToProject?: (items: T[], projectId: string) => Promise<unknown>;
  onCreateProject?: (items: T[]) => Promise<unknown>;
  /** Shown when there is nothing to list. */
  empty?: ReactNode;
}>;

/**
 * A list with checkboxes on selectable rows, select-all in the header, a sticky bulk bar and a delete
 * confirmation. Selection rules live in useListSelection; this component only renders them.
 */
export function BulkSelectList<T extends BulkListItem>({
  items,
  noun,
  isFiltered,
  renderRow,
  onDelete,
  getDeleteWarning,
  projects,
  onAddToProject,
  onCreateProject,
  empty,
}: BulkSelectListProps<T>) {
  const ids = items.filter((item) => item.selectable !== false).map((item) => item.id);
  const selection = useListSelection(ids);
  const [pending, setPending] = useState<T[] | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const selectedItems = items.filter((item) => item.selectable !== false && selection.isSelected(item.id));
  const count = selection.selectedCount;
  const scope =
    count === 0
      ? ""
      : isFiltered && selection.allSelected
        ? "All matching the current filter. Hidden rows were not selected"
        : isFiltered
          ? "Of the rows matching the current filter"
          : selection.allSelected
            ? `Every ${noun.one} currently in this list`
            : "Shift-click a range · Esc clears";
  const warning = pending && getDeleteWarning ? getDeleteWarning(pending) : null;
  const canAdd = Boolean(projects && (onAddToProject || onCreateProject));

  const handleRowClickCapture = (id: string) => (event: ReactMouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("[data-bulk-check]")) return;
    if (selection.onRowClick(id, event)) {
      // Stops the row's link from navigating; the click adjusted the selection instead.
      event.preventDefault();
    }
  };

  const runBusy = async (work: () => Promise<unknown>) => {
    setIsBusy(true);
    try {
      await work();
    } finally {
      setIsBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!pending) return;
    const target = pending;
    try {
      await runBusy(async () => {
        await onDelete(target);
        setPending(null);
        selection.clear();
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : `Failed to delete ${noun.many}.`);
    }
  };

  const runMenuAction = (work: () => Promise<unknown>) => {
    void runBusy(work).catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : "Failed to add to project.");
    });
  };

  if (items.length === 0 && empty) return <>{empty}</>;

  return (
    <div className="pb-24">
      <div className="grid min-h-10 grid-cols-[32px_minmax(0,1fr)] items-center gap-4 border-t border-paper-hairline py-1.5 sm:grid-cols-[36px_minmax(0,1fr)]">
        <span className="flex justify-center">
          <HeaderCheckbox
            state={selection.headerState}
            label={`Select all visible ${noun.many}`}
            disabled={ids.length === 0}
            onChange={selection.setAllFromHeader}
          />
        </span>
        <span className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="font-mono text-micro uppercase text-paper-muted">{countLabel(items.length, noun)}</span>
          <span className="hidden font-mono text-[10px] uppercase tracking-[0.06em] text-paper-muted md:inline">
            Select all is <kbd className="rounded-[2px] border border-paper-hairline bg-paper-surface px-1 normal-case text-paper-ink">Ctrl</kbd>+
            <kbd className="rounded-[2px] border border-paper-hairline bg-paper-surface px-1 normal-case text-paper-ink">A</kbd> · visible rows only
          </span>
        </span>
      </div>

      <div role="list" aria-label={noun.many} className="border-b border-paper-hairline">
        {items.map((item) => {
          const isSelected = selection.isSelected(item.id);
          return (
            <div
              key={item.id}
              role="listitem"
              data-selected={isSelected ? "true" : undefined}
              onClickCapture={item.selectable === false ? undefined : handleRowClickCapture(item.id)}
              className={cn(
                "relative grid select-none grid-cols-[32px_minmax(0,1fr)] border-t border-paper-hairline sm:grid-cols-[36px_minmax(0,1fr)]",
                isSelected && "bg-paper-surface",
              )}
            >
              {isSelected ? <span aria-hidden="true" className="absolute inset-y-0 left-0 w-[2px] bg-paper-ink" /> : null}
              {item.selectable === false ? <span aria-hidden="true" /> : <RowCheckbox
                checked={isSelected}
                label={`Select ${item.name}`}
                quiet={count === 0}
                onClick={(event, checked) => selection.onCheckboxClick(item.id, event, checked)}
              />}
              <div className="min-w-0">{renderRow(item)}</div>
            </div>
          );
        })}
      </div>

      {count > 0 ? (
        <div
          role="region"
          aria-label="Bulk actions"
          className="sticky bottom-4 z-30 mt-5 flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-[2px] border border-paper-hairline bg-paper-surface px-3.5 py-2.5"
        >
          <div className="mr-auto">
            <p className="font-display text-[16px] font-bold">{countLabel(count, noun)} selected</p>
            <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-paper-muted">{scope}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canAdd ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className={BUTTON} disabled={isBusy}>
                    Add to project
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" side="top" className="min-w-[220px] rounded-[2px]">
                  <DropdownMenuLabel className="font-mono text-[10px] uppercase tracking-[0.08em] text-paper-muted">
                    Add selection to
                  </DropdownMenuLabel>
                  {onAddToProject
                    ? projects?.map((project) => (
                        <DropdownMenuItem
                          key={project.id}
                          onSelect={() => runMenuAction(() => onAddToProject(selectedItems, project.id))}
                        >
                          {project.name}
                        </DropdownMenuItem>
                      ))
                    : null}
                  {onCreateProject ? (
                    <DropdownMenuItem onSelect={() => runMenuAction(() => onCreateProject(selectedItems))}>
                      Create new project…
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            <button type="button" className={BUTTON} onClick={selection.clear} disabled={isBusy}>
              Clear
            </button>
            <button
              ref={deleteButtonRef}
              type="button"
              className={cn(BUTTON, DANGER)}
              disabled={isBusy}
              onClick={() => setPending(selectedItems)}
            >
              Delete
            </button>
          </div>
        </div>
      ) : null}

      <TrashDeleteDialog
        items={pending} noun={noun} warning={warning} isBusy={isBusy}
        onClose={() => setPending(null)} onConfirm={() => void confirmDelete()}
        returnFocusRef={deleteButtonRef}
      />
    </div>
  );
}
