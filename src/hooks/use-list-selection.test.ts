import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { isEditableTarget, useListSelection } from "./use-list-selection";

const IDS = ["a", "b", "c", "d", "e"];
const plain = { shiftKey: false, metaKey: false, ctrlKey: false };

function setup(initialIds: readonly string[] = IDS) {
  return renderHook(({ ids }) => useListSelection(ids), { initialProps: { ids: initialIds } });
}

function pressKey(key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("useListSelection", () => {
  it("selects a range with Shift from the last clicked row, in display order", () => {
    const { result } = setup();
    act(() => result.current.onCheckboxClick("b", plain, true));
    act(() => result.current.onCheckboxClick("d", { ...plain, shiftKey: true }, true));
    expect(result.current.selectedIds).toEqual(["b", "c", "d"]);
    // A reverse range from the same anchor works too.
    act(() => result.current.onRowClick("a", { ...plain, shiftKey: true }));
    expect(result.current.selectedIds).toEqual(["a", "b", "c", "d"]);
  });

  it("toggles one row with Ctrl or Cmd click and reports the header state", () => {
    const { result } = setup();
    expect(result.current.headerState).toBe(false);
    act(() => {
      expect(result.current.onRowClick("c", { ...plain, ctrlKey: true })).toBe(true);
    });
    expect(result.current.selectedIds).toEqual(["c"]);
    expect(result.current.headerState).toBe("indeterminate");
    act(() => {
      result.current.onRowClick("c", { ...plain, metaKey: true });
    });
    expect(result.current.selectedCount).toBe(0);
  });

  it("lets a plain click navigate until a selection exists, then selects only that row", () => {
    const { result } = setup();
    let handled = true;
    act(() => {
      handled = result.current.onRowClick("a", plain);
    });
    expect(handled).toBe(false);
    act(() => result.current.onCheckboxClick("a", plain, true));
    act(() => result.current.onCheckboxClick("b", plain, true));
    act(() => {
      handled = result.current.onRowClick("d", plain);
    });
    expect(handled).toBe(true);
    expect(result.current.selectedIds).toEqual(["d"]);
  });

  it("Ctrl/Cmd+A selects the visible rows only", () => {
    const { result, rerender } = setup();
    rerender({ ids: ["b", "d"] });
    const event = pressKey("a", { ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(result.current.selectedIds).toEqual(["b", "d"]);
    expect(result.current.headerState).toBe(true);
    pressKey("Escape");
    pressKey("A", { metaKey: true });
    expect(result.current.selectedIds).toEqual(["b", "d"]);
  });

  it("leaves Ctrl/Cmd+A to a focused text field", () => {
    const { result } = setup();
    for (const tag of ["input", "textarea", "select"]) {
      const field = document.createElement(tag);
      document.body.appendChild(field);
      const event = pressKey("a", { ctrlKey: true }, field);
      expect(event.defaultPrevented).toBe(false);
    }
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    // jsdom does not derive isContentEditable from the attribute.
    Object.defineProperty(editable, "isContentEditable", { value: true });
    document.body.appendChild(editable);
    expect(pressKey("a", { metaKey: true }, editable).defaultPrevented).toBe(false);
    expect(result.current.selectedCount).toBe(0);
  });

  it("Escape clears the selection, but not while a dialog is open", () => {
    const { result } = setup();
    act(() => result.current.selectAll());
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("data-state", "open");
    document.body.appendChild(dialog);
    pressKey("Escape");
    expect(result.current.selectedCount).toBe(5);
    dialog.remove();
    pressKey("Escape");
    expect(result.current.selectedCount).toBe(0);
  });

  it("drops rows hidden by a filter from the selection", () => {
    const { result, rerender } = setup();
    act(() => result.current.selectAll());
    rerender({ ids: ["a", "c"] });
    expect(result.current.selectedIds).toEqual(["a", "c"]);
    // A row that comes back stays unselected: it left the selection when it was hidden.
    rerender({ ids: IDS });
    expect(result.current.selectedIds).toEqual(["a", "c"]);
  });

  it("header checkbox selects every visible row and clears them", () => {
    const { result } = setup();
    act(() => result.current.setAllFromHeader(true));
    expect(result.current.allSelected).toBe(true);
    act(() => result.current.setAllFromHeader(false));
    expect(result.current.selectedCount).toBe(0);
  });
});

describe("isEditableTarget", () => {
  it("treats text fields as editable but not checkboxes", () => {
    const text = document.createElement("input");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    expect(isEditableTarget(text)).toBe(true);
    expect(isEditableTarget(document.createElement("textarea"))).toBe(true);
    expect(isEditableTarget(checkbox)).toBe(false);
    expect(isEditableTarget(document.createElement("button"))).toBe(false);
  });
});
