import { describe, expect, it } from "vitest";
import {
  canonicalEntityText,
  decodeStepString,
  encodeStepString,
  complexPartNames,
  entityRefs,
  indexStep,
  parseStepEntity,
  remapEntityText,
  StepFormatError,
  stepPart,
} from "./step-part21.js";

const LIMITS = { maxChars: 1_000_000, maxEntities: 1000 };

const file = (data: string, schema = "AUTOMOTIVE_DESIGN") =>
  `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;

describe("indexStep", () => {
  it("indexes entities across lines, comments and semicolons inside strings", () => {
    const index = indexStep(
      file(`/* a comment; with a semicolon */\n#1 = PRODUCT('a;b', 'it''s',\n  '', (#2));\n#2=PRODUCT_CONTEXT('',#9,'x');\n#3 = ( A() B('z') );`),
      LIMITS,
    );
    expect(index.schema).toBe("AUTOMOTIVE_DESIGN");
    expect(index.order).toEqual([1, 2, 3]);
    expect(index.entities.get(1)?.type).toBe("PRODUCT");
    expect(index.entities.get(3)?.type).toBe("COMPLEX");
    const product = parseStepEntity(index, index.entities.get(1)!);
    expect(product.args[0]).toEqual({ k: "str", v: "a;b" });
    expect(product.args[1]).toEqual({ k: "str", v: "it's" });
    expect(product.args[3]).toEqual({ k: "list", items: [{ k: "ref", id: 2 }] });
    const complex = parseStepEntity(index, index.entities.get(3)!);
    expect(stepPart(complex, "B")).toEqual([{ k: "str", v: "z" }]);
    expect(entityRefs(index, index.entities.get(1)!)).toEqual([2]);
    expect(complexPartNames(index, index.entities.get(3)!)).toEqual(["A", "B"]);
  });

  it("skips comments inside an entity when collecting and renumbering references", () => {
    const index = indexStep(file("#4=X(#5,/* #6 and an ' apostrophe */#7,'#8');"), LIMITS);
    const ref = index.entities.get(4)!;
    expect(entityRefs(index, ref)).toEqual([5, 7]);
    expect(remapEntityText(index, ref, (id) => id + 10)).toBe("X(#15,/* #6 and an ' apostrophe */#17,'#8')");
    expect(canonicalEntityText(index, ref, (id) => id)).toBe("X(#5,#7,'')");
  });

  it("rejects what is not a Part 21 file, damaged files and files over the limits", () => {
    const reason = (text: string, limits = LIMITS) => {
      try {
        indexStep(text, limits);
        return "ok";
      } catch (error) {
        return error instanceof StepFormatError ? error.reason : "other";
      }
    };
    expect(reason("hello")).toBe("not_step");
    expect(reason("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=A('x\nENDSEC;")).toBe("corrupt");
    expect(reason(file("#1=A();\n#1=B();"))).toBe("corrupt");
    expect(reason(file("#1=A();\ngarbage"))).toBe("corrupt");
    expect(reason("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=A();")).toBe("corrupt");
    expect(reason(file("#1=A();\n#2=B();"), { ...LIMITS, maxEntities: 1 })).toBe("limits_exceeded");
    expect(reason(file("#1=A();"), { ...LIMITS, maxChars: 10 })).toBe("limits_exceeded");
    expect(reason(file("#1=A();"))).toBe("ok");
  });

  it("bounds argument nesting and never loops on unbalanced arguments", () => {
    const deep = `#1=A(${"(".repeat(200)}${")".repeat(200)});`;
    const index = indexStep(file(deep), LIMITS);
    expect(() => parseStepEntity(index, index.entities.get(1)!)).toThrow(StepFormatError);
    const unbalanced = indexStep(file("#1=A((1,2);"), LIMITS);
    expect(() => parseStepEntity(unbalanced, unbalanced.entities.get(1)!)).toThrow(StepFormatError);
  });
});

describe("decodeStepString", () => {
  it("decodes escapes and drops control characters", () => {
    expect(decodeStepString("Caf\\X2\\00E9\\X0\\ it''s")).toBe("Café it's");
    expect(decodeStepString("\\X\\E9 \\S\\i")).toBe("é é");
    expect(decodeStepString("a\u0001b")).toBe("ab");
    expect(decodeStepString("x".repeat(5000))).toHaveLength(1024);
    expect(decodeStepString("a\\\\b")).toBe("a\\b");
  });

  it("encodes strings so that decoding gives them back", () => {
    for (const value of ["plain", "it's", "back\\slash", "caf\u00e9", "emoji \u{1F600}", "\\X2\\zz"]) {
      expect(decodeStepString(encodeStepString(value).slice(1, -1))).toBe(value);
    }
    expect(encodeStepString("a\u0001")).toBe("'a?'");
  });
});

describe("canonical text", () => {
  it("ignores entity numbers, labels and trailing zeros but not geometry", () => {
    const a = indexStep(file("#10=CARTESIAN_POINT('left',(1.0,2.50,-0.));"), LIMITS);
    const b = indexStep(file("#99 = CARTESIAN_POINT ( 'right' , ( 1.000000000000000000 , 2.5 , 0. ) ) ;"), LIMITS);
    const c = indexStep(file("#10=CARTESIAN_POINT('left',(1.0,2.51,0.));"), LIMITS);
    const text = (index: ReturnType<typeof indexStep>) => canonicalEntityText(index, [...index.entities.values()][0]!, () => 0);
    expect(text(a)).toBe(text(b));
    expect(text(a)).not.toBe(text(c));
  });

  it("renumbers references when writing and keeps strings untouched", () => {
    const index = indexStep(file("#5=X('#7 stays',#7,(#8,#5));"), LIMITS);
    const out = remapEntityText(index, index.entities.get(5)!, (id) => id + 100);
    expect(out).toBe("X('#7 stays',#107,(#108,#105))");
  });
});
