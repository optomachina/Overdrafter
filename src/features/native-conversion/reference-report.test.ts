import { describe, expect, it } from "vitest";
import {
  CASTER, DECK, DOLLY, DOLLY_SUBASSEMBLY, FRAME, FRAME_1515, HANDLE, MCMASTER_47065T245, PAD, RIVET_CASTER, RX_PAD, TRAY, WHEEL,
  dollyConversion, sheetMetalRivetConversion,
} from "./dolly-assembly.fixture";
import {
  buildAssemblyReferenceReport,
  parseMissingReferences,
  parseReferenceResolutions,
  shouldShowReferenceReport,
} from "./reference-report";

const names = (entries: Array<{ name: string }>) => entries.map((entry) => entry.name);

describe("buildAssemblyReferenceReport", () => {
  it("splits the Dolly references into found, missing and ambiguous", () => {
    const report = buildAssemblyReferenceReport(dollyConversion());
    expect(report.needed).toBe(6);
    expect(names(report.found)).toEqual([DECK, FRAME]);
    expect(report.found.map((entry) => [entry.tier, entry.jobId])).toEqual([["project", "job-deck"], ["owner", null]]);
    expect(names(report.missing)).toEqual([CASTER, HANDLE]);
    expect(report.missing.map((entry) => entry.referencedBy)).toEqual([[DOLLY], [DOLLY_SUBASSEMBLY]]);
    expect(names(report.ambiguous)).toEqual([PAD, WHEEL]);
    expect(report.ambiguous[0].candidates.map((candidate) => candidate.jobId)).toEqual(["job-pad-a", "job-pad-b"]);
    expect(report.ambiguous[1].candidates.map((candidate) => candidate.jobId)).toEqual([null, null]);
    expect(report.dropped).toEqual([]);
  });

  it("lists the Dolly parts SheetMetal-Rivet suppresses as dropped, not found", () => {
    const report = buildAssemblyReferenceReport(sheetMetalRivetConversion());
    expect(names(report.found)).toEqual([TRAY, PAD]);
    expect(report.dropped).toEqual([
      { name: DECK, reason: "suppressed", instances: 1, tier: "project", jobFileId: "file-deck", jobId: "job-deck", referencedBy: [DOLLY] },
      { name: FRAME, reason: "suppressed", instances: 1, tier: "owner", jobFileId: null, jobId: null, referencedBy: [DOLLY] },
    ]);
    expect(names(report.missing)).toEqual([RIVET_CASTER, RX_PAD, FRAME_1515, MCMASTER_47065T245]);
    expect(report.ambiguous).toEqual([]);
    expect(report.needed).toBe(8);
  });

  it("never counts a dropped name as found or missing, even when missing_references lists it", () => {
    const report = buildAssemblyReferenceReport(sheetMetalRivetConversion("succeeded", {
      missing_references: [DECK.toUpperCase(), `C:\\Dolly\\${FRAME}`, RIVET_CASTER],
      reference_resolutions: [
        { name: TRAY, status: "resolved", tier: "project", jobFileId: "file-tray", jobId: "job-tray" },
        { name: DECK, status: "resolved", tier: "project", jobFileId: "file-deck", jobId: "job-deck" },
        { name: DECK.toLowerCase(), status: "dropped", reason: "failed_load", instances: 2, tier: "project", jobFileId: "file-deck", jobId: "job-deck" },
        { name: FRAME, status: "dropped", reason: "excluded", instances: 1 },
      ],
    }));
    expect(names(report.found)).toEqual([TRAY]);
    expect(names(report.dropped)).toEqual([DECK.toLowerCase(), FRAME]);
    expect(report.dropped.map((entry) => [entry.reason, entry.instances])).toEqual([["failed_load", 2], ["excluded", 1]]);
    expect(names(report.missing)).toEqual([RIVET_CASTER]);
    expect(report.needed).toBe(4);
  });

  it("shows a report whose only entries are dropped", () => {
    const report = buildAssemblyReferenceReport({ status: "succeeded", reference_resolutions: [{ name: DECK, status: "dropped", reason: "suppressed", instances: 1 }] });
    expect(report.needed).toBe(1);
    expect(shouldShowReferenceReport("succeeded", report)).toBe(true);
  });

  it("falls back to missing_references when nothing was resolved", () => {
    const report = buildAssemblyReferenceReport(dollyConversion("succeeded", { reference_resolutions: [] }));
    expect(report.needed).toBe(4);
    expect(names(report.missing)).toEqual([CASTER, HANDLE, PAD, WHEEL]);
    expect(report.missing.every((entry) => entry.referencedBy === null && entry.tier === null)).toBe(true);
    expect(report.found).toEqual([]);
  });

  it("keeps a resolved name missing when SOLIDWORKS still could not load it, matching names case-insensitively", () => {
    const report = buildAssemblyReferenceReport(dollyConversion("succeeded", { missing_references: [DECK.toUpperCase(), "C:\\Users\\b\\Extra Bolt.sldprt"] }));
    expect(names(report.found)).toEqual([FRAME]);
    const deck = report.missing.find((entry) => entry.name === DECK);
    expect(deck).toMatchObject({ notLoaded: true, tier: "project", jobId: "job-deck" });
    expect(names(report.missing)).toEqual([DECK, CASTER, HANDLE, "Extra Bolt.sldprt"]);
    expect(report.needed).toBe(7);
  });

  it("ignores an earlier run's missing_references while a new run is claimed", () => {
    const report = buildAssemblyReferenceReport(dollyConversion("claimed", { missing_references: [DECK, "Old.SLDPRT"] }));
    expect(names(report.found)).toEqual([DECK, FRAME]);
    expect(names(report.missing)).toEqual([CASTER, HANDLE]);
  });

  it("tolerates malformed JSON without throwing", () => {
    const report = buildAssemblyReferenceReport({
      status: "succeeded",
      missing_references: { bad: true },
      reference_resolutions: [
        null, 7, "x", { name: "" }, { name: "No Status.SLDPRT" }, { name: "Bad.SLDPRT", status: "weird" },
        { name: "No Reason.SLDPRT", status: "dropped", instances: 1 },
        { name: "Hidden.SLDPRT", status: "dropped", reason: "hidden", instances: 1 },
        { name: "Zero.SLDPRT", status: "dropped", reason: "suppressed", instances: 0 },
        { name: "Half.SLDPRT", status: "dropped", reason: "suppressed", instances: 1.5 },
        { name: "Odd.SLDPRT", status: "ambiguous", tier: "galaxy", candidates: [null, { jobId: "j" }, { jobFileId: "f", jobId: "j", fileName: "Odd.SLDPRT" }], referencedBy: "nope" },
      ],
    });
    expect(report.needed).toBe(1);
    expect(report.dropped).toEqual([]);
    expect(report.ambiguous[0]).toMatchObject({ name: "Odd.SLDPRT", tier: null, referencedBy: null });
    expect(report.ambiguous[0].candidates).toEqual([{ jobFileId: "f", jobId: "j", fileName: "Odd.SLDPRT", projectIds: [], createdAt: "" }]);
    expect(buildAssemblyReferenceReport(null).needed).toBe(0);
    expect(parseReferenceResolutions("not json")).toEqual([]);
    expect(parseMissingReferences([1, null, "A.SLDPRT", "a.sldprt", ""])).toEqual(["A.SLDPRT"]);
  });

  it("merges case variants of a name, the later entry winning", () => {
    const parsed = parseReferenceResolutions([
      { name: CASTER, status: "missing" },
      { name: CASTER.toLowerCase(), status: "resolved", tier: "owner", jobFileId: "file-caster", jobId: "job-caster" },
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ name: CASTER.toLowerCase(), status: "resolved", jobId: "job-caster" });
  });

  it("shows while a run is queued even before any entry exists", () => {
    const empty = buildAssemblyReferenceReport({ status: "queued", missing_references: [], reference_resolutions: [] });
    expect(shouldShowReferenceReport("queued", empty)).toBe(true);
    expect(shouldShowReferenceReport("succeeded", empty)).toBe(false);
  });
});
