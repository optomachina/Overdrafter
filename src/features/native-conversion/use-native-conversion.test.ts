import { describe, expect, it } from "vitest";
import { parseMissingReferences } from "./use-native-conversion";

describe("parseMissingReferences", () => {
  it("keeps only non-empty file names from the jsonb column", () => {
    expect(parseMissingReferences(["a.SLDPRT", "", 3, null, "b.SLDPRT"])).toEqual(["a.SLDPRT", "b.SLDPRT"]);
    expect(parseMissingReferences(null)).toEqual([]);
    expect(parseMissingReferences({})).toEqual([]);
  });
});
