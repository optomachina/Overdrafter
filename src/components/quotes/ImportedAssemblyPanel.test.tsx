const fileLookup = vi.hoisted(() => vi.fn(async (): Promise<JobFileRecord | null> => null));
vi.mock("@/features/quotes/api/imported-job-file-api", () => ({ fetchImportedJobFile: fileLookup }));
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCustomOrCots } from "@/features/quotes/api/part-sourcing-api";
import type { JobFileRecord } from "@/features/quotes/types";
import { ImportedAssemblyPanel } from "./ImportedAssemblyPanel";
import type { ImportedAssembly } from "@/features/quotes/api/cad-import-assembly-api";

const conversion = vi.hoisted(() => vi.fn(() => ({ data: null, isLoading: false })));
vi.mock("@/features/native-conversion/use-native-conversion", () => ({ useNativeConversion: conversion }));
vi.mock("@/components/CadModelThumbnail", () => ({ CadModelThumbnail: ({ source }: { source: { fileName: string } }) => <div data-testid="cad-model">{source.fileName}</div> }));

const fetchParts = vi.hoisted(() => vi.fn());
vi.mock("@/features/quotes/api/imported-part-collection-api", () => ({ fetchImportedPartCollection: fetchParts }));
vi.mock("@/features/pdm-history/VersionHistoryPanel", () => ({ VersionHistoryPanel: ({ jobFileId }: { jobFileId: string }) => <section aria-label="Version history">{jobFileId}</section> }));

const fetchAssembly = vi.hoisted(() => vi.fn());
const flag = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/features/quotes/api/cad-import-assembly-api", async (importOriginal) => ({ ...await importOriginal<typeof import("@/features/quotes/api/cad-import-assembly-api")>(), fetchImportedAssembly: fetchAssembly }));
vi.mock("@/features/quotes/cad-package-import", () => ({ isCadPackageImportEnabled: () => flag.enabled }));
vi.mock("@/features/quotes/api/part-sourcing-api", () => ({ setCustomOrCots: vi.fn() }));
vi.mock("@/features/quotes/use-client-workspace-data", () => ({ invalidateClientWorkspaceQueries: vi.fn(async () => undefined) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); flag.enabled = true; conversion.mockReturnValue({ data: null, isLoading: false }); });

const assembly = (count: number, overrides: Partial<ImportedAssembly> = {}): ImportedAssembly => ({
  name: "Synthetic Assembly",
  configurationName: "Default",
  status: "succeeded",
  placements: count * 2,
  warnings: [],
  lines: Array.from({ length: count }, (_, index) => ({
    key: `k${index}`,
    name: `PART ${String(index).padStart(3, "0")}`,
    partNumber: index === 0 ? "PN-0" : null,
    configuration: null,
    quantity: 2,
    purchased: index % 2 === 1,
    itemId: `item-${index}`,
  })),
  ...overrides,
});

function renderPanel(path = "/assemblies/package", files: JobFileRecord[] = [], focusDetail = true, showPreview = true, reviewRequest = 0) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  return { client, ...render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><ImportedAssemblyPanel jobId="job-1" files={files} focusDetail={focusDetail} showPreview={showPreview} reviewRequest={reviewRequest} /></MemoryRouter></QueryClientProvider>) };
}

describe("ImportedAssemblyPanel", () => {
  it("shows the assembly, its configuration, counts and the bill of materials", async () => {
    fetchAssembly.mockResolvedValue(assembly(3));
    renderPanel();
    expect(await screen.findByText("Synthetic Assembly")).toBeTruthy();
    expect(screen.getByText(/Configuration Default · 3 parts · 6 pcs/)).toBeTruthy();
    expect(screen.getByText("PART 000")).toBeTruthy();
    expect(screen.getByText("PN-0")).toBeTruthy();
    expect(screen.getAllByRole("group", { name: "Part type" })).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: "COTS" }).filter((button) => button.getAttribute("aria-pressed") === "true")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Custom" }).filter((button) => button.getAttribute("aria-pressed") === "true")).toHaveLength(2);
  });

  it("opens a row, navigates parts and returns focus on Escape", async () => {
    fetchAssembly.mockResolvedValue(assembly(3));
    fetchParts.mockResolvedValue([]);
    renderPanel();
    const row = (await screen.findByText("PART 000")).closest("tr")!;
    fireEvent.click(row);
    const panel = screen.getByRole("complementary", { name: "Part panel" });
    expect(document.activeElement).toBe(panel);
    expect(panel.textContent).toContain("1 of 3");
    fireEvent.click(screen.getByRole("button", { name: "Next part" }));
    expect(panel.textContent).toContain("2 of 3");
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Part panel" })).toBeNull();
    expect(document.activeElement?.textContent).toContain("PART 001");
  });

  it.each([
    ["?app=ios&unrelated=1", "&app=ios"],
    ["?app=other", ""],
    ["", ""],
  ])("preserves only iPhone mode in the encoded part link from %s", async (query, suffix) => {
    const data = assembly(1);
    fetchAssembly.mockResolvedValue({ ...data, lines: [{ ...data.lines[0], itemId: "bracket+12/A&B" }] });
    fetchParts.mockResolvedValue([]);
    renderPanel(`/assemblies/job-1${query}`);
    fireEvent.click(await screen.findByText("PART 000"));
    expect(screen.getByRole("link", { name: "Open part page" }).getAttribute("href"))
      .toBe(`/assemblies/job-1?item=bracket%2B12%2FA%26B${suffix}`);
  });

  it("keeps iPhone mode across both router transitions", async () => {
    fetchAssembly.mockResolvedValue(assembly(1));
    fetchParts.mockResolvedValue([]);
    renderPanel("/assemblies/job-1?app=ios");
    const openRow = async () => fireEvent.click(await screen.findByText("PART 000"));
    await openRow();
    fireEvent.click(screen.getByRole("link", { name: "Open part page" }));
    expect(await screen.findByRole("region", { name: "Imported part detail" })).toBeTruthy();
    await openRow();
    const back = screen.getByRole("link", { name: "Back to assembly" });
    expect(back.getAttribute("href")).toBe("/assemblies/job-1?app=ios");
    fireEvent.click(back);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Imported part detail" })).toBeNull());
    await openRow();
    expect(screen.getByRole("link", { name: "Open part page" }).getAttribute("href"))
      .toBe("/assemblies/job-1?item=item-0&app=ios");
  });

  it("closes on Escape from the row and preserves app mode on Back to assembly", async () => {
    fetchAssembly.mockResolvedValue(assembly(2));
    fetchParts.mockResolvedValue([]);
    renderPanel("/assemblies/job-1?app=ios");
    const row = (await screen.findByText("PART 000")).closest("tr")!;
    fireEvent.click(row);
    const link = screen.getByRole("link", { name: "Back to assembly" });
    expect(link.getAttribute("href")).toBe("/assemblies/job-1?app=ios");
    row.focus();
    fireEvent.keyDown(row, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Part panel" })).toBeNull();
    expect(document.activeElement).toBe(row);
    fireEvent.click(row);
    fireEvent.click(screen.getByRole("link", { name: "Back to assembly" }));
    expect(screen.queryByRole("complementary", { name: "Part panel" })).toBeNull();
  });

  it("drops selection and closes the panel when refetched lines disappear", async () => {
    fetchAssembly.mockResolvedValue(assembly(3));
    fetchParts.mockResolvedValue([]);
    const { client } = renderPanel();
    fireEvent.click((await screen.findByText("PART 000")).closest("tr")!);
    fireEvent.click(screen.getByText("PART 001").closest("tr")!, { ctrlKey: true });
    expect(screen.getByText("2 selected")).toBeTruthy();
    const next = assembly(1);
    next.lines[0] = assembly(3).lines[2];
    await act(async () => { client.setQueryData(["job-imported-assembly", "job-1"], next); });
    await waitFor(() => expect(screen.queryByLabelText("Bulk actions")).toBeNull());
    expect(screen.queryByRole("complementary", { name: "Part panel" })).toBeNull();
    expect((screen.getByRole("checkbox", { name: "Select all parts" }) as HTMLInputElement).checked).toBe(false);
  });

  it("opens the first unreviewed Custom part on a review request", async () => {
    const fixture = assembly(3);
    fixture.lines[0].partType = "reference";
    fetchAssembly.mockResolvedValue(fixture);
    fetchParts.mockResolvedValue([]);
    renderPanel("/assemblies/package", [], true, true, 1);
    const panel = await screen.findByRole("complementary", { name: "Part panel" });
    expect(panel.textContent).toContain("PART 002");
  });

  it("supports modifier selection and select all", async () => {
    fetchAssembly.mockResolvedValue(assembly(4));
    renderPanel();
    const first = (await screen.findByText("PART 000")).closest("tr")!;
    fireEvent.click(first, { ctrlKey: true });
    fireEvent.click(screen.getByText("PART 002").closest("tr")!, { shiftKey: true });
    expect(screen.getByText("3 selected")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Select all parts" }) as HTMLInputElement).indeterminate).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all parts" }));
    expect(screen.getByText("4 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(screen.queryByText("4 selected")).toBeNull();
  });

  it("isolates controls and reports partial bulk failures", async () => {
    fetchAssembly.mockResolvedValue(assembly(3));
    vi.mocked(setCustomOrCots).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("failed"));
    renderPanel();
    const first = (await screen.findByText("PART 000")).closest("tr")!;
    fireEvent.click(first.querySelector("[role=group] button")!);
    expect(screen.queryByRole("complementary", { name: "Part panel" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select PART 000" }));
    expect(screen.queryByLabelText("Bulk actions")).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Part panel" })).toBeNull();
    fireEvent.click(screen.getByText("PART 001").closest("tr")!, { metaKey: true });
    expect(screen.queryByRole("complementary", { name: "Part panel" })).toBeNull();
    fireEvent.click(within(screen.getByLabelText("Bulk actions")).getByRole("button", { name: "Reference" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("1 update(s) failed"));
    expect(first.getAttribute("aria-selected")).toBe("true");
  });

  it("suggests Reference for placeholder names without saving automatically", async () => {
    const fixture = assembly(2);
    fixture.lines[0].name = "PLACEHOLDER fixture";
    fixture.lines[1].partType = "reference";
    fetchAssembly.mockResolvedValue(fixture);
    fetchParts.mockResolvedValue([]);
    renderPanel();
    fireEvent.click((await screen.findByText("PLACEHOLDER fixture")).closest("tr")!);
    expect(screen.getByRole("button", { name: /Suggested: Reference/ })).toBeTruthy();
    expect(setCustomOrCots).not.toHaveBeenCalled();
    expect(screen.getByText(/1 part · 2 pcs/)).toBeTruthy();
    expect(screen.getByText(/excluded from BOM and quotes/)).toBeTruthy();
  });

  it("caps a long bill of materials and expands on request", async () => {
    fetchAssembly.mockResolvedValue(assembly(40));
    renderPanel();
    await screen.findByText("Synthetic Assembly");
    expect(screen.getAllByRole("row")).toHaveLength(26);
    fireEvent.click(screen.getByRole("button", { name: "Show all 40 parts" }));
    expect(screen.getAllByRole("row")).toHaveLength(41);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.getAllByRole("row")).toHaveLength(26);
  });

  it("says when the import was partial and lists the importer's warnings", async () => {
    fetchAssembly.mockResolvedValue(assembly(1, { status: "partial", warnings: ["A part is not used by any assembly; it was imported on its own."] }));
    renderPanel();
    expect(await screen.findByText(/some files were missing or unreadable/)).toBeTruthy();
    expect(screen.getByText(/imported on its own/)).toBeTruthy();
  });

  it.each(["partial", "succeeded"] as const)("identifies missing files before the BOM on a %s import", async (status) => {
    fetchAssembly.mockResolvedValue(assembly(2, { status, missingFiles: ["candidate-8mm.SLDPRT", "clip.SLDPRT"] }));
    renderPanel();
    const notice = await screen.findByRole("note", { name: "Missing from this upload" });
    expect(within(notice).getByText("candidate-8mm.SLDPRT")).toBeTruthy();
    expect(within(notice).getByText("clip.SLDPRT")).toBeTruthy();
    expect(notice.textContent).toContain("earlier version");
    expect(notice.compareDocumentPosition(screen.getByRole("table")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("distinguishes the latest package from the earlier BOM", async () => {
    fetchAssembly.mockResolvedValue(assembly(2, {
      missingFiles: ["old.SLDPRT"], newerPackage: { missingFiles: ["new.SLDPRT"] },
    }));
    renderPanel();
    const note = await screen.findByRole("note", { name: "Earlier assembly" });
    expect(note.textContent).toContain("This BOM is from an earlier upload.");
    expect(within(note).getByRole("list", { name: "Missing from the latest completed import" }).textContent).toBe("new.SLDPRT");
    expect(within(note).getByRole("list", { name: "Missing from the earlier upload" }).textContent).toBe("old.SLDPRT");
    expect(screen.getByRole("table")).toBeTruthy();
  });

  it("explains an empty bill of materials", async () => {
    fetchAssembly.mockResolvedValue(assembly(0));
    renderPanel();
    expect(await screen.findByText("No bill of materials was recorded.")).toBeTruthy();
  });

  it("renders nothing without an import, on a read error, or with the flag off", async () => {
    fetchAssembly.mockResolvedValue(null);
    const first = renderPanel();
    await vi.waitFor(() => expect(fetchAssembly).toHaveBeenCalled());
    expect(first.container.textContent).toBe("");
    cleanup();
    fetchAssembly.mockRejectedValue(new Error("offline"));
    const second = renderPanel();
    await vi.waitFor(() => expect(fetchAssembly).toHaveBeenCalledTimes(2));
    expect(second.container.textContent).toBe("");
    cleanup();
    flag.enabled = false;
    fetchAssembly.mockClear();
    const third = renderPanel();
    expect(third.container.textContent).toBe("");
    expect(fetchAssembly).not.toHaveBeenCalled();
  });
});


describe("focused imported part detail", () => {
  it("opens a part beyond the initial BOM slice, highlights its line and reuses available version history", async () => {
    const data = assembly(40);
    data.lines[30].itemId = "selected-part";
    fetchAssembly.mockResolvedValue(data);
    fetchParts.mockResolvedValue([{ jobId: "job-1", rootKind: "assembly", name: data.name, parts: [{ itemId: "selected-part", name: "PART 030", partNumber: "BR-30", purchased: false, preview: null, jobFileId: "synthetic-cad-file" }] }]);
    renderPanel("/assemblies/package?item=selected-part");
    const detail = await screen.findByRole("region", { name: "Imported part detail" });
    await vi.waitFor(() => expect(detail.textContent).toContain("BR-30"));
    expect(screen.getByRole("heading", { name: "PART 030" })).toBeTruthy();
    expect(screen.getByRole("row", { selected: true }).textContent).toContain("PART 030");
    expect(screen.getByRole("region", { name: "Version history" }).textContent).toContain("synthetic-cad-file");
    expect(document.activeElement).toBe(detail);
  });

  it.each(["succeeded", "queued", "failed", "missing", "failed with prior STEP", "reused"])("uses the child's conversion for focused detail: %s", async (status) => {
    const child = { id: "synthetic-child-file", original_name: "bracket.sldprt", storage_bucket: "job-files", storage_path: "synthetic/bracket.sldprt" } as JobFileRecord;
    const step = { ...child, id: "synthetic-child-step", original_name: "bracket-derived.step" };
    fetchAssembly.mockResolvedValue(assembly(1));
    fetchParts.mockResolvedValue([{ jobId: "job-1", rootKind: "assembly", parts: [{ itemId: "child", name: "Synthetic child", jobFileId: child.id, preview: { id: "stored-thumbnail" } }] }]);
    conversion.mockReturnValue({ data: { conversion: status === "missing" ? null : { status: status.startsWith("failed") ? "failed" : status === "reused" ? "succeeded" : status }, derivedFile: ["succeeded", "failed with prior STEP", "reused"].includes(status) ? step : null }, isLoading: false } as never);
    fileLookup.mockResolvedValue(child);
    renderPanel("/assemblies/package?item=child", status === "reused" ? [] : [child]);
    const detail = await screen.findByRole("region", { name: "Imported part detail" });
    await vi.waitFor(() => expect(detail.textContent).toContain("Synthetic child"));
    expect(conversion).toHaveBeenCalledWith(child.id, true);
    if (status === "reused") expect(fileLookup).toHaveBeenCalledWith(child.id);
    if (["succeeded", "failed with prior STEP", "reused"].includes(status)) {
      expect(screen.getByTestId("cad-model").textContent).toBe("bracket-derived.step");
      expect(screen.getByRole("button", { name: "Open 3D viewer" })).toBeTruthy();
    } else {
      expect(detail.textContent).toContain(status === "queued" ? "Converting to 3D…" : "Couldn't convert this file.");
      expect(screen.queryByTestId("cad-model")).toBeNull();
    }
    expect(screen.queryByText(/Interactive preview currently supports/)).toBeNull();
  });

  it("focuses when assembly data arrives after the part, without refocusing on assembly refetch", async () => {
    let resolveAssembly!: (value: ImportedAssembly) => void;
    fetchAssembly.mockReturnValue(new Promise<ImportedAssembly>((resolve) => { resolveAssembly = resolve; }));
    fetchParts.mockResolvedValue([{ jobId: "job-1", rootKind: "assembly", parts: [{ itemId: "child", name: "Synthetic child", preview: null }] }]);
    const { client } = renderPanel("/assemblies/package?item=child");
    await waitFor(() => expect(client.getQueryData(["imported-part-focus", "job-1"])).toBeDefined());
    expect(screen.queryByRole("region", { name: "Imported part detail" })).toBeNull();
    await act(async () => { resolveAssembly(assembly(1)); });
    const detail = await screen.findByRole("region", { name: "Imported part detail" });
    expect(document.activeElement).toBe(detail);
    const scroll = vi.fn();
    detail.scrollIntoView = scroll;
    const focus = vi.spyOn(detail, "focus");
    await act(async () => { client.setQueryData(["job-imported-assembly", "job-1"], assembly(2)); });
    expect(focus).not.toHaveBeenCalled();
    expect(scroll).not.toHaveBeenCalled();
  });

  it("does not focus, scroll, or render a preview when the page owns the viewer", async () => {
    const child = { id: "child-file", original_name: "child.step" } as JobFileRecord;
    fetchAssembly.mockResolvedValue(assembly(1));
    fetchParts.mockResolvedValue([{ jobId: "job-1", parts: [{ itemId: "child", name: "Child", jobFileId: child.id }] }]);
    const scroll = vi.fn();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scroll;
    try {
      renderPanel("/assemblies/package?item=child", [child], false, false);
      await screen.findByText("Child");
      expect(focus).not.toHaveBeenCalled();
      expect(scroll).not.toHaveBeenCalled();
      expect(conversion).not.toHaveBeenCalled();
      expect(screen.queryByTestId("cad-model")).toBeNull();
    } finally {
      focus.mockRestore();
      HTMLElement.prototype.scrollIntoView = originalScroll;
    }
  });

  it("keeps the assembly usable if the selected part cannot be read", async () => {
    fetchAssembly.mockResolvedValue(assembly(1));
    fetchParts.mockRejectedValue(new Error("Read unavailable"));
    renderPanel("/assemblies/package?item=missing");
    expect(await screen.findByText(/This imported part could not be loaded/)).toBeTruthy();
    expect(screen.getByText("Synthetic Assembly")).toBeTruthy();
  });

  it("shows a saved part type at once, before the slow refetch returns", async () => {
    const before = assembly(3);
    const after = assembly(3);
    after.lines[0] = { ...after.lines[0], partType: "reference" };
    let release: (() => void) | undefined;
    fetchAssembly.mockResolvedValueOnce(before).mockImplementation(() => new Promise((resolve) => { release = () => resolve(after); }));
    vi.mocked(setCustomOrCots).mockResolvedValue({ selection: "reference", itemId: "item-0" });
    renderPanel();
    const first = (await screen.findByText("PART 000")).closest("tr")!;
    expect(screen.getByText(/3 parts · 6 pcs/)).toBeTruthy();
    fireEvent.click(within(first).getByRole("button", { name: "Reference" }));
    await waitFor(() => expect(within(first).getByRole("button", { name: "Reference" }).getAttribute("aria-pressed")).toBe("true"));
    expect(screen.getByText(/2 parts · 4 pcs/)).toBeTruthy();
    expect(within(first).getByText(/excluded from BOM and quotes/)).toBeTruthy();
    release?.();
  });

  it("shows a bulk part type change at once, before the slow refetch returns", async () => {
    const before = assembly(3);
    let release: (() => void) | undefined;
    fetchAssembly.mockResolvedValueOnce(before).mockImplementation(() => new Promise((resolve) => { release = () => resolve(before); }));
    vi.mocked(setCustomOrCots).mockResolvedValue({ selection: "reference" });
    renderPanel();
    await screen.findByText("PART 000");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select PART 000" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select PART 002" }));
    fireEvent.click(within(screen.getByLabelText("Bulk actions")).getByRole("button", { name: "Reference" }));
    await waitFor(() => expect(screen.getAllByText(/excluded from BOM and quotes/)).toHaveLength(2));
    expect(screen.getByText(/1 part · 2 pcs/)).toBeTruthy();
    release?.();
  });

  it("shows only the parts that saved when part of a bulk change fails", async () => {
    const before = assembly(3);
    let release: (() => void) | undefined;
    fetchAssembly.mockResolvedValueOnce(before).mockImplementation(() => new Promise((resolve) => { release = () => resolve(before); }));
    vi.mocked(setCustomOrCots).mockImplementation(async ({ itemId, selection }) => {
      if (itemId === "item-2") throw new Error("failed");
      return { selection, itemId: itemId ?? undefined };
    });
    renderPanel();
    await screen.findByText("PART 000");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select PART 000" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select PART 002" }));
    fireEvent.click(within(screen.getByLabelText("Bulk actions")).getByRole("button", { name: "Reference" }));
    const first = screen.getByText("PART 000").closest("tr")!;
    const third = screen.getByText("PART 002").closest("tr")!;
    await waitFor(() => expect(within(first).getByText(/excluded from BOM and quotes/)).toBeTruthy());
    expect(within(third).queryByText(/excluded from BOM and quotes/)).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("1 update(s) failed");
    expect(screen.getByText(/2 parts · 4 pcs/)).toBeTruthy();
    release?.();
  });

  it("keeps a newer row change when an overlapping bulk save finishes later", async () => {
    const before = assembly(3);
    let release: (() => void) | undefined;
    fetchAssembly.mockResolvedValueOnce(before).mockImplementation(() => new Promise((resolve) => { release = () => resolve(before); }));
    let releaseBulk: (() => void) | undefined;
    let sent = 0;
    vi.mocked(setCustomOrCots).mockImplementation(async ({ itemId, selection }) => {
      const sequence = ++sent;
      if (itemId === "item-2") await new Promise<void>((resolve) => { releaseBulk = resolve; });
      return { selection, itemId: itemId ?? undefined, sequence };
    });
    renderPanel();
    await screen.findByText("PART 000");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select PART 000" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select PART 002" }));
    fireEvent.click(within(screen.getByLabelText("Bulk actions")).getByRole("button", { name: "Reference" }));
    const first = screen.getByText("PART 000").closest("tr")!;
    await waitFor(() => expect(within(first).getByText(/excluded from BOM and quotes/)).toBeTruthy());
    fireEvent.click(within(first).getByRole("button", { name: "COTS" }));
    await waitFor(() => expect(within(first).getByRole("button", { name: "COTS" }).getAttribute("aria-pressed")).toBe("true"));
    releaseBulk?.();
    const third = screen.getByText("PART 002").closest("tr")!;
    await waitFor(() => expect(within(third).getByText(/excluded from BOM and quotes/)).toBeTruthy());
    expect(within(first).getByRole("button", { name: "COTS" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(first).queryByText(/excluded from BOM and quotes/)).toBeNull();
    release?.();
  });
});
