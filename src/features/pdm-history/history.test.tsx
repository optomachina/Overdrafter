import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { diffBom, type BomLine, type HistoryVersion, type ItemHistory } from "./api";
import { VersionHistoryPanel } from "./VersionHistoryPanel";
import { useBomLines, useItemHistory } from "./use-item-history";

vi.mock("./use-release", () => ({ useWritable: () => ({ data: false }), useVersionActions: () => ({ isPending: false, mutate: vi.fn() }), useReleasePreview: () => ({}) }));
vi.mock("./use-item-history", () => ({ useItemHistory: vi.fn(), useBomLines: vi.fn() }));
function line(item: string, version: number, quantity: number, configuration: string | null = null): BomLine {
  return { id: `${item}-${version}-${quantity}`, assembly_item_version_id: "a", child_item_version_id: `${item}-${version}`, configuration_name: configuration, created_at: "2026-01-01", instance_path: item, is_bought_part: false, organization_id: "org", quantity, transform: null, child: { item_id: item, version_number: version, state: "released" }, item: { display_name: item, part_number: `P-${item}` } };
}
function version(n: number): HistoryVersion {
  return { id: `v${n}`, item_id: "item", organization_id: "org", version_number: n, state: n === 2 ? "released" : "work_in_progress", comment: n === 2 ? "Approved" : null, configuration_name: "Default", job_file_id: `file${n}`, drawing_file_id: null, content_sha256: `hash${n}`, source_part_id: null, created_by: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01", revision: n === 2 ? { id: "r", item_id: "item", item_version_id: "v2", organization_id: "org", scheme: "alpha", label: "B", created_at: "2026-01-01", created_by: null } : null, cadName: `cad${n}.step`, drawingName: n === 2 ? "drawing.pdf" : null };
}
const history: ItemHistory = { item: { id: "item", organization_id: "org", project_id: null, job_id: "job", kind: "assembly", part_number: null, filename: null, identity_key: "key", custom_or_cots_override: null, is_purchased: false, purchase_source: null, display_name: "Assembly", created_by: null, created_at: "2026-01-01", updated_at: "2026-01-01" }, versions: [version(2), version(1)] };

describe("diffBom", () => {
  it("detects additions, removals, quantity and version changes, and unchanged lines", () => {
    const result = diffBom([line("removed", 1, 1), line("qty", 1, 1), line("ver", 1, 1), line("same", 1, 2)], [line("added", 1, 3), line("qty", 1, 2), line("ver", 2, 1), line("same", 1, 2)]);
    expect(result.added.map((x) => x.name)).toEqual(["added"]);
    expect(result.removed.map((x) => x.name)).toEqual(["removed"]);
    expect(result.changed.map((x) => [x.from.name, x.from.versions[0].version, x.to.versions[0].version])).toEqual([["qty", 1, 1], ["ver", 1, 2]]);
    expect(result.unchanged).toBe(1);
  });
  it("aggregates instances, separates configurations and detects mixed version changes", () => {
    expect(diffBom([line("x", 1, 1), line("x", 1, 2)], [line("x", 1, 3)]).unchanged).toBe(1);
    const result = diffBom([line("x", 1, 2), line("x", 1, 1, "A")], [line("x", 1, 1), line("x", 2, 1), line("x", 1, 1, "B")]);
    expect(result.changed).toHaveLength(1);
    expect(result.added[0].configuration).toBe("B");
    expect(result.removed[0].configuration).toBe("A");
    expect(diffBom([], [])).toEqual({ added: [], removed: [], changed: [], unchanged: 0 });
  });
});

describe("VersionHistoryPanel", () => {
  it("shows an empty state", () => {
    vi.mocked(useItemHistory).mockReturnValue({ data: null, isLoading: false, isError: false } as ReturnType<typeof useItemHistory>);
    vi.mocked(useBomLines).mockReturnValue({ data: [], isSuccess: true } as ReturnType<typeof useBomLines>);
    render(<VersionHistoryPanel jobFileId="file" />);
    expect(screen.getByText("No version history yet.")).toBeInTheDocument();
  });
  it("renders versions and compares two selected assembly versions", () => {
    vi.mocked(useItemHistory).mockReturnValue({ data: history, isLoading: false, isError: false } as ReturnType<typeof useItemHistory>);
    vi.mocked(useBomLines).mockReturnValue({ data: [{ ...line("Bolt", 1, 1), assembly_item_version_id: "v1" }, { ...line("Bolt", 2, 3), assembly_item_version_id: "v2" }], isSuccess: true } as ReturnType<typeof useBomLines>);
    render(<VersionHistoryPanel jobFileId="file" />);
    expect(screen.getByText("Latest")).toBeInTheDocument();
    expect(screen.getByText("Rev B")).toBeInTheDocument();
    expect(screen.getByText("Released")).toBeInTheDocument();
    expect(screen.getByText("Work in progress")).toBeInTheDocument();
    const compare = screen.getByRole("button", { name: "Compare" });
    expect(compare).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select version 2" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select version 1" }));
    expect(compare).toBeEnabled();
    fireEvent.click(compare);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Geometry changed")).toBeInTheDocument();
    expect(within(dialog).getByText("drawing.pdf")).toBeInTheDocument();
    expect(within(dialog).getByText(/Changed: Bolt/)).toHaveTextContent("qty 1 → 3");
    expect(within(dialog).getByText("0 unchanged")).toBeInTheDocument();
  });
});
