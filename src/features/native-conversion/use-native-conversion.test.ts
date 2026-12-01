import { describe, expect, it, vi } from "vitest";
import { loadConversion, parseDroppedReferences, parseExportedConfiguration, parseMissingReferences } from "./use-native-conversion";

const selects = vi.hoisted(() => [] as string[]);
const responses = vi.hoisted(() => [] as Array<{ data: unknown; error: unknown }>);
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => ({ select: (columns: string) => {
    selects.push(columns);
    return { eq: () => ({ maybeSingle: async () => responses.shift() }) };
  } }) },
}));

describe("loadConversion", () => {
  it("reads the export report columns", async () => {
    selects.length = 0;
    responses.push({ data: { status: "succeeded" }, error: null });
    expect(await loadConversion("file")).toEqual({ status: "succeeded" });
    expect(selects).toEqual(["status, output_job_file_id, error, missing_references, exported_configuration, reference_resolutions"]);
  });
  it("falls back to the base columns before the migration is applied", async () => {
    selects.length = 0;
    responses.push({ data: null, error: { code: "42703" } }, { data: { status: "succeeded" }, error: null });
    expect(await loadConversion("file")).toEqual({ status: "succeeded" });
    expect(selects[1]).toBe("status, output_job_file_id, error, missing_references");
  });
  it("throws other errors", async () => {
    responses.push({ data: null, error: { code: "42501" } });
    await expect(loadConversion("file")).rejects.toEqual({ code: "42501" });
  });
});

describe("parseMissingReferences", () => {
  it("keeps only non-empty file names from the jsonb column", () => {
    expect(parseMissingReferences(["a.SLDPRT", "", 3, null, "b.SLDPRT"])).toEqual(["a.SLDPRT", "b.SLDPRT"]);
    expect(parseMissingReferences(null)).toEqual([]);
    expect(parseMissingReferences({})).toEqual([]);
  });
});

describe("parseDroppedReferences", () => {
  it("keeps the dropped entries of reference_resolutions", () => {
    const resolutions = [
      { name: "Dolly Enclosure SM One-Piece Tray r3.SLDPRT", status: "resolved", tier: "project", jobId: "job", jobFileId: "file" },
      { name: "Dolly Frame Weldment TS1.5.SLDPRT", status: "dropped", reason: "suppressed", instances: 1, tier: "project", jobId: "job", jobFileId: "file" },
      { name: "Dolly Deck HDPE.SLDPRT", status: "dropped", reason: "suppressed", instances: 1, tier: null, jobId: null, jobFileId: null },
      { name: "Dolly Frame 1515 v2.SLDPRT", status: "missing", tier: null, jobId: null, jobFileId: null },
      { name: "Keepout.SLDPRT", status: "dropped", reason: "excluded", instances: 2 },
      { name: "Bracket.SLDPRT", status: "dropped", reason: "failed_load", instances: 1 },
    ];
    expect(parseDroppedReferences(resolutions)).toEqual([
      { name: "Dolly Frame Weldment TS1.5.SLDPRT", reason: "suppressed", instances: 1 },
      { name: "Dolly Deck HDPE.SLDPRT", reason: "suppressed", instances: 1 },
      { name: "Keepout.SLDPRT", reason: "excluded", instances: 2 },
      { name: "Bracket.SLDPRT", reason: "failed_load", instances: 1 },
    ]);
  });
  it("skips malformed entries without throwing", () => {
    expect(parseDroppedReferences([
      null, 3, "Dolly Deck HDPE.SLDPRT", [],
      { name: "", status: "dropped", reason: "suppressed", instances: 1 },
      { name: 5, status: "dropped", reason: "suppressed", instances: 1 },
      { name: "Hidden.SLDPRT", status: "dropped", reason: "hidden", instances: 1 },
      { name: "Zero.SLDPRT", status: "dropped", reason: "suppressed", instances: 0 },
      { name: "Half.SLDPRT", status: "dropped", reason: "suppressed", instances: 1.5 },
      { name: "Text.SLDPRT", status: "dropped", reason: "suppressed", instances: "1" },
      { name: "Dolly Deck HDPE.SLDPRT", status: "dropped", reason: "suppressed", instances: 1 },
    ])).toEqual([{ name: "Dolly Deck HDPE.SLDPRT", reason: "suppressed", instances: 1 }]);
    expect(parseDroppedReferences(null)).toEqual([]);
    expect(parseDroppedReferences(undefined)).toEqual([]);
    expect(parseDroppedReferences({ name: "Dolly Deck HDPE.SLDPRT", status: "dropped" })).toEqual([]);
  });
});

describe("parseExportedConfiguration", () => {
  it("keeps a non-empty name and returns null otherwise", () => {
    expect(parseExportedConfiguration("SheetMetal-Rivet")).toBe("SheetMetal-Rivet");
    expect(parseExportedConfiguration("")).toBeNull();
    expect(parseExportedConfiguration("  ")).toBeNull();
    expect(parseExportedConfiguration(undefined)).toBeNull();
    expect(parseExportedConfiguration(42)).toBeNull();
  });
});
