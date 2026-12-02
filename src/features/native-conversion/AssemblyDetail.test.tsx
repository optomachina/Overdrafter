import "@testing-library/jest-dom/vitest";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AssemblyDetail, type AssemblyQuoteState } from "./AssemblyDetail";
import { buildAssemblyBom, buildAssemblyPartTree, exportReportState, stepBomForConversion, type AssemblyTreeNode } from "./assembly-bom";
import {
  assemblyDetailConversion,
  assemblyDetailQuotes,
  assemblyDetailResolutions,
  assemblyDetailStepBom,
  renderWithProviders,
  SHEET_METAL_RIVET,
} from "./dolly-assembly.fixture";
import { buildAssemblyReferenceReport } from "./reference-report";
import { parseNativeConversion, type NativeConversion } from "./use-native-conversion";

const conversion = (overrides: Record<string, unknown> = {}) =>
  parseNativeConversion(assemblyDetailConversion(overrides)) as NativeConversion;
const ready = (byJobId: AssemblyQuoteState["byJobId"] = assemblyDetailQuotes, unavailableJobIds: ReadonlySet<string> = new Set()): AssemblyQuoteState =>
  ({ status: "ready", byJobId, unavailableJobIds });
const noQuotes = ready(new Map());
// The fixture's resolutions with the runner's dropped entries turned back into plain resolutions, as an older runner
// that never recorded its export check would leave them.
const sheetMetalRivetResolutionsWithoutDrops = () =>
  assemblyDetailResolutions.map(({ status, reason: _reason, instances: _instances, ...entry }: Record<string, unknown>) =>
    ({ ...entry, status: status === "dropped" ? "resolved" : status }));

const ROOT = "Cart.SLDASM";
const linked = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name, status: "resolved", tier: "project", jobFileId: `file-${name}`, jobId: `job-${name}`, ...extra });
// Root > Base Sub > (Bolt, Axle Sub > (Pin, Nut)); Nut also sits directly under the root. Orphan's parent was never
// recorded, Washer has no referencedBy, and Loop A / Loop B only reference each other.
const multiLevelResolutions = [
  linked("Base Sub.SLDASM", { referencedBy: [ROOT] }),
  linked("Bolt.SLDPRT", { referencedBy: ["Base Sub.SLDASM"] }),
  linked("Axle Sub.SLDASM", { referencedBy: ["Base Sub.SLDASM"] }),
  linked("Pin.SLDPRT", { referencedBy: ["Axle Sub.SLDASM"], status: "dropped", reason: "suppressed", instances: 2 }),
  { name: "Nut.SLDPRT", status: "missing", tier: null, jobFileId: null, jobId: null, referencedBy: [ROOT, "Axle Sub.SLDASM"] },
  linked("Orphan.SLDPRT", { referencedBy: ["Gone.SLDASM"] }),
  linked("Washer.SLDPRT"),
  linked("Loop A.SLDASM", { referencedBy: ["Loop B.SLDASM"] }),
  linked("Loop B.SLDASM", { referencedBy: ["Loop A.SLDASM"] }),
];
const multiLevel = { reference_resolutions: multiLevelResolutions, missing_references: [] };

function renderDetail(props: Partial<Parameters<typeof AssemblyDetail>[0]> = {}) {
  return renderWithProviders(
    <AssemblyDetail conversion={conversion()} stepBom={assemblyDetailStepBom} quotes={ready()} {...props} />,
  );
}

const bomRow = (name: string) => {
  const cell = within(screen.getByRole("table")).getByText(name);
  return within(cell.closest("tr") as HTMLElement).getAllByRole("cell").map((td) => td.textContent);
};

describe("AssemblyDetail", () => {
  it("shows the exported configuration read-only, or that it was not reported", () => {
    const { unmount } = renderDetail();
    expect(screen.getByText(`Configuration · ${SHEET_METAL_RIVET}`)).toBeInTheDocument();
    expect(screen.getByText("Other configurations need their own conversion.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    unmount();

    renderDetail({ conversion: conversion({ exported_configuration: null }) });
    expect(screen.getByText("Configuration · not reported")).toBeInTheDocument();
  });

  it("flags each nested part and links only entries that carry a job id", () => {
    renderDetail();
    const tree = within(screen.getByRole("region", { name: "Nested parts" }));
    const node = (name: string) => (tree.getByText(name).closest("li") as HTMLElement).firstElementChild as HTMLElement;

    expect(tree.getByRole("link", { name: "Dolly Enclosure SM One-Piece Tray r3" })).toHaveAttribute("href", "/parts/job-tray");
    expect(node("Dolly Enclosure SM One-Piece Tray r3")).toHaveTextContent("Dolly Enclosure SM One-Piece Tray r3 · In view×2");
    expect(node("Pad Hanger Rod 1-4-20 Nylon")).toHaveTextContent("· In view×4");
    // Owner tier: resolved, but no ids, so plain text.
    expect(tree.queryByRole("link", { name: "Caster 4in" })).not.toBeInTheDocument();
    expect(node("Caster 4in")).toHaveTextContent(/^Caster 4in · In view$/);

    expect(tree.getByRole("link", { name: "Dolly Deck HDPE" })).toHaveAttribute("href", "/parts/job-deck");
    expect(node("Dolly Deck HDPE")).toHaveTextContent("Dolly Deck HDPE · Not in 3D view · suppressed×1");
    expect(tree.queryByRole("link", { name: "Dolly Frame Weldment TS1.5" })).not.toBeInTheDocument();
    expect(node("Dolly Handle")).toHaveTextContent("Dolly Handle · Not in 3D view · excluded×2");

    for (const name of ["2426T65_Cardinal Caster", "RX Pad Mockup", "Dolly Frame 1515 v2", "47065T245"]) {
      expect(node(name)).toHaveTextContent(`${name} · Not found`);
      expect(tree.queryByRole("link", { name })).not.toBeInTheDocument();
    }
    expect(tree.getByText("Upload or fix the parts not found in the reference check above.")).toBeInTheDocument();
  });

  it("labels a part that did not load", () => {
    renderDetail({ conversion: conversion({
      reference_resolutions: [{ name: "Bracket.SLDPRT", status: "dropped", reason: "failed_load", instances: 3, tier: null, jobFileId: null, jobId: null }],
    }) });
    expect(within(screen.getByRole("region", { name: "Nested parts" })).getByText("Bracket").closest("li"))
      .toHaveTextContent("Bracket · Not in 3D view · did not load×3");
  });

  it("nests a subassembly's components under it, several levels deep", () => {
    renderDetail({ stepBom: null, conversion: conversion(multiLevel) });
    const tree = within(screen.getByRole("region", { name: "Nested parts" }));
    const item = (name: string) => tree.getByText(name).closest("li") as HTMLElement;
    const parentItem = (element: HTMLElement) => element.parentElement?.closest("li") ?? null;

    expect(parentItem(item("Base Sub"))).toBeNull();
    expect(parentItem(item("Bolt"))).toBe(item("Base Sub"));
    expect(parentItem(item("Axle Sub"))).toBe(item("Base Sub"));
    expect(parentItem(item("Pin"))).toBe(item("Axle Sub"));
    expect(item("Pin").firstElementChild).toHaveTextContent("Pin · Not in 3D view · suppressed×2");
    // Referenced by the root and by a subassembly: listed in both places, flagged both times.
    const nuts = tree.getAllByText("Nut").map((element) => element.closest("li") as HTMLElement);
    expect(nuts.map(parentItem)).toEqual([item("Axle Sub"), null]);
    for (const nut of nuts) expect(nut).toHaveTextContent("Nut · Not found");
  });

  it("counts BOM quantities from dropped instances and STEP counts, and shows — when unknown", () => {
    renderDetail();
    expect(bomRow("Dolly Enclosure SM One-Piece Tray r3")).toEqual(["Dolly Enclosure SM One-Piece Tray r3", "2", "$12.50 @ 2", "$25.00", "Selected", "In view"]);
    expect(bomRow("Caster 4in")).toEqual(["Caster 4in", "—", "—", "—", "Needs quote", "In view"]);
    expect(bomRow("Dolly Deck HDPE")).toEqual(["Dolly Deck HDPE", "1", "$40.00 @ 1", "$40.00", "Lowest of 3", "Not in 3D view"]);
    expect(bomRow("Dolly Handle")).toEqual(["Dolly Handle", "2", "—", "—", "Needs quote", "Not in 3D view"]);
    expect(bomRow("RX Pad Mockup")).toEqual(["RX Pad Mockup", "—", "—", "—", "Needs quote", "Not in 3D view"]);
  });

  it("never extends a unit price quoted at a different quantity", () => {
    renderDetail();
    // Quoted at 100 pcs, 4 in the BOM: the real unit price is shown with its quantity, and Ext. stays empty.
    expect(bomRow("Pad Hanger Rod 1-4-20 Nylon")).toEqual([
      "Pad Hanger Rod 1-4-20 Nylon", "4", "$4.20 @ 100", "—Quoted at a different quantity", "Lowest of 2", "In view",
    ]);
    expect(screen.getByTitle("Quoted at a different quantity")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("$16.80");
  });

  it("leaves Ext. empty when the quoted quantity is unknown", () => {
    renderDetail({ quotes: ready(new Map([["job-tray", { unitPriceUsd: 12.5, totalPriceUsd: 25, source: "selected", optionCount: 1, quotedQuantity: null }]])) });
    expect(bomRow("Dolly Enclosure SM One-Piece Tray r3")).toEqual([
      "Dolly Enclosure SM One-Piece Tray r3", "2", "$12.50", "—Quoted quantity unknown", "Selected", "In view",
    ]);
    expect(screen.getByText("No quoted subtotal — 0 of 3 lines are quoted at their BOM quantity")).toBeInTheDocument();
  });

  it("sums only in-configuration lines quoted at their BOM quantity, and says what it covers", () => {
    renderDetail();
    const footer = within(screen.getByRole("status"));
    // The dropped deck shows $40.00 on its row but is not in the exported configuration, so it is not summed.
    expect(footer.getByText("Quoted subtotal $25.00 — 1 of 3 lines")).toBeInTheDocument();
    expect(footer.getByText("Excludes parts not in this configuration.")).toBeInTheDocument();
    expect(footer.queryByText(/Mixes Selected/)).not.toBeInTheDocument();
  });

  it("notes when the subtotal mixes Selected and Lowest-of-N prices", () => {
    renderDetail({ quotes: ready(new Map([
      ...assemblyDetailQuotes,
      ["job-pad", { unitPriceUsd: 4.2, totalPriceUsd: 16.8, source: "lowest", optionCount: 2, quotedQuantity: 4 }],
    ])) });
    const footer = within(screen.getByRole("status"));
    expect(footer.getByText("Quoted subtotal $41.80 — 2 of 3 lines")).toBeInTheDocument();
    expect(footer.getByText("Mixes Selected quotes with Lowest-of-N prices, so it is not one supplier's total.")).toBeInTheDocument();
  });

  it("shows no in-view quantity before the viewer has parsed the STEP, and leaves Ext. empty", () => {
    renderDetail({ stepBom: null });
    expect(bomRow("Dolly Enclosure SM One-Piece Tray r3")).toEqual([
      "Dolly Enclosure SM One-Piece Tray r3", "—", "$12.50 @ 2", "—BOM quantity unknown", "Selected", "In view",
    ]);
    expect(screen.getByText("No quoted subtotal — 0 of 3 lines are quoted at their BOM quantity")).toBeInTheDocument();
  });

  it("shows no price at all without quote data", () => {
    renderDetail({ quotes: noQuotes });
    const table = screen.getByRole("table");
    expect(table.textContent).not.toContain("$");
    expect(within(table).queryByText("Selected")).not.toBeInTheDocument();
    expect(within(table).getAllByText("Needs quote")).toHaveLength(10);
    expect(within(table).queryByText(/Quoted at/)).not.toBeInTheDocument();
    expect(screen.getByText("No quotes yet.")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("$");
  });

  it("does not claim a part needs a quote while quotes load or after they fail", () => {
    const { unmount } = renderDetail({ quotes: { status: "loading", byJobId: new Map(), unavailableJobIds: new Set() } });
    expect(bomRow("Dolly Deck HDPE")[4]).toBe("Checking");
    expect(bomRow("Caster 4in")[4]).toBe("Needs quote");
    expect(screen.getByText("Checking quotes…")).toBeInTheDocument();
    unmount();

    renderDetail({ quotes: { status: "error", byJobId: new Map(), unavailableJobIds: new Set() } });
    expect(bomRow("Dolly Deck HDPE")[4]).toBe("Unavailable");
    expect(screen.getByText("Couldn't load quotes.")).toBeInTheDocument();
  });
});

describe("AssemblyDetail quoted totals", () => {
  it("shows the quote's own total as Ext., never unit × quantity", () => {
    // Quoted at 4 pcs with a setup charge: the real total is $19.30, not 4 × $4.20.
    renderDetail({ quotes: ready(new Map([
      ...assemblyDetailQuotes,
      ["job-pad", { unitPriceUsd: 4.2, totalPriceUsd: 19.3, source: "selected", optionCount: 2, quotedQuantity: 4 }],
    ])) });
    expect(bomRow("Pad Hanger Rod 1-4-20 Nylon")).toEqual(["Pad Hanger Rod 1-4-20 Nylon", "4", "$4.20 @ 4", "$19.30", "Selected", "In view"]);
    expect(document.body.textContent).not.toContain("$16.80");
    expect(screen.getByText("Quoted subtotal $44.30 — 2 of 3 lines")).toBeInTheDocument();
  });

  it("leaves Ext. empty and out of the subtotal when the quote has no total", () => {
    renderDetail({ quotes: ready(new Map([
      ["job-tray", { unitPriceUsd: 12.5, totalPriceUsd: null, source: "selected", optionCount: 1, quotedQuantity: 2 }],
    ])) });
    expect(bomRow("Dolly Enclosure SM One-Piece Tray r3")).toEqual([
      "Dolly Enclosure SM One-Piece Tray r3", "2", "$12.50 @ 2", "—Quote has no total", "Selected", "In view",
    ]);
    expect(screen.getByText("No quoted subtotal — 0 of 3 lines are quoted at their BOM quantity")).toBeInTheDocument();
  });
});

describe("AssemblyDetail export membership", () => {
  const flag = (name: string) =>
    ((within(screen.getByRole("region", { name: "Nested parts" })).getByText(name).closest("li") as HTMLElement).firstElementChild as HTMLElement).textContent;
  // An older runner: resolved entries but no exported configuration and no dropped entries.
  const unreported = { exported_configuration: null, reference_resolutions: sheetMetalRivetResolutionsWithoutDrops() };

  it("confirms resolved parts in view when the runner reported its export check", () => {
    renderDetail();
    expect(flag("Caster 4in")).toBe("Caster 4in · In view");
    expect(bomRow("Caster 4in")[5]).toBe("In view");
    expect(screen.queryByText(/Incomplete report|did not report which parts/)).not.toBeInTheDocument();
  });

  it("leaves membership unknown when a succeeded run reported no export check, and does not count those lines", () => {
    renderDetail({ conversion: conversion(unreported), stepBom: null });
    expect(flag("Dolly Enclosure SM One-Piece Tray r3")).toBe("Dolly Enclosure SM One-Piece Tray r3 · In view not confirmed");
    expect(bomRow("Dolly Enclosure SM One-Piece Tray r3")).toEqual([
      "Dolly Enclosure SM One-Piece Tray r3", "—", "$12.50 @ 2", "—BOM quantity unknown", "Selected", "In view not confirmed",
    ]);
    expect(screen.getByText(/did not report which parts it exported/)).toBeInTheDocument();
    expect(screen.getByText("No quoted subtotal — no lines are confirmed in the exported configuration")).toBeInTheDocument();
    expect(screen.getByText("Excludes 6 parts not confirmed in the exported configuration.")).toBeInTheDocument();
  });

  it("confirms a part the parsed STEP contains even when the runner reported no export check", () => {
    renderDetail({ conversion: conversion(unreported) });
    expect(flag("Dolly Enclosure SM One-Piece Tray r3")).toBe("Dolly Enclosure SM One-Piece Tray r3 · In view×2");
    expect(bomRow("Dolly Enclosure SM One-Piece Tray r3")).toEqual([
      "Dolly Enclosure SM One-Piece Tray r3", "2", "$12.50 @ 2", "$25.00", "Selected", "In view",
    ]);
    expect(flag("Caster 4in")).toBe("Caster 4in · In view not confirmed");
    expect(screen.getByText("Quoted subtotal $25.00 — 1 of 2 lines")).toBeInTheDocument();
    expect(screen.getByText("Excludes 4 parts not confirmed in the exported configuration.")).toBeInTheDocument();
  });

  it.each([
    ["queued", "Incomplete report: the conversion is queued, so no part is confirmed in view yet."],
    ["claimed", "Incomplete report: the conversion is running, so no part is confirmed in view yet."],
    ["failed", "Incomplete report: the last conversion failed, so no part is confirmed in view."],
  ] as const)("marks a %s conversion's report incomplete and confirms no part in view", (status, note) => {
    renderDetail({ conversion: conversion({ status }), stepBom: null });
    expect(screen.getByText(note)).toBeInTheDocument();
    expect(flag("Caster 4in")).toBe("Caster 4in · In view not confirmed");
    expect(flag("Dolly Deck HDPE")).toBe("Dolly Deck HDPE · Not in 3D view · suppressed×1");
    expect(within(screen.getByRole("table")).queryByText("In view")).not.toBeInTheDocument();
  });
});

describe("AssemblyDetail quote health", () => {
  it("shows Unavailable, not Needs quote, for a job whose quote data could not be read", () => {
    renderDetail({ quotes: ready(assemblyDetailQuotes, new Set(["job-handle"])) });
    expect(bomRow("Dolly Handle")[4]).toBe("Unavailable");
    expect(bomRow("Caster 4in")[4]).toBe("Needs quote");
    expect(screen.getByText("Quote data is unavailable for 1 part, so prices are incomplete.")).toBeInTheDocument();
  });

  it("does not say No quotes yet when the only missing quotes are unreadable", () => {
    renderDetail({ quotes: ready(new Map(), new Set(["job-tray", "job-deck"])) });
    expect(bomRow("Dolly Deck HDPE")[4]).toBe("Unavailable");
    expect(screen.queryByText("No quotes yet.")).not.toBeInTheDocument();
    expect(screen.getByText("Quote data is unavailable for 2 parts, so prices are incomplete.")).toBeInTheDocument();
  });

  it("reports quotes as unavailable in a view that cannot read them", () => {
    renderDetail({ quotes: { status: "unavailable", byJobId: new Map(), unavailableJobIds: new Set() } });
    expect(bomRow("Dolly Deck HDPE")[4]).toBe("Unavailable");
    expect(screen.getByText("Quotes are not available in this view.")).toBeInTheDocument();
  });
});

describe("exportReportState", () => {
  const report = (overrides: Record<string, unknown> = {}) => buildAssemblyReferenceReport(assemblyDetailConversion(overrides));
  it("is reported only for a succeeded run that recorded its export check", () => {
    expect(exportReportState({ status: "succeeded", exportedConfiguration: "Default" }, report({ reference_resolutions: sheetMetalRivetResolutionsWithoutDrops() }))).toBe("reported");
    expect(exportReportState({ status: "succeeded", exportedConfiguration: null }, report())).toBe("reported");
    expect(exportReportState({ status: "succeeded", exportedConfiguration: null }, report({ reference_resolutions: sheetMetalRivetResolutionsWithoutDrops() }))).toBe("not_reported");
    for (const status of ["queued", "claimed", "failed"] as const) {
      expect(exportReportState({ status, exportedConfiguration: "Default" }, report())).toBe("incomplete");
    }
  });
});

describe("buildAssemblyPartTree", () => {
  const shape = (nodes: AssemblyTreeNode[]): unknown[] =>
    nodes.map((node) => (node.children.length ? [node.name, node.state, shape(node.children)] : [node.name, node.state]));

  it("nests by referencedBy, falls back to top level for unknown parents, and cuts cycles", () => {
    const tree = buildAssemblyPartTree(buildAssemblyReferenceReport(assemblyDetailConversion(multiLevel)), null, "reported");
    expect(shape(tree)).toEqual([
      ["Base Sub", "in_view", [
        ["Bolt", "in_view"],
        ["Axle Sub", "in_view", [["Pin", "dropped"], ["Nut", "not_found"]]],
      ]],
      ["Orphan", "in_view"],
      ["Washer", "in_view"],
      ["Nut", "not_found"],
      ["Loop A", "in_view", [["Loop B", "in_view"]]],
    ]);
    const ids = (node: AssemblyTreeNode): string[] => [node.id, ...node.children.flatMap(ids)];
    expect(new Set(tree.flatMap(ids)).size).toBe(10);
  });

  it("keeps every entry at top level when only the root assembly references them", () => {
    const tree = buildAssemblyPartTree(buildAssemblyReferenceReport(assemblyDetailConversion()));
    expect(tree).toHaveLength(10);
    expect(tree.every((node) => node.children.length === 0)).toBe(true);
  });
});

describe("stepBomForConversion", () => {
  const keyed = { outputJobFileId: "file-step-1", bom: assemblyDetailStepBom };

  it("uses the counts only for the conversion output they were read from", () => {
    expect(stepBomForConversion(keyed, { status: "succeeded", output_job_file_id: "file-step-1" })).toBe(assemblyDetailStepBom);
    // A reconversion wrote a new STEP: the old counts are discarded, not combined with the new report.
    expect(stepBomForConversion(keyed, { status: "succeeded", output_job_file_id: "file-step-2" })).toBeNull();
  });

  it("discards counts while the report may belong to another run", () => {
    for (const status of ["queued", "claimed", "failed"] as const) {
      expect(stepBomForConversion(keyed, { status, output_job_file_id: "file-step-1" })).toBeNull();
    }
    expect(stepBomForConversion(null, { status: "succeeded", output_job_file_id: "file-step-1" })).toBeNull();
    expect(stepBomForConversion(keyed, null)).toBeNull();
  });
});

describe("buildAssemblyBom", () => {
  it("keeps a resolved part's membership unknown, with no quantity, unless evidence confirms it", () => {
    const report = buildAssemblyReferenceReport(assemblyDetailConversion());
    const states = (exportReport: Parameters<typeof buildAssemblyBom>[2], stepBom = assemblyDetailStepBom) =>
      buildAssemblyBom(report, stepBom, exportReport).filter((row) => row.state === "in_view" || row.state === "unknown")
        .map((row) => [row.name, row.state, row.quantity]);
    expect(states("not_reported", [])).toEqual([
      ["Dolly Enclosure SM One-Piece Tray r3", "unknown", null],
      ["Pad Hanger Rod 1-4-20 Nylon", "unknown", null],
      ["Caster 4in", "unknown", null],
    ]);
    // The parsed STEP is evidence for the parts it contains.
    expect(states("not_reported")).toEqual([
      ["Dolly Enclosure SM One-Piece Tray r3", "in_view", 2],
      ["Pad Hanger Rod 1-4-20 Nylon", "in_view", 4],
      ["Caster 4in", "unknown", null],
    ]);
    expect(states("reported").map(([, state]) => state)).toEqual(["in_view", "in_view", "in_view"]);
  });

  it("dedupes by reference key and never guesses a quantity", () => {
    const report = buildAssemblyReferenceReport(assemblyDetailConversion());
    report.found.push({ ...report.found[0], name: report.found[0].name.toUpperCase() });
    const rows = buildAssemblyBom(report, assemblyDetailStepBom, "reported");
    expect(rows).toHaveLength(10);
    expect(new Set(rows.map((row) => row.key)).size).toBe(10);
    expect(rows.filter((row) => row.inView).map((row) => [row.name, row.quantity])).toEqual([
      ["Dolly Enclosure SM One-Piece Tray r3", 2],
      ["Pad Hanger Rod 1-4-20 Nylon", 4],
      ["Caster 4in", null],
    ]);
  });
});
