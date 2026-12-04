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
  strValue,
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
    // The lexer finds the entity's end from balanced tokens, so an unbalanced entity fails at indexing.
    expect(() => indexStep(file("#1=A((1,2);"), LIMITS)).toThrow(StepFormatError);
  });
});

describe("complex entity budgets", () => {
  it("charges every complex-entity part and empty list to the value budget and caps the parts", () => {
    const parts = (n: number) => `#1=(${"PRODUCT() ".repeat(n)});`;
    const index = indexStep(file(parts(40)), LIMITS);
    expect(() => parseStepEntity(index, index.entities.get(1)!, { values: 10 })).toThrow(expect.objectContaining({ reason: "limits_exceeded" }));
    expect(parseStepEntity(index, index.entities.get(1)!, { values: 1000 }).subs).toHaveLength(40);
    const huge = indexStep(file(parts(100_000)), { maxChars: 5_000_000, maxEntities: 10 });
    expect(() => parseStepEntity(huge, huge.entities.get(1)!, { values: 1_000_000 })).toThrow(expect.objectContaining({ reason: "limits_exceeded" }));
    expect(() => complexPartNames(huge, huge.entities.get(1)!)).toThrow(expect.objectContaining({ reason: "limits_exceeded" }));
    const lists = indexStep(file(`#1=A(${"(),".repeat(50)}());`), LIMITS);
    expect(() => parseStepEntity(lists, lists.entities.get(1)!, { values: 20 })).toThrow(expect.objectContaining({ reason: "limits_exceeded" }));
  });
});

describe("indexStep sections come from tokens, not text patterns", () => {
  const withHeader = (header: string, rest: string) => `ISO-10303-21;\nHEADER;\n${header}\nENDSEC;\n${rest}`;
  const data = "DATA;\n#1=PRODUCT('a','b','',(#2));\n#2=PRODUCT_CONTEXT('',#9,'x');\nENDSEC;\nEND-ISO-10303-21;\n";

  it("ignores ENDSEC; and DATA; written inside a header comment or a header string", () => {
    const header =
      "/* ENDSEC; DATA; #7=PRODUCT('fake','fake','',()); ENDSEC; */\n" +
      "FILE_DESCRIPTION(('it''s ENDSEC; DATA; #8=PRODUCT(''x'',''x'','''',()); ENDSEC;'),'2;1');\n" +
      "FILE_SCHEMA(('AP214 ''ENDSEC;'''));";
    const index = indexStep(withHeader(header, data), LIMITS);
    expect(index.order).toEqual([1, 2]);
    expect(index.schema).toBe("AP214 'ENDSEC;'");
  });

  it("ignores ENDSEC; and END-ISO-10303-21; written inside a data comment or a string with escaped quotes", () => {
    const index = indexStep(
      file(
        "#1=PRODUCT('it''s ENDSEC; END-ISO-10303-21;','b','',(#2));\n" +
          "/* ENDSEC;\nDATA;\n#5=PRODUCT('c','c','',()); */\n" +
          "#2=PRODUCT_CONTEXT('',#9,'x');\n" +
          "#3=PRODUCT('''','''ENDSEC;''','a''''b',(#2));",
      ),
      LIMITS,
    );
    expect(index.order).toEqual([1, 2, 3]);
    expect(index.entities.has(5)).toBe(false);
    // The parser decodes once; comparing strValue directly catches a raw or a doubly decoded string.
    const product = parseStepEntity(index, index.entities.get(1)!);
    expect(strValue(product.args[0])).toBe("it's ENDSEC; END-ISO-10303-21;");
    const third = parseStepEntity(index, index.entities.get(3)!);
    expect(strValue(third.args[1])).toBe("'ENDSEC;'");
    expect(strValue(third.args[2])).toBe("a''b");
  });

  it("reads the edition-3 DATA(...) header and skips ANCHOR and REFERENCE sections", () => {
    const index = indexStep(
      withHeader(
        "FILE_SCHEMA(('AP242'));",
        "ANCHOR;\n<a> = #1;\nENDSEC;\nREFERENCE;\n#100 = <http://x>;\nENDSEC;\nDATA('main',('AP242'));\n#1=PRODUCT('a','b','',());\nENDSEC;\nEND-ISO-10303-21;\n",
      ),
      LIMITS,
    );
    expect(index.order).toEqual([1]);
  });

  it("refuses ANCHOR and REFERENCE sections after DATA, out of order or repeated", () => {
    const body = "DATA;\n#1=PRODUCT('a','b','',());\nENDSEC;\n";
    const anchor = "ANCHOR;\n<a> = #1;\nENDSEC;\n";
    const reference = "REFERENCE;\n#100 = <http://x>;\nENDSEC;\n";
    for (const sections of [body + reference, body + anchor, reference + anchor + body, anchor + anchor + body, reference + reference + body]) {
      expect(() => indexStep(withHeader("FILE_SCHEMA(('AP242'));", sections + "END-ISO-10303-21;\n"), LIMITS)).toThrow(
        expect.objectContaining({ reason: "corrupt" }),
      );
    }
  });

  it("reads a user-defined header keyword as one keyword and skips its record", () => {
    const index = indexStep(withHeader("FILE_SCHEMA(('AP214'));\n!EXPORTNOTE('ok');", data), LIMITS);
    expect(index.schema).toBe("AP214");
    expect(index.order).toEqual([1, 2]);
  });

  it("marks a string cut at the reader's length so it is not taken as the whole value", () => {
    const long = "x".repeat(1100);
    const index = indexStep(file(`#1=PRODUCT('${long}','${"y".repeat(1024)}   ','',());`), LIMITS);
    const product = parseStepEntity(index, index.entities.get(1)!);
    expect(product.args[0]).toMatchObject({ k: "str", cut: true });
    expect(strValue(product.args[0])).toHaveLength(1024);
    expect(product.args[1]).toEqual({ k: "str", v: "y".repeat(1024) });
  });

  it("reads resource identifiers in ANCHOR and REFERENCE sections as single tokens", () => {
    const index = indexStep(
      withHeader(
        "FILE_SCHEMA(('AP242'));",
        "ANCHOR;\n<https://example.com/*not-a-comment> = #1;\n<a'b\"c;ENDSEC;> = #1;\nENDSEC;\nREFERENCE;\n#100 = <http://x/*y*/z#ENDSEC;>;\nENDSEC;\nDATA;\n#1=PRODUCT('a','b','',());\nENDSEC;\nEND-ISO-10303-21;\n",
      ),
      LIMITS,
    );
    expect(index.order).toEqual([1]);
    expect(() => indexStep(withHeader("FILE_SCHEMA(('X'));", "ANCHOR;\n<never-closed = #1;\nENDSEC;\n" + data), LIMITS)).toThrow(
      expect.objectContaining({ reason: "corrupt" }),
    );
  });

  it("refuses a second exchange structure after END-ISO-10303-21; but allows trailing blanks and comments", () => {
    expect(indexStep(withHeader("FILE_SCHEMA(('X'));", data + "\n/* trailer */\n\n"), LIMITS).order).toEqual([1, 2]);
    expect(() => indexStep(withHeader("FILE_SCHEMA(('X'));", data + "ISO-10303-21;\nHEADER;\nENDSEC;\n"), LIMITS)).toThrow(
      expect.objectContaining({ reason: "unsupported_encoding" }),
    );
  });

  it("refuses a second DATA section and sections it does not know", () => {
    const two = withHeader("FILE_SCHEMA(('X'));", "DATA;\n#1=A(1);\nENDSEC;\nDATA;\n#2=A(2);\nENDSEC;\nEND-ISO-10303-21;\n");
    expect(() => indexStep(two, LIMITS)).toThrow(expect.objectContaining({ reason: "unsupported_encoding" }));
    const signed = withHeader("FILE_SCHEMA(('X'));", "DATA;\n#1=A(1);\nENDSEC;\nSIGNATURE;\nabc\nENDSEC;\nEND-ISO-10303-21;\n");
    expect(() => indexStep(signed, LIMITS)).toThrow(expect.objectContaining({ reason: "unsupported_encoding" }));
  });

  it("refuses unclosed comments, strings, sections and files", () => {
    for (const broken of [
      file("#1=A('x'); /* never closed"),
      file("#1=A('never closed);"),
      file("#1=A('it's');"),
      "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('X'));\nENDSEC;\nDATA;\n#1=A(1);\n",
      "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('X'));\nENDSEC;\nDATA;\n#1=A(1);\nENDSEC;\n",
      "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('X'));\nENDSEC;\nEND-ISO-10303-21;\n",
      file("#1=A(1) #2=A(2);"),
      file("#1 A(1);"),
    ]) {
      expect(() => indexStep(broken, LIMITS), broken).toThrow(expect.objectContaining({ reason: "corrupt" }));
    }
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
