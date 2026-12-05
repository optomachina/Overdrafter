import { useRef, type RefObject } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { TRASH_RETENTION_DAYS } from "@/features/trash/trash-constants";
import { cn } from "@/lib/utils";
import type { BulkDeleteWarning, BulkListItem, BulkNoun } from "./BulkSelectList";
import { BUTTON, DANGER } from "./trash-dialog-styles";

const countLabel = (count: number, noun: BulkNoun) => `${count} ${count === 1 ? noun.one : noun.many}`;

export function TrashDeleteDialog({ items, noun, warning, isBusy, onClose, onConfirm, returnFocusRef }: {
  items: readonly BulkListItem[] | null; noun: BulkNoun; warning: BulkDeleteWarning | null; isBusy: boolean;
  onClose: () => void; onConfirm: () => void; returnFocusRef?: RefObject<HTMLButtonElement>;
}) {
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  return (
      <AlertDialog
        open={items !== null}
        onOpenChange={(open) => {
          if (!open && !isBusy) onClose();
        }}
      >
        <AlertDialogContent
          className="max-h-[calc(100svh-48px)] w-[min(520px,calc(100%-32px))] overflow-auto rounded-[2px] border-paper-hairline bg-paper-surface p-6 shadow-none"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            confirmButtonRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (returnFocusRef?.current) {
              event.preventDefault();
              returnFocusRef.current.focus();
            }
          }}
        >
          <AlertDialogTitle className="font-display text-[24px] font-bold leading-tight">
            Delete {items ? countLabel(items.length, noun) : ""}?
          </AlertDialogTitle>
          <AlertDialogDescription className="text-[14px] text-paper-muted">
            They move to Trash. Undo right after, or restore them from Trash within {TRASH_RETENTION_DAYS} days.
          </AlertDialogDescription>
          <ul className="border-t border-paper-hairline" aria-label="Items to delete">
            {items?.map((item) => (
              <li key={item.id} className="flex justify-between gap-3 border-b border-paper-hairline py-2.5 text-[13px]">
                <span className="font-display font-bold">{item.name}</span>
                {item.meta ? (
                  <span className="self-center font-mono text-[10px] uppercase tracking-[0.06em] text-paper-muted">{item.meta}</span>
                ) : null}
              </li>
            ))}
          </ul>
          {warning ? (
            <div role="note" className="rounded-[2px] border border-paper-red bg-paper-red/5 px-3.5 py-3">
              <p className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-paper-red">{warning.title}</p>
              <p className="mt-1.5 text-[13px]">{warning.body}</p>
              {warning.lines.length > 0 ? (
                <ul className="mt-2 list-disc pl-4 text-[13px]">
                  {warning.lines.map((line) => (
                    <li key={line.name} className="my-1">
                      <strong>{line.name}</strong> {line.detail}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          <p className="text-[12px] text-paper-muted">
            Not a permanent erase. After {TRASH_RETENTION_DAYS} days in Trash they are deleted for good.
          </p>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel className={BUTTON} disabled={isBusy}>
              Cancel
            </AlertDialogCancel>
            <button
              ref={confirmButtonRef}
              type="button"
              className={cn(BUTTON, DANGER)}
              disabled={isBusy}
              onClick={() => onConfirm()}
            >
              Delete
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
  );
}
