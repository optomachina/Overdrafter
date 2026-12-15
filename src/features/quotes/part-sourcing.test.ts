import { describe, expect, it } from "vitest";
import {
  COTS_QUOTE_ERROR_CODE,
  effectiveCustomOrCots,
  isCots,
  isCotsQuoteError,
  readCustomOrCotsOverride,
} from "./part-sourcing";

describe("effectiveCustomOrCots", () => {
  it("uses the importer guess when the user has not chosen", () => {
    expect(effectiveCustomOrCots({ importedPurchased: true })).toBe("cots");
    expect(effectiveCustomOrCots({ importedPurchased: false })).toBe("custom");
    expect(effectiveCustomOrCots({})).toBe("custom");
  });

  it("lets an explicit override win, including when it matches or contradicts the guess", () => {
    expect(effectiveCustomOrCots({ override: "custom", importedPurchased: true })).toBe("custom");
    expect(effectiveCustomOrCots({ override: "cots", importedPurchased: false })).toBe("cots");
    expect(effectiveCustomOrCots({ override: "cots", importedPurchased: true })).toBe("cots");
    expect(effectiveCustomOrCots({ override: "reference", importedPurchased: true })).toBe("reference");
  });
});

describe("isCots and override reads", () => {
  it("reads a stored override off a job or item row", () => {
    expect(readCustomOrCotsOverride({ custom_or_cots_override: "cots" })).toBe("cots");
    expect(readCustomOrCotsOverride({ custom_or_cots_override: "custom" })).toBe("custom");
    expect(readCustomOrCotsOverride({ custom_or_cots_override: "reference" })).toBe("reference");
    expect(readCustomOrCotsOverride({ custom_or_cots_override: null })).toBeNull();
    expect(readCustomOrCotsOverride({})).toBeNull();
  });

  it("treats a recognized server refusal as a COTS quote block", () => {
    expect(isCots({ override: "custom", importedPurchased: true })).toBe(false);
    expect(isCotsQuoteError(new Error(COTS_QUOTE_ERROR_CODE))).toBe(true);
    expect(isCotsQuoteError(new Error("something else"))).toBe(false);
  });
});
