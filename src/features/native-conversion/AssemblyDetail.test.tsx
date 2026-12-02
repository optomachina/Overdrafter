import "@testing-library/jest-dom/vitest";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AssemblyDetail, type AssemblyQuoteState } from "./AssemblyDetail";
import { buildAssemblyBom } from "./assembly-bom";
import {
  assemblyDetailConversion,
  assemblyDetailQuotes,
  assemblyDetailStepBom,
  renderWithProviders,
  SHEET_METAL_RIVET,
} from "./dolly-assembly.fixture";
import { buildAssemblyReferenceReport } from "./reference-report";
import { parseNativeConversion, type NativeConversion } from "./use-native-conversion";

const conversion = (overrides: Record<string, unknown> = {}) =>
  parseNativeConversion(assemblyDetailConversion(overrides)) as NativeConversion;
const ready = (byJobId: AssemblyQuoteState["byJobId"] = assemblyDetailQuotes): AssemblyQuoteState => ({ status: "ready", byJobId });
const noQuotes = ready(new Map());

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

  it("groups the nested parts and links only entries that carry a job id", () => {
    renderDetail();
    const tree = screen.getByRole("region", { name: "Nested parts" });

    const inView = within(tree).getByRole("list", { name: "In 3D view" });
    expect(within(inView).getByRole("link", { name: "Dolly Enclosure SM One-Piece Tray r3" })).toHaveAttribute("href", "/parts/job-tray");
    expect(within(inView).getByRole("link", { name: "Pad Hanger Rod 1-4-20 Nylon" })).toHaveAttribute("href", "/parts/job-pad");
    // Owner tier: resolved, but no ids, so plain text.
    expect(within(inView).getByText("Caster 4in")).toBeInTheDocument();
    expect(within(inView).queryByRole("link", { name: "Caster 4in" })).not.toBeInTheDocument();
    expect(within(inView).getByText("×2")).toBeInTheDocument();
    expect(within(inView).getByText("×4")).toBeInTheDocument();

    const droppedHeading = within(tree).getByRole("heading", { name: "Not in 3D view (suppressed in this configuration)" });
    const dropped = within(droppedHeading.parentElement as HTMLElement);
    expect(dropped.getByRole("link", { name: "Dolly Deck HDPE" })).toHaveAttribute("href", "/parts/job-deck");
    expect(dropped.getByText("Dolly Frame Weldment TS1.5")).toBeInTheDocument();
    expect(dropped.queryByRole("link", { name: "Dolly Frame Weldment TS1.5" })).not.toBeInTheDocument();
    expect(dropped.getByRole("link", { name: "Dolly Handle" }).parentElement).toHaveTextContent("Dolly Handle · excluded");
    expect(dropped.getAllByText("×1")).toHaveLength(2);
    expect(dropped.getByText("×2")).toBeInTheDocument();

    const notFound = within(within(tree).getByRole("heading", { name: "Not found" }).parentElement as HTMLElement);
    for (const name of ["2426T65_Cardinal Caster", "RX Pad Mockup", "Dolly Frame 1515 v2", "47065T245"]) {
      expect(notFound.getByText(name)).toBeInTheDocument();
    }
    expect(notFound.queryByRole("link")).not.toBeInTheDocument();
    expect(notFound.getByText("Upload or fix these in the reference check above.")).toBeInTheDocument();
  });

  it("labels a part that did not load", () => {
    renderDetail({ conversion: conversion({
      reference_resolutions: [{ name: "Bracket.SLDPRT", status: "dropped", reason: "failed_load", instances: 3, tier: null, jobFileId: null, jobId: null }],
    }) });
    expect(within(screen.getByRole("region", { name: "Nested parts" })).getByText("Bracket").parentElement).toHaveTextContent("Bracket · did not load");
  });

  it("counts BOM quantities from dropped instances and STEP counts, and shows — when unknown", () => {
    renderDetail();
    expect(bomRow("Dolly Enclosure SM One-Piece Tray r3")).toEqual(["Dolly Enclosure SM One-Piece Tray r3", "2", "$12.50", "$25.00", "Selected", "In view"]);
    expect(bomRow("Pad Hanger Rod 1-4-20 Nylon")).toEqual(["Pad Hanger Rod 1-4-20 Nylon", "4", "—", "—", "Needs quote", "In view"]);
    expect(bomRow("Caster 4in")).toEqual(["Caster 4in", "—", "—", "—", "Needs quote", "In view"]);
    expect(bomRow("Dolly Deck HDPE")).toEqual(["Dolly Deck HDPE", "1", "$40.00", "$40.00", "Lowest of 3", "Not in 3D view"]);
    expect(bomRow("Dolly Handle")).toEqual(["Dolly Handle", "2", "—", "—", "Needs quote", "Not in 3D view"]);
    expect(bomRow("RX Pad Mockup")).toEqual(["RX Pad Mockup", "—", "—", "—", "Needs quote", "Not in 3D view"]);
    expect(screen.getByText("Quoted subtotal $65.00 across 2 of 10 lines")).toBeInTheDocument();
  });

  it("shows no in-view quantity before the viewer has parsed the STEP, and leaves Ext. empty", () => {
    renderDetail({ stepBom: null });
    expect(bomRow("Dolly Enclosure SM One-Piece Tray r3")).toEqual(["Dolly Enclosure SM One-Piece Tray r3", "—", "$12.50", "—", "Selected", "In view"]);
    expect(screen.getByText("Quoted subtotal $40.00 across 1 of 10 lines")).toBeInTheDocument();
  });

  it("shows no price at all without quote data", () => {
    renderDetail({ quotes: noQuotes });
    const table = screen.getByRole("table");
    expect(table.textContent).not.toContain("$");
    expect(within(table).queryByText("Selected")).not.toBeInTheDocument();
    expect(within(table).getAllByText("Needs quote")).toHaveLength(10);
    expect(screen.getByText("No quotes yet.")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("$");
  });

  it("does not claim a part needs a quote while quotes load or after they fail", () => {
    const { unmount } = renderDetail({ quotes: { status: "loading", byJobId: new Map() } });
    expect(bomRow("Dolly Deck HDPE")[4]).toBe("Checking");
    expect(bomRow("Caster 4in")[4]).toBe("Needs quote");
    expect(screen.getByText("Checking quotes…")).toBeInTheDocument();
    unmount();

    renderDetail({ quotes: { status: "error", byJobId: new Map() } });
    expect(bomRow("Dolly Deck HDPE")[4]).toBe("Unavailable");
    expect(screen.getByText("Couldn't load quotes.")).toBeInTheDocument();
  });
});

describe("buildAssemblyBom", () => {
  it("dedupes by reference key and never guesses a quantity", () => {
    const report = buildAssemblyReferenceReport(assemblyDetailConversion());
    report.found.push({ ...report.found[0], name: report.found[0].name.toUpperCase() });
    const rows = buildAssemblyBom(report, assemblyDetailStepBom);
    expect(rows).toHaveLength(10);
    expect(new Set(rows.map((row) => row.key)).size).toBe(10);
    expect(rows.filter((row) => row.inView).map((row) => [row.name, row.quantity])).toEqual([
      ["Dolly Enclosure SM One-Piece Tray r3", 2],
      ["Pad Hanger Rod 1-4-20 Nylon", 4],
      ["Caster 4in", null],
    ]);
  });
});
