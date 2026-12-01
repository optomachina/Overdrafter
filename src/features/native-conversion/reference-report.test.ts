import { describe, expect, it } from "vitest";
import { CASTER, DECK, DOLLY, DOLLY_SUBASSEMBLY, FRAME, HANDLE, PAD, WHEEL, dollyConversion } from "./dolly-assembly.fixture";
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
        { name: "Odd.SLDPRT", status: "ambiguous", tier: "galaxy", candidates: [null, { jobId: "j" }, { jobFileId: "f", jobId: "j", fileName: "Odd.SLDPRT" }], referencedBy: "nope" },
      ],
    });
    expect(report.needed).toBe(1);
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
