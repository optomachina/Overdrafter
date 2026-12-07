import { describe, expect, it } from "vitest";
import { parseStepUnits } from "./step-units";

describe("STEP length units", () => {
  it.each([
    ["#1=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));", "millimeter"],
    ["#1=CONVERSION_BASED_UNIT('INCH',#2);", "inch"],
    ["SI_UNIT($,.METRE.)", null],
    ["no units", null],
    ["SI_UNIT(.MILLI.,.METRE.", null],
    ["SI_UNIT(.MILLI.,.METRE.) CONVERSION_BASED_UNIT('INCH',#2)", "inch"],
  ] as const)("parses %s", (text, expected) => expect(parseStepUnits(text)).toBe(expected));
});
