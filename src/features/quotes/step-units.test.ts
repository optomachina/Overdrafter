import { describe, expect, it } from "vitest";
import { parseStepUnits } from "./step-units";

describe("STEP length units", () => {
  it.each([
    ["#1=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));", "millimeter"],
    ["#1=CONVERSION_BASED_UNIT('INCH',#2);", "inch"],
    ["SI_UNIT($,.METRE.)", null],
    ["no units", null],
    ["SI_UNIT(.MILLI.,.METRE.", null],
    ["SI_UNIT(.MILLI.,.METRE.) CONVERSION_BASED_UNIT('INCH',#2)", null],
  ] as const)("parses %s", (text, expected) => expect(parseStepUnits(text)).toBe(expected));

  const inchContext = [
    "#1=(CONVERSION_BASED_UNIT('INCH',#2) LENGTH_UNIT() NAMED_UNIT(#9));",
    "#2=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#3);",
    "#3=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));",
    "#4=(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.));",
  ];

  it("resolves the context length unit when both unit patterns are present", () => {
    const context = (ref: string) => `#5=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((${ref},#4)));`;
    expect(parseStepUnits([...inchContext, context("#1")].join("\n"))).toBe("inch");
    expect(parseStepUnits([...inchContext, context("#3")].join("\n"))).toBe("millimeter");
  });

  it("leaves units unanswered when both are present without a resolvable context", () => {
    expect(parseStepUnits(inchContext.join("\n"))).toBeNull();
  });
});
