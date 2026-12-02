import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";

const NON_TEXT_INPUT_TYPES = new Set(["checkbox", "radio", "button", "submit", "reset", "image", "file", "range", "color"]);

/** True when keyboard input belongs to a text field, so Ctrl/Cmd+A selects its text instead of rows. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === "input") {
    // Row and header checkboxes keep focus after a click; Ctrl/Cmd+A should still select rows.
    const type = (target as HTMLInputElement).type.toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return tag === "textarea" || tag === "select" || target.isContentEditable === true;
}

/** An open dialog or menu owns Escape and Ctrl/Cmd+A, so the list waits until it closes. */
function hasOpenOverlay(): boolean {
  return Boolean(
    document.querySelector(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"]',
    ),
  );
}

type ModifierEvent = Pick<ReactMouseEvent, "shiftKey" | "metaKey" | "ctrlKey">;

export type ListSelection = {
  selectedIds: string[];
  selectedCount: number;
  isSelected: (id: string) => boolean;
  allSelected: boolean;
  someSelected: boolean;
  /** Header checkbox state: checked, unchecked or indeterminate. */
  headerState: boolean | "indeterminate";
  setSelected: (id: string, selected: boolean) => void;
  toggle: (id: string) => void;
  selectRange: (toId: string, selected?: boolean) => void;
  selectAll: () => void;
  clear: () => void;
  setAllFromHeader: (checked: boolean) => void;
  /** Checkbox click: Shift extends a range from the last clicked row. */
  onCheckboxClick: (id: string, event: ModifierEvent, checked: boolean) => void;
  /**
   * Row click: Shift selects a range, Ctrl/Cmd toggles one row, and once a selection exists a plain
   * click selects only that row. Returns true when the click was used for selection, so the caller
   * stops navigation.
   */
  onRowClick: (id: string, event: ModifierEvent) => boolean;
};

/**
 * Selection over the rows currently visible in a list (after search and filters), in display order.
 * Rows that leave `visibleIds` drop out of the selection. Escape clears and Ctrl/Cmd+A selects the
 * visible rows, except while a dialog or menu is open or a text field has focus.
 */
export function useListSelection(visibleIds: readonly string[], options: { enabled?: boolean } = {}): ListSelection {
  const enabled = options.enabled ?? true;
  const [selected, setSelectedState] = useState<ReadonlySet<string>>(() => new Set());
  const anchorRef = useRef<string | null>(null);
  const visibleKey = visibleIds.join("\u0000");
  const visibleRef = useRef(visibleIds);
  visibleRef.current = visibleIds;

  // Filter drop-out: hidden rows leave the selection, so counts and bulk actions match what is on screen.
  useEffect(() => {
    const visible = new Set(visibleRef.current);
    setSelectedState((current) => {
      const next = new Set([...current].filter((id) => visible.has(id)));
      return next.size === current.size ? current : next;
    });
    if (anchorRef.current && !visible.has(anchorRef.current)) anchorRef.current = null;
  }, [visibleKey]);

  const selectedIds = useMemo(() => visibleIds.filter((id) => selected.has(id)), [selected, visibleIds]);
  const selectedCount = selectedIds.length;
  const allSelected = visibleIds.length > 0 && selectedCount === visibleIds.length;
  const someSelected = selectedCount > 0 && !allSelected;

  const setSelected = useCallback((id: string, on: boolean) => {
    anchorRef.current = id;
    setSelectedState((current) => {
      if (current.has(id) === on) return current;
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const toggle = useCallback((id: string) => {
    anchorRef.current = id;
    setSelectedState((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectRange = useCallback((toId: string, on = true) => {
    const ids = visibleRef.current;
    const to = ids.indexOf(toId);
    if (to < 0) return;
    const anchor = anchorRef.current ? ids.indexOf(anchorRef.current) : -1;
    const from = anchor < 0 ? 0 : anchor;
    const [lo, hi] = from <= to ? [from, to] : [to, from];
    setSelectedState((current) => {
      const next = new Set(current);
      for (const id of ids.slice(lo, hi + 1)) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  const selectAll = useCallback(() => {
    const ids = visibleRef.current;
    if (ids.length > 0 && !anchorRef.current) anchorRef.current = ids[0];
    setSelectedState(new Set(ids));
  }, []);

  const clear = useCallback(() => {
    setSelectedState((current) => (current.size === 0 ? current : new Set()));
  }, []);

  const setAllFromHeader = useCallback(
    (checked: boolean) => {
      if (checked) {
        anchorRef.current = visibleRef.current[0] ?? null;
        selectAll();
      } else {
        clear();
      }
    },
    [clear, selectAll],
  );

  const onCheckboxClick = useCallback(
    (id: string, event: ModifierEvent, checked: boolean) => {
      if (event.shiftKey && anchorRef.current) {
        selectRange(id, checked);
        return;
      }
      setSelected(id, checked);
    },
    [selectRange, setSelected],
  );

  const selectedCountRef = useRef(selectedCount);
  selectedCountRef.current = selectedCount;

  const onRowClick = useCallback(
    (id: string, event: ModifierEvent) => {
      if (event.shiftKey) {
        selectRange(id, true);
        return true;
      }
      if (event.metaKey || event.ctrlKey) {
        toggle(id);
        return true;
      }
      if (selectedCountRef.current > 0) {
        anchorRef.current = id;
        setSelectedState(new Set([id]));
        return true;
      }
      return false;
    },
    [selectRange, toggle],
  );

  useEffect(() => {
    if (!enabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || hasOpenOverlay()) return;
      if (event.key === "Escape") {
        if (selectedCountRef.current > 0) clear();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "a") {
        if (isEditableTarget(event.target) || visibleRef.current.length === 0) return;
        event.preventDefault();
        selectAll();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [clear, enabled, selectAll]);

  return {
    selectedIds,
    selectedCount,
    isSelected: (id: string) => selected.has(id),
    allSelected,
    someSelected,
    headerState: allSelected ? true : someSelected ? "indeterminate" : false,
    setSelected,
    toggle,
    selectRange,
    selectAll,
    clear,
    setAllFromHeader,
    onCheckboxClick,
    onRowClick,
  };
}
