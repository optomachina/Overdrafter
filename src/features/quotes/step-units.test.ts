import { beforeEach, describe, expect, it, vi } from "vitest";

const { readPrefix, readTail } = vi.hoisted(() => ({ readPrefix: vi.fn(), readTail: vi.fn() }));
vi.mock("@/lib/stored-file", () => ({ readStoredFilePrefix: readPrefix, readStoredFileTail: readTail }));

import { detectCadUnits, parseStepUnits } from "./step-units";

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

  it("returns null when the context length unit is neither inch nor millimeter", () => {
    const foot = [
      "#1=(CONVERSION_BASED_UNIT('FOOT',#2) LENGTH_UNIT() NAMED_UNIT(#9));",
      "#2=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(304.8),#3);",
      "#3=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));",
      "#5=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#1)));",
    ];
    expect(parseStepUnits(foot.join("\n"))).toBeNull();
  });

  it("returns null for partial text without a resolvable context", () => {
    expect(parseStepUnits("#3=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));", { partial: true })).toBeNull();
  });
});

describe("detectCadUnits windows", () => {
  const file = { original_name: "part.step" } as import("./types").JobFileRecord;
  const encode = (text: string) => new TextEncoder().encode(text);
  const window = 256 * 1024;
  const filler = (bytes: number) => encode(`/*${"x".repeat(bytes - 4)}*/\n`);

  beforeEach(() => {
    readPrefix.mockReset();
    readTail.mockReset();
  });

  it("returns null for a truncated inch file whose head holds only the millimeter base unit", async () => {
    const head = new Uint8Array(window);
    head.set(encode("#3=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));\n"));
    readPrefix.mockResolvedValue(head);
    readTail.mockResolvedValue(filler(window));
    await expect(detectCadUnits(file)).resolves.toBeNull();
  });

  it("finds the inch context when the unit entities are only in the tail", async () => {
    readPrefix.mockResolvedValue(filler(window));
    readTail.mockResolvedValue(
      encode(
        [
          "#1=(CONVERSION_BASED_UNIT('INCH',#2) LENGTH_UNIT() NAMED_UNIT(#9));",
          "#3=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));",
          "#5=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#1,#4)));",
        ].join("\n"),
      ),
    );
    await expect(detectCadUnits(file)).resolves.toBe("inch");
  });

  it("reads only the head for a file smaller than the window", async () => {
    readPrefix.mockResolvedValue(encode("#3=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));"));
    await expect(detectCadUnits(file)).resolves.toBe("millimeter");
    expect(readTail).not.toHaveBeenCalled();
  });
});
