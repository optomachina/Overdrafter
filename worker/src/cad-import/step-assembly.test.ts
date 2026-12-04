import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildStepText, type BuildStepOptions, type StepProductSpec } from "../../test-support/stepBuilder.js";
import {
  analyzeStepAssembly,
  createStepExtractor,
  resolveStepReadLimits,
  DEFAULT_STEP_READ_LIMITS,
  type StepStructure,
} from "./step-assembly.js";
import { entityRefs, indexStep, parseStepEntity, refId } from "./step-part21.js";

const fixture = (name: string) => fs.readFileSync(path.resolve(__dirname, "fixtures", name));

function analyze(input: Uint8Array | string, limits?: Parameters<typeof analyzeStepAssembly>[1]): StepStructure {
  const result = analyzeStepAssembly(input, limits);
  if (result.status !== "ok") throw new Error(`expected ok, got ${result.reason}: ${result.message}`);
  return result.structure;
}

const build = (products: StepProductSpec[], extra: Partial<BuildStepOptions> = {}) => buildStepText({ products, ...extra });
const unit = (name: string, size: [number, number, number] = [10, 20, 30], extra: Partial<StepProductSpec> = {}): StepProductSpec => ({
  name,
  boxes: [{ size }],
  ...extra,
});
const bomOf = (structure: StepStructure) => Object.fromEntries(structure.bom.map((line) => [line.name, line.quantity]));

describe("analyzeStepAssembly on a CAD-written assembly", () => {
  it("groups per part, merges duplicate products and multiplies quantities through subassemblies", () => {
    const structure = analyze(fixture("frame-assembly.step"));
    expect(structure.kind).toBe("assembly");
    expect(structure.rootKeys).toHaveLength(1);
    expect(structure.parts).toHaveLength(6);
    expect(bomOf(structure)).toEqual({
      "PLATE, BASE": 1,
      "WHEEL, 80MM": 2,
      "AXLE, 10MM": 2,
      "WASHER, M10": 4,
      "SCREW, M5X12": 3,
      "BHCS M5x12": 1,
    });
    // Two wheel assemblies were written as separate products and are one subassembly here.
    expect(structure.assemblies.map((a) => [a.name, a.quantity])).toEqual([
      ["WHEEL ASSY", 2],
      ["FRAME ASSY", 1],
    ]);
    expect(structure.stats.mergedDuplicates).toBeGreaterThan(0);
    // The same geometry under a different name is only suggested.
    expect(structure.similarGeometry).toHaveLength(1);
    const names = structure.similarGeometry[0]!.partKeys.map((key) => structure.parts.find((p) => p.key === key)!.name);
    expect(names.sort()).toEqual(["BHCS M5x12", "SCREW, M5X12"]);
    expect(structure.warnings).toEqual([]);
  });

  it("keeps a multi-body product as one splittable part", () => {
    const structure = analyze(fixture("flat-multibody.step"));
    expect(structure.kind).toBe("multi_body_part");
    expect(structure.parts).toHaveLength(1);
    expect(structure.parts[0]!.bodies).toHaveLength(13);
    expect(structure.parts[0]!.splittable).toBe(true);
    expect(structure.bom).toHaveLength(1);
  });
});

describe("analyzeStepAssembly on built files", () => {
  it("counts a part used at several levels", () => {
    const structure = analyze(
      build([
        { name: "Top", children: ["Sub", "Sub", "Bolt"] },
        { name: "Sub", children: ["Bolt", "Bolt", "Bolt", "Plate"] },
        unit("Bolt", [5, 5, 20]),
        unit("Plate", [100, 50, 3]),
      ]),
    );
    expect(structure.kind).toBe("assembly");
    expect(bomOf(structure)).toEqual({ Bolt: 7, Plate: 2 });
    const sub = structure.assemblies.find((a) => a.name === "Sub")!;
    expect(sub.quantity).toBe(2);
    expect(sub.children.map((c) => [c.kind, c.quantity])).toEqual([
      ["part", 3],
      ["part", 1],
    ]);
    expect(structure.assemblies.find((a) => a.name === "Top")!.children.find((c) => c.kind === "assembly")!.quantity).toBe(2);
  });

  it("merges products with the same name and geometry, keeps same names with different geometry apart, only suggests the rest", () => {
    const structure = analyze(
      build([
        { name: "Top", children: ["b1", "b2", "b3", "m5"] },
        unit("Bolt", [5, 5, 20], { id: "b1" }),
        unit("Bolt", [5, 5, 20], { id: "b2" }),
        unit("Bolt", [5, 5, 40], { id: "b3" }),
        unit("M5 screw", [5, 5, 20], { id: "m5" }),
      ]),
    );
    expect(structure.parts.map((p) => [p.name, p.quantity, p.productDefinitionIds.length])).toEqual([
      ["Bolt", 2, 2],
      ["Bolt", 1, 1],
      ["M5 screw", 1, 1],
    ]);
    expect(structure.stats.mergedDuplicates).toBe(1);
    expect(structure.similarGeometry).toHaveLength(1);
    expect(structure.similarGeometry[0]!.partKeys).toHaveLength(2);
    const [merged, longer, screw] = structure.parts;
    expect(structure.similarGeometry[0]!.partKeys).toEqual([merged!.key, screw!.key]);
    expect(longer!.geometrySignature).not.toBe(merged!.geometrySignature);
  });

  it("merges subassemblies written once per instance", () => {
    const structure = analyze(
      build([
        { name: "Top", children: ["s1", "s2"] },
        { id: "s1", name: "Sub", children: ["bolt"] },
        { id: "s2", name: "Sub", children: ["bolt"] },
        unit("Bolt", [5, 5, 20], { id: "bolt" }),
      ]),
    );
    expect(structure.assemblies.filter((a) => a.name === "Sub")).toHaveLength(1);
    expect(structure.assemblies.find((a) => a.name === "Sub")!.quantity).toBe(2);
    expect(bomOf(structure)).toEqual({ Bolt: 2 });
  });

  it("does not take the geometry of a placed child for the parent, with or without placement entities", () => {
    for (const placements of [false, true]) {
      const structure = analyze(build([{ name: "Top", children: ["Bolt"] }, unit("Bolt")], { placements }));
      expect(structure.warnings).toEqual([]);
      expect(structure.parts).toHaveLength(1);
      expect(structure.assemblies[0]!.children).toHaveLength(1);
    }
  });

  it("follows geometry kept in a linked representation", () => {
    const structure = analyze(build([{ name: "Top", children: ["Bolt"] }, unit("Bolt", [5, 5, 5], { linkedGeometry: true })], { placements: true }));
    expect(structure.parts[0]!.bodies).toHaveLength(1);
    expect(structure.parts).toHaveLength(1);
  });

  it("lists an assembly's own bodies as a separate part and a product without geometry as a list-only row", () => {
    const structure = analyze(
      build([
        { name: "Top", children: ["Bolt", "Hardware"], boxes: [{ size: [1, 2, 3] }] },
        unit("Bolt"),
        { name: "Hardware" },
      ]),
    );
    expect(bomOf(structure)).toEqual({ Bolt: 1, Hardware: 1, "Top (loose bodies)": 1 });
    expect(structure.parts.find((p) => p.name === "Hardware")).toMatchObject({ bodies: [], geometrySignature: null });
    expect(structure.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("has no geometry"), expect.stringContaining("also holds its own bodies")]),
    );
  });

  it("reads a lone part, a multi-body part and several unrelated parts", () => {
    expect(analyze(build([unit("Plate")])).kind).toBe("single_part");
    const multi = analyze(build([{ name: "Brackets", boxes: [{ size: [1, 1, 1] }, { size: [2, 2, 2] }, { size: [1, 1, 1] }] }]));
    expect(multi.kind).toBe("multi_body_part");
    expect(multi.parts[0]).toMatchObject({ splittable: true });
    expect(multi.parts[0]!.bodies.map((b) => b.name)).toEqual(["Body1", "Body2", "Body3"]);
    const set = analyze(build([unit("A"), unit("B", [3, 3, 3])]));
    expect(set.kind).toBe("part_set");
    expect(set.rootKeys).toHaveLength(2);
  });

  it("copes with comments in the data section", () => {
    expect(analyze(build([unit("Plate")], { comment: "exported; by a tool #5=NOT('an entity')" })).parts).toHaveLength(1);
  });
});

describe("analyzeStepAssembly unsupported results", () => {
  const reason = (input: Uint8Array | string, limits?: Parameters<typeof analyzeStepAssembly>[1]) => {
    const result = analyzeStepAssembly(input, limits);
    return result.status === "ok" ? "ok" : result.reason;
  };

  it("says why for empty, foreign, structureless and damaged input", () => {
    expect(reason(new Uint8Array())).toBe("empty");
    expect(reason("not a step file")).toBe("not_step");
    expect(reason(new Uint8Array([0, 1, 2, 3]))).toBe("not_step");
    const pointOnly = (schemas: string) =>
      `ISO-10303-21;\nHEADER;\nFILE_SCHEMA((${schemas}));\nENDSEC;\nDATA;\n#1=CARTESIAN_POINT('',(0.,0.,0.));\nENDSEC;\nEND-ISO-10303-21;`;
    expect(reason(pointOnly("'AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'"))).toBe("no_product_structure");
    // The schema is checked first, and must be the whole declared name: one schema, no suffix.
    expect(reason("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=CARTESIAN_POINT('',(0.,0.,0.));\nENDSEC;\nEND-ISO-10303-21;")).toBe("unsupported_encoding");
    expect(reason(pointOnly("'AUTOMOTIVE_DESIGN-EXPERIMENTAL'"))).toBe("unsupported_encoding");
    expect(reason(pointOnly("'AUTOMOTIVE_DESIGN','VENDOR_SCHEMA'"))).toBe("unsupported_encoding");
    expect(reason(pointOnly("'CONFIG_CONTROL_DESIGN'"))).toBe("no_product_structure");
    expect(reason(build([unit("Plate")]).slice(0, 4000))).toBe("corrupt");
  });

  it("refuses an assembly that contains itself and an occurrence of a missing product", () => {
    expect(reason(build([{ name: "A", children: ["B"] }, { name: "B", children: ["A"] }]))).toBe("assembly_cycle");
    expect(reason(build([{ name: "A", children: ["A"] }, unit("Bolt")]))).toBe("assembly_cycle");
    const dangling = build([{ name: "Top", children: ["Bolt"] }, unit("Bolt")]).replace(/(NEXT_ASSEMBLY_USAGE_OCCURRENCE\([^;]*?,)#(\d+),\$\)/, "$1#99999,$)");
    expect(reason(dangling)).toBe("corrupt");
  });

  it("enforces its limits", () => {
    const text = build([{ name: "Top", children: ["Bolt", "Bolt"] }, unit("Bolt")]);
    expect(reason(text, { limits: { maxChars: 100 } })).toBe("too_large");
    expect(reason(text, { limits: { maxEntities: 10 } })).toBe("too_large");
    expect(reason(text, { limits: { maxProducts: 1 } })).toBe("limits_exceeded");
    expect(reason(text, { limits: { maxOccurrences: 1 } })).toBe("limits_exceeded");
    expect(reason(text, { limits: { maxBodies: 0 } })).toBe("limits_exceeded");
    expect(reason(text, { limits: { maxGeometryVisits: 5 } })).toBe("limits_exceeded");
    expect(reason(text, { limits: { maxParsedValues: 50 } })).toBe("limits_exceeded");
    expect(reason(text, { limits: { maxLinkSteps: 2 } })).toBe("limits_exceeded");
    const deep = build(
      [1, 2, 3, 4, 5].map((n) => (n < 5 ? { name: `L${n}`, children: [`L${n + 1}`] } : unit("L5"))),
    );
    expect(reason(deep, { limits: { maxDepth: 3 } })).toBe("limits_exceeded");
    expect(reason(deep)).toBe("ok");
  });

  it("applies the depth limit to a shared subassembly whichever path reaches it first", () => {
    // A uses S at depth 1; B reaches S through X at depth 2, so L sits at depth 3 on that path.
    const roots: StepProductSpec[] = [
      { name: "A", children: ["S"] },
      { name: "B", children: ["X"] },
    ];
    for (const order of [roots, [...roots].reverse()]) {
      const text = build([...order, { name: "X", children: ["S"] }, { name: "S", children: ["L"] }, unit("L")]);
      expect(reason(text, { limits: { maxDepth: 2 } })).toBe("limits_exceeded");
      expect(reason(text, { limits: { maxDepth: 3 } })).toBe("ok");
    }
  });

  it("refuses quantities that overflow", () => {
    const products: StepProductSpec[] = [];
    for (let level = 0; level < 12; level += 1) {
      products.push({ name: `L${level}`, children: Array.from({ length: 60 }, () => `L${level + 1}`) });
    }
    products.push(unit("Leaf"));
    products[11] = { name: "L11", children: Array.from({ length: 60 }, () => "Leaf") };
    expect(reason(build(products))).toBe("limits_exceeded");
  });

  it("uses defaults for undefined or invalid overrides", () => {
    expect(resolveStepReadLimits({ maxEntities: undefined, maxDepth: Number.NaN, maxBodies: 3 })).toEqual({
      ...DEFAULT_STEP_READ_LIMITS,
      maxBodies: 3,
    });
    expect(resolveStepReadLimits({ maxChars: 2e9 }).maxChars).toBe(500_000_000);
  });

  it("never throws on truncated or damaged copies of real files", () => {
    const original = fixture("frame-assembly.step");
    for (let cut = 0; cut < original.length; cut += Math.ceil(original.length / 60)) {
      expect(() => analyzeStepAssembly(original.subarray(0, cut))).not.toThrow();
    }
    const damaged = Buffer.from(original);
    for (let i = 0; i < 400; i += 1) damaged[(i * 7919) % damaged.length] = 0x23 + (i % 5);
    expect(() => analyzeStepAssembly(damaged)).not.toThrow();
  });
});

describe("analyzeStepAssembly identity, quantities and encodings", () => {
  const reason = (input: string) => {
    const result = analyzeStepAssembly(input);
    return result.status === "ok" ? "ok" : result.reason;
  };

  it("does not merge the same name and numbers in different units", () => {
    const structure = analyze(
      build([
        { name: "Top", children: ["a", "b"] },
        unit("Bracket", [5, 5, 20], { id: "a" }),
        unit("Bracket", [5, 5, 20], { id: "b", lengthPrefix: ".CENTI." }),
      ]),
    );
    expect(structure.parts).toHaveLength(2);
    expect(structure.stats.mergedDuplicates).toBe(0);
  });

  it("keeps list-only products apart unless the part number matches", () => {
    const structure = analyze(
      build([
        { name: "Top", children: ["a", "b", "c"] },
        { id: "a", name: "Screw", partNumber: "PN-1" },
        { id: "b", name: "Screw", partNumber: "PN-2" },
        { id: "c", name: "Screw", partNumber: "PN-1" },
      ]),
    );
    expect(structure.parts.map((p) => [p.partNumber, p.quantity])).toEqual([
      ["PN-1", 2],
      ["PN-2", 1],
    ]);
  });

  it("counts every equal top-level product, and a subassembly that is both top level and nested", () => {
    const set = analyze(build([unit("Plate", [5, 5, 5], { id: "a" }), unit("Plate", [5, 5, 5], { id: "b" })]));
    expect(set.kind).toBe("part_set");
    expect(set.bom).toMatchObject([{ name: "Plate", quantity: 2 }]);
    const mixed = analyze(
      build([
        { id: "s1", name: "Sub", children: ["bolt"] },
        { name: "Top", children: ["s2", "s2"] },
        { id: "s2", name: "Sub", children: ["bolt"] },
        unit("Bolt", [5, 5, 20], { id: "bolt" }),
      ]),
    );
    expect(mixed.assemblies.find((a) => a.name === "Sub")!.quantity).toBe(3);
    expect(bomOf(mixed)).toEqual({ Bolt: 3 });
  });

  it("propagates quantities once per link: a deeply shared DAG is fast and overflow is refused", () => {
    const layers = (count: number) => {
      const products: StepProductSpec[] = [];
      for (let level = 0; level < count; level += 1) {
        const next = level + 1 < count ? `L${level + 1}` : "Leaf";
        products.push({ name: `L${level}`, children: [next, next] });
      }
      products.push(unit("Leaf"));
      return build(products);
    };
    const started = Date.now();
    expect(bomOf(analyze(layers(40)))).toEqual({ Leaf: 2 ** 40 });
    expect(reason(layers(60))).toBe("limits_exceeded");
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("follows a chain of linked representations", () => {
    const structure = analyze(build([{ name: "Top", children: ["Bolt"] }, unit("Bolt", [5, 5, 5], { chainedGeometry: true })]));
    expect(structure.parts[0]!.bodies).toHaveLength(1);
  });

  it("refuses encodings it would silently under-read", () => {
    expect(reason(build([{ name: "Part", boxes: [{ size: [1, 2, 3] }], mappedItem: true }]))).toBe("unsupported_encoding");
    const quantified = build([{ name: "Top", children: ["Bolt"] }, unit("Bolt")]).replace(
      "ENDSEC;\nEND-ISO",
      "#99999=QUANTIFIED_ASSEMBLY_COMPONENT_USAGE('1','x','',#1,#2,$,#3);\nENDSEC;\nEND-ISO",
    );
    expect(reason(quantified)).toBe("unsupported_encoding");
  });

  it("refuses geometry written as a complex entity instead of leaving it out", () => {
    const source = build([unit("Plate")]);
    const solid = /#(\d+)=MANIFOLD_SOLID_BREP\(([^;]*)\);/.exec(source)!;
    const complex = source.replace(solid[0], `#${solid[1]}=(BREP_WITH_VOIDS() MANIFOLD_SOLID_BREP(${solid[2]}));`);
    expect(reason(complex)).toBe("unsupported_encoding");
    const mapped = source.replace(solid[0], `#${solid[1]}=(MAPPED_ITEM('',#1,#1) REPRESENTATION_ITEM(''));`);
    expect(reason(mapped)).toBe("unsupported_encoding");
  });

  it("refuses geometry kinds it does not carry and assembly links it does not read", () => {
    const source = build([unit("Plate")]);
    const withSet = source.replace("ENDSEC;\nEND-ISO", "#99998=GEOMETRIC_SET('',(#1));\nENDSEC;\nEND-ISO").replace(/(ADVANCED_BREP_SHAPE_REPRESENTATION\('',\(#\d+,)/, "$1#99998,");
    expect(withSet).not.toBe(source);
    expect(reason(withSet)).toBe("unsupported_encoding");
    const promissory = build([{ name: "Top", children: ["Bolt"] }, unit("Bolt")]).replace(
      "ENDSEC;\nEND-ISO",
      "#99997=PROMISSORY_USAGE_OCCURRENCE('1','x','',#1,#2,$);\nENDSEC;\nEND-ISO",
    );
    expect(reason(promissory)).toBe("unsupported_encoding");
  });

  it("refuses complex unread geometry and bodies with a missing reference", () => {
    const source = build([unit("Plate")]);
    const withComplexSet = source
      .replace("ENDSEC;\nEND-ISO", "#99996=(GEOMETRIC_SET() REPRESENTATION_ITEM(''));\nENDSEC;\nEND-ISO")
      .replace(/(ADVANCED_BREP_SHAPE_REPRESENTATION\('',\(#\d+,)/, "$1#99996,");
    expect(reason(withComplexSet)).toBe("unsupported_encoding");
    const broken = source.replace(/(PLANE\('',)#(\d+)\)/, "$1#88888)");
    expect(broken).not.toBe(source);
    expect(reason(broken)).toBe("corrupt");
    const missingItem = source.replace(/(ADVANCED_BREP_SHAPE_REPRESENTATION\('',\(#\d+,)/, "$1#77777,");
    expect(reason(missingItem)).toBe("corrupt");
  });

  it("refuses solid and other item types it does not recognise instead of leaving them out", () => {
    const source = build([unit("Plate")]);
    const inject = (entity: string) =>
      source
        .replace("ENDSEC;\nEND-ISO", `#99995=${entity};\nENDSEC;\nEND-ISO`)
        .replace(/(ADVANCED_BREP_SHAPE_REPRESENTATION\('',\(#\d+,)/, "$1#99995,");
    expect(inject("CSG_SOLID('',#1)")).not.toBe(source);
    expect(reason(inject("CSG_SOLID('',#1)"))).toBe("unsupported_encoding");
    expect(reason(inject("EXTRUDED_AREA_SOLID('',#1,#1,#1,10.)"))).toBe("unsupported_encoding");
    expect(reason(inject("SOLID_REPLICA('',#1,#1)"))).toBe("unsupported_encoding");
    expect(reason(inject("(CSG_SOLID('',#1) GEOMETRIC_REPRESENTATION_ITEM() REPRESENTATION_ITEM(''))"))).toBe("unsupported_encoding");
    // Placements beside the bodies are not geometry and stay accepted.
    expect(reason(inject("CARTESIAN_POINT('',(0.,0.,0.))"))).toBe("ok");
    expect(reason(inject("(CARTESIAN_POINT((0.,0.,0.)) GEOMETRIC_REPRESENTATION_ITEM() POINT() REPRESENTATION_ITEM(''))"))).toBe("ok");
  });

  it("treats a shape representation that is not in the file as corrupt", () => {
    const source = build([unit("Plate")]);
    const missingRep = source.replace(/(SHAPE_DEFINITION_REPRESENTATION\(#\d+,)#\d+\)/, "$1#66666)");
    expect(missingRep).not.toBe(source);
    expect(reason(missingRep)).toBe("corrupt");
  });

  describe("representations reached by links, relationships with transformations and several DATA sections", () => {
    const linked = () => build([unit("Plate", [5, 5, 5], { linkedGeometry: true })]);
    /** Adds an entity as a representation linked from the product's own representation. */
    const withLinked = (source: string, entity: string) => {
      const link = /SHAPE_REPRESENTATION_RELATIONSHIP\('','',#(\d+),#\d+\)/.exec(source);
      expect(link).not.toBeNull();
      const out = source.replace(
        "ENDSEC;\nEND-ISO",
        `#99980=${entity};\n#99981=SHAPE_REPRESENTATION_RELATIONSHIP('','',#${link![1]},#99980);\nENDSEC;\nEND-ISO`,
      );
      expect(out).not.toBe(source);
      return out;
    };

    it("reads the items of a linked generic REPRESENTATION and refuses geometry it does not carry", () => {
      expect(reason(linked())).toBe("ok");
      expect(reason(withLinked(linked(), "REPRESENTATION('',(#9),#1)"))).toBe("ok");
      expect(reason(withLinked(linked(), "REPRESENTATION('',(#99979),#1)").replace("ENDSEC;\nEND-ISO", "#99979=CSG_SOLID('',#1);\nENDSEC;\nEND-ISO"))).toBe("unsupported_encoding");
      expect(reason(withLinked(linked(), "REPRESENTATION('',(#99979),#1)").replace("ENDSEC;\nEND-ISO", "#99979=GEOMETRIC_SET('',(#1));\nENDSEC;\nEND-ISO"))).toBe("unsupported_encoding");
      expect(reason(withLinked(linked(), "REPRESENTATION('',(#99979),#1)").replace("ENDSEC;\nEND-ISO", "#99979=VALUE_REPRESENTATION_ITEM('x',LENGTH_MEASURE(1.));\nENDSEC;\nEND-ISO"))).toBe("ok");
    });

    it("refuses linked entities that are malformed, of an unknown kind or missing", () => {
      expect(reason(withLinked(linked(), "REPRESENTATION('')"))).toBe("unsupported_encoding");
      expect(reason(withLinked(linked(), "PRODUCT('a','b','',(#1))"))).toBe("unsupported_encoding");
      expect(reason(withLinked(linked(), "SHAPE_REPRESENTATION_WITH_PARAMETERS('',(#9),#1)"))).toBe("unsupported_encoding");
      // A complex representation is judged by every part, not read as a plain REPRESENTATION.
      expect(reason(withLinked(linked(), "(REPRESENTATION('',(#9),#1) SHAPE_REPRESENTATION_WITH_PARAMETERS())"))).toBe("unsupported_encoding");
      expect(reason(withLinked(linked(), "(REPRESENTATION('',(#9),#1) SHAPE_REPRESENTATION())"))).toBe("ok");
      const missing = linked().replace(/(SHAPE_REPRESENTATION_RELATIONSHIP\('','',#\d+,)#\d+\)/, "$1#66666)");
      expect(reason(missing)).toBe("corrupt");
      expect(reason(withLinked(linked(), "DRAUGHTING_MODEL('',(#9),#1)"))).toBe("ok");
    });

    it("refuses a relationship that carries a transformation unless it places a definition", () => {
      const source = linked();
      const withTransform = (relationship: string) =>
        source.replace("ENDSEC;\nEND-ISO", `#99970=ITEM_DEFINED_TRANSFORMATION('','',#1,#1);\n#99971=${relationship};\nENDSEC;\nEND-ISO`);
      const link = /SHAPE_REPRESENTATION_RELATIONSHIP\('','',#(\d+),#(\d+)\)/.exec(source)!;
      const complex = `(REPRESENTATION_RELATIONSHIP('','',#${link[1]},#${link[2]}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#99970) SHAPE_REPRESENTATION_RELATIONSHIP())`;
      expect(reason(withTransform(complex))).toBe("unsupported_encoding");
      const simple = `REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION('','',#${link[1]},#${link[2]},#99970)`;
      expect(reason(withTransform(simple))).toBe("unsupported_encoding");
      // Assemblies that place children through a context-dependent representation still read.
      expect(reason(build([{ name: "Top", children: ["Bolt"] }, unit("Bolt")], { placements: true }))).toBe("ok");
    });

    it("refuses a file with a second DATA section instead of reading only the first", () => {
      const source = build([unit("Plate")]);
      const second = build([unit("Other")]);
      const body = /DATA;([\s\S]*)ENDSEC;\s*END-ISO[^;]*;/.exec(second)![1]!.replace(/#(\d+)/g, (_m, n: string) => `#${Number(n) + 5000}`);
      const two = source.replace(/END-ISO[^;]*;\s*$/, `DATA;${body}ENDSEC;\nEND-ISO-10303-21;\n`);
      expect(two).not.toBe(source);
      expect(reason(two)).toBe("unsupported_encoding");
      expect(reason(source.replace("DATA;", "ANCHOR;\nENDSEC;\nDATA;"))).toBe("ok");
      // Edition 3 puts ANCHOR and REFERENCE before DATA; one after it is out of order.
      expect(reason(`${source.replace(/END-ISO[^;]*;\s*$/, "")}ANCHOR;\nENDSEC;\nEND-ISO-10303-21;\n`)).toBe("corrupt");
      expect(reason(source)).toBe("ok");
    });
  });

  it("reads products, formations and shapes written as complex entities", () => {
    const text = build([unit("Plate", [1, 2, 3], { partNumber: "PN-7" })]).replace(
      /#(\d+)=(PRODUCT|PRODUCT_DEFINITION_FORMATION|PRODUCT_DEFINITION|PRODUCT_DEFINITION_SHAPE|SHAPE_DEFINITION_REPRESENTATION)\(([^;]*)\);/g,
      "#$1=($2($3) REPRESENTATION_ITEM(''));",
    );
    expect(analyze(text).parts[0]).toMatchObject({ name: "Plate", partNumber: "PN-7" });
    expect(analyze(text).parts[0]!.bodies).toHaveLength(1);
  });

  it("reads shape links written with their inherited arguments in the supertype part", () => {
    const plain = build([unit("Plate", [1, 2, 3])]);
    const text = plain
      .replace(/#(\d+)=PRODUCT_DEFINITION_SHAPE\(([^;]*)\);/g, "#$1=(PRODUCT_DEFINITION_SHAPE() PROPERTY_DEFINITION($2));")
      .replace(/#(\d+)=SHAPE_DEFINITION_REPRESENTATION\(([^;]*)\);/g, "#$1=(PROPERTY_DEFINITION_REPRESENTATION($2) SHAPE_DEFINITION_REPRESENTATION());");
    expect(text).not.toBe(plain);
    expect(analyze(text).parts[0]!.bodies).toHaveLength(1);
    expect(analyze(text).parts[0]!.geometrySignature).toBe(analyze(plain).parts[0]!.geometrySignature);
  });

  it("refuses a product's shape link that names no representation", () => {
    const plain = build([unit("Plate")]);
    const broken = plain.replace(/(SHAPE_DEFINITION_REPRESENTATION\(#\d+,)#\d+\)/, "$1$)");
    expect(broken).not.toBe(plain);
    expect(reason(broken)).toBe("corrupt");
  });

  it("never merges products whose names were cut at the reader's length", () => {
    const long = "n".repeat(1100);
    const structure = analyze(build([{ name: "Top", children: [`${long}A`, `${long}B`] }, unit(`${long}A`), unit(`${long}B`)]));
    expect(structure.parts).toHaveLength(2);
    // The same short name and geometry still merge.
    expect(analyze(build([{ name: "Top", children: ["Bolt-1", "Bolt-2"] }, unit("Bolt", undefined, { id: "Bolt-1" }), unit("Bolt", undefined, { id: "Bolt-2" })])).parts).toHaveLength(1);
  });

  it("reads occurrences written as complex entities", () => {
    const text = build([{ name: "Top", children: ["Bolt", "Bolt"] }, unit("Bolt")]).replace(
      /#(\d+)=NEXT_ASSEMBLY_USAGE_OCCURRENCE\(([^;]*)\);/g,
      "#$1=(ASSEMBLY_COMPONENT_USAGE() NEXT_ASSEMBLY_USAGE_OCCURRENCE() PRODUCT_DEFINITION_RELATIONSHIP($2));",
    );
    expect(bomOf(analyze(text))).toEqual({ Bolt: 2 });
  });

  it("ignores comments inside entities when hashing and extracting", () => {
    const source = build([unit("Plate")]);
    const withComment = source.replace("CARTESIAN_POINT('',(", "CARTESIAN_POINT('',/* #99999 it's */(");
    expect(withComment).not.toBe(source);
    const plain = analyze(source).parts[0]!;
    const commented = analyze(withComment).parts[0]!;
    expect(commented.geometrySignature).toBe(plain.geometrySignature);
    expect(analyze(createStepExtractor(withComment, { timestamp: "2026-01-01T00:00:00" }).partToStep(commented).step).parts[0]!.geometrySignature).toBe(plain.geometrySignature);
  });

  it("bounds the characters scanned while hashing geometry", () => {
    const text = build([{ name: "Top", children: ["Bolt"] }, unit("Bolt")]);
    expect(reason2(text, { maxGeometryChars: 200 })).toBe("limits_exceeded");
  });
});

const reason2 = (input: string, limits: Parameters<typeof analyzeStepAssembly>[1] extends infer O ? (O extends { limits?: infer L } ? L : never) : never) => {
  const result = analyzeStepAssembly(input, { limits });
  return result.status === "ok" ? "ok" : result.reason;
};

describe("createStepExtractor", () => {
  const timestamp = "2026-01-01T00:00:00";

  it("writes each part as a standalone file whose geometry hashes the same as in the source", () => {
    const source = fixture("frame-assembly.step");
    const structure = analyze(source);
    const extractor = createStepExtractor(source, { timestamp });
    for (const part of structure.parts) {
      const extracted = extractor.partToStep(part);
      const again = analyze(extracted.step);
      expect(again.kind).toBe("single_part");
      expect(again.parts[0]!.geometrySignature).toBe(part.geometrySignature);
      expect(again.parts[0]!.name).toBe(part.name);
      expect(again.parts[0]!.partNumber).toBe(part.partNumber);
      expect(extracted.bodyCount).toBe(part.bodies.length);
    }
  });

  it("splits a multi-body part into one file per body", () => {
    const source = fixture("flat-multibody.step");
    const part = analyze(source).parts[0]!;
    const extractor = createStepExtractor(source, { timestamp });
    const signatures = part.bodies.map((_body, i) => {
      const again = analyze(extractor.bodyToStep(part, i).step);
      expect(again.parts[0]!.bodies).toHaveLength(1);
      return again.parts[0]!.bodies[0]!.signature;
    });
    expect(signatures).toEqual(part.bodies.map((body) => body.signature));
    const whole = analyze(extractor.partToStep(part).step);
    expect(whole.kind).toBe("multi_body_part");
    expect(whole.parts[0]!.geometrySignature).toBe(part.geometrySignature);
    expect(() => extractor.bodyToStep(part, 99)).toThrow();
  });

  it("is deterministic and keeps names with quotes and non-ASCII characters valid", () => {
    const source = build([{ name: "O'Brien \u00e9 bra\\cket", partNumber: "PN;1", boxes: [{ size: [1, 2, 3] }] }]);
    const part = analyze(source).parts[0]!;
    const extractor = createStepExtractor(source, { timestamp });
    const first = extractor.partToStep(part).step;
    expect(extractor.partToStep(part).step).toBe(first);
    const again = analyze(first).parts[0]!;
    expect(again.name).toBe("O'Brien é bra\\cket");
    expect(again.partNumber).toBe("PN;1");
  });

  it("cannot extract a part that has no geometry, and honors the entity limit", () => {
    const source = build([{ name: "Top", children: ["Hardware"] }, { name: "Hardware" }, unit("Bolt")]);
    const structure = analyze(source);
    const extractor = createStepExtractor(source, { timestamp });
    expect(() => extractor.partToStep(structure.parts.find((p) => p.name === "Hardware")!)).toThrow();
    const small = createStepExtractor(source, { timestamp, limits: { maxExtractEntities: 5 } });
    expect(() => small.partToStep(structure.parts.find((p) => p.name === "Bolt")!)).toThrow();
  });
});

describe("standalone output is a valid B-rep file", () => {
  const timestamp = "2026-01-01T00:00:00";
  const BREP_TYPES = ["ADVANCED_BREP_SHAPE_REPRESENTATION", "FACETED_BREP_SHAPE_REPRESENTATION", "MANIFOLD_SURFACE_SHAPE_REPRESENTATION"];
  const BIG = { maxChars: 50_000_000, maxEntities: 1_000_000 };

  /** Checks the written file: one DATA section, every reference resolves, the SDR uses #10, #10 is a B-rep type. */
  const representationTypeOf = (step: string) => {
    const index = indexStep(step, BIG);
    for (const id of index.order) {
      for (const target of entityRefs(index, index.entities.get(id)!)) expect(index.entities.has(target), `#${id} -> #${target}`).toBe(true);
    }
    const sdr = parseStepEntity(index, index.entities.get(9)!);
    expect(index.entities.get(9)!.type).toBe("SHAPE_DEFINITION_REPRESENTATION");
    expect(refId(sdr.args[1])).toBe(10);
    const type = index.entities.get(10)!.type;
    expect(BREP_TYPES).toContain(type);
    return type;
  };

  const extractAll = (source: string | Buffer) => {
    const structure = analyze(source);
    const extractor = createStepExtractor(source, { timestamp });
    return structure.parts.map((part) => {
      const extracted = extractor.partToStep(part);
      const type = representationTypeOf(extracted.step);
      const again = analyze(extracted.step);
      expect(again.parts[0]!.geometrySignature).toBe(part.geometrySignature);
      part.bodies.forEach((_body, i) => representationTypeOf(extractor.bodyToStep(part, i).step));
      return type;
    });
  };

  it("writes an advanced B-rep representation for the fixtures and built files", () => {
    for (const source of [fixture("frame-assembly.step"), fixture("flat-multibody.step"), build([unit("Plate")]), build([unit("Plate", [5, 5, 5], { linkedGeometry: true })])]) {
      expect(new Set(extractAll(source))).toEqual(new Set(["ADVANCED_BREP_SHAPE_REPRESENTATION"]));
    }
  });

  it("never copies a generic REPRESENTATION that held the bodies in the source", () => {
    const linked = build([unit("Plate", [5, 5, 5], { linkedGeometry: true })]);
    for (const generic of ["REPRESENTATION", "DEFINITIONAL_REPRESENTATION", "SHAPE_REPRESENTATION"]) {
      const source = linked.replace("ADVANCED_BREP_SHAPE_REPRESENTATION(", `${generic}(`);
      expect(source).not.toBe(linked);
      expect(extractAll(source)).toEqual(["ADVANCED_BREP_SHAPE_REPRESENTATION"]);
    }
  });

  it("picks the faceted and surface representations from the bodies", () => {
    const plate = build([unit("Plate")]);
    const faceted = build([{ name: "Plate", boxes: [{ size: [10, 20, 30], faceted: true }] }]);
    expect(extractAll(faceted)).toEqual(["FACETED_BREP_SHAPE_REPRESENTATION"]);
    const surface = plate.replace(/MANIFOLD_SOLID_BREP\(('[^']*'),#(\d+)\)/, "SHELL_BASED_SURFACE_MODEL($1,(#$2))");
    expect(surface).not.toBe(plate);
    expect(extractAll(surface)).toEqual(["MANIFOLD_SURFACE_SHAPE_REPRESENTATION"]);
    // AP214 bounds manifold-surface faces with edge or vertex loops only, so poly loops there are refused.
    const facetedSurface = faceted.replace(/FACETED_BREP\(('[^']*'),#(\d+)\)/, "SHELL_BASED_SURFACE_MODEL($1,(#$2))");
    expect(facetedSurface).not.toBe(faceted);
    expect(analyzeStepAssembly(facetedSurface)).toMatchObject({ status: "unsupported", reason: "unsupported_encoding" });
    const part = analyze(faceted).parts[0]!;
    expect(() => createStepExtractor(facetedSurface, { timestamp }).partToStep(part)).toThrow(expect.objectContaining({ reason: "unsupported_encoding" }));
  });

  it("validates faces, shells and loops against the chosen type and refuses a mismatch", () => {
    const timestampOnly = { timestamp };
    const plate = build([unit("Plate")]);
    const faceted = build([{ name: "Plate", boxes: [{ size: [10, 20, 30], faceted: true }] }]);
    // Analysis refuses what extraction cannot write; extraction refuses it too, given the part found in the
    // unmodified source (the edits keep entity numbers).
    const refusal = (source: string, original: string = plate) => {
      expect(analyzeStepAssembly(source)).toMatchObject({ status: "unsupported", reason: "unsupported_encoding" });
      const part = analyze(original).parts[0]!;
      const extractor = createStepExtractor(source, timestampOnly);
      expect(() => extractor.partToStep(part)).toThrow(expect.objectContaining({ reason: "unsupported_encoding" }));
      expect(() => extractor.bodyToStep(part, 0)).toThrow(expect.objectContaining({ reason: "unsupported_encoding" }));
    };
    // A faceted body type over advanced faces and edge loops.
    refusal(plate.replace("MANIFOLD_SOLID_BREP(", "FACETED_BREP("));
    // An advanced body over faceted faces and poly loops.
    refusal(faceted.replace("FACETED_BREP(", "MANIFOLD_SOLID_BREP("), faceted);
    // One ORIENTED_FACE in an advanced shell (it wraps an ADVANCED_FACE but is not one).
    const shell = /#(\d+)=CLOSED_SHELL\('',\(#(\d+),/.exec(plate)!;
    const oriented = plate
      .replace(`#${shell[1]}=CLOSED_SHELL('',(#${shell[2]},`, `#${shell[1]}=CLOSED_SHELL('',(#99990,`)
      .replace("ENDSEC;\nEND-ISO", `#99990=ORIENTED_FACE('',#${shell[2]},.F.);\nENDSEC;\nEND-ISO`);
    expect(oriented).not.toBe(plate);
    refusal(oriented);
    // An open shell under a solid, and a subface in a surface model.
    refusal(plate.replace("CLOSED_SHELL(", "OPEN_SHELL("));
    const surface = plate.replace(/MANIFOLD_SOLID_BREP\(('[^']*'),#(\d+)\)/, "SHELL_BASED_SURFACE_MODEL($1,(#$2))");
    refusal(surface.replace("ADVANCED_FACE(", "SUBFACE("));
    // A complex face is classified by its most specific part. This is the external mapping: FACE carries the
    // bounds, FACE_SURFACE the surface and sense, REPRESENTATION_ITEM the name, and the other supertypes are empty.
    const complexFace = plate.replace(
      /#(\d+)=ADVANCED_FACE\(('[^']*'),(\([^)]*\)),(#\d+),(\.[TF]\.)\);/,
      "#$1=(ADVANCED_FACE() FACE($3) FACE_SURFACE($4,$5) GEOMETRIC_REPRESENTATION_ITEM() REPRESENTATION_ITEM($2) TOPOLOGICAL_REPRESENTATION_ITEM());",
    );
    expect(complexFace).not.toBe(plate);
    const complexPart = analyze(complexFace).parts[0]!;
    const written = createStepExtractor(complexFace, timestampOnly).partToStep(complexPart).step;
    expect(written).toMatch(/=\(ADVANCED_FACE\(\) FACE\(\(#\d+\)\) FACE_SURFACE\(#\d+,\.T\.\) /);
    expect(analyze(written).parts[0]!.geometrySignature).toBe(complexPart.geometrySignature);
    // An externally mapped EDGE_LOOP carries a PATH part (its supertype): accepted. PATH alone is not.
    const complexLoop = plate.replace(
      /#(\d+)=EDGE_LOOP\(('[^']*'),(\([^)]*\))\);/g,
      "#$1=(EDGE_LOOP() LOOP() PATH($3) REPRESENTATION_ITEM($2) TOPOLOGICAL_REPRESENTATION_ITEM());",
    );
    expect(complexLoop).not.toBe(plate);
    expect(() => createStepExtractor(complexLoop, timestampOnly).partToStep(analyze(complexLoop).parts[0]!)).not.toThrow();
    refusal(plate.replace(/#(\d+)=EDGE_LOOP\(('[^']*'),(\([^)]*\))\);/, "#$1=PATH($2,$3);"));
    // A body using an edition-3 @ value, whose definition sits in the skipped REFERENCE section.
    const withValue = plate
      .replace("DATA;", "REFERENCE;\n@90000 = <#x>;\nENDSEC;\nDATA;")
      .replace(/CARTESIAN_POINT\('',\(([^,()]+),/g, "CARTESIAN_POINT('',(@90000,");
    expect(withValue).toContain("(@90000,");
    refusal(withValue);
  });

  it("counts the product structure against the entities-per-file limit", () => {
    const source = build([unit("Plate")]);
    const part = analyze(source).parts[0]!;
    const full = createStepExtractor(source, { timestamp }).partToStep(part).step;
    const written = (full.match(/^#\d+=/gm) ?? []).length;
    expect(() => createStepExtractor(source, { timestamp, limits: { maxExtractEntities: written } }).partToStep(part)).not.toThrow();
    expect(() => createStepExtractor(source, { timestamp, limits: { maxExtractEntities: written - 1 } }).partToStep(part)).toThrow(
      expect.objectContaining({ reason: "limits_exceeded" }),
    );
  });

  it("refuses bodies no B-rep representation can hold together instead of writing an invalid file", () => {
    const plate = build([unit("Plate")]);
    const faceSurface = plate.replace(/ADVANCED_FACE\(/g, "FACE_SURFACE(");
    expect(analyzeStepAssembly(faceSurface)).toMatchObject({ status: "unsupported", reason: "unsupported_encoding" });
    const part = analyze(plate).parts[0]!;
    expect(() => createStepExtractor(faceSurface, { timestamp }).partToStep(part)).toThrow(expect.objectContaining({ reason: "unsupported_encoding" }));
    const two = build([{ name: "Plate", boxes: [{ size: [1, 2, 3] }, { size: [4, 5, 6] }] }]);
    const mixed = two.replace(/MANIFOLD_SOLID_BREP\(('[^']*'),#(\d+)\)/, "SHELL_BASED_SURFACE_MODEL($1,(#$2))");
    expect(mixed).not.toBe(two);
    // Analysis refuses a part whose bodies need different representation types (the caller keeps the file whole).
    expect(analyzeStepAssembly(mixed)).toMatchObject({ status: "unsupported", reason: "unsupported_encoding" });
    // The extractor still writes each body on its own.
    const mixedPart = analyze(two).parts[0]!;
    expect(mixedPart.bodies).toHaveLength(2);
    const extractor = createStepExtractor(mixed, { timestamp });
    expect(() => extractor.partToStep(mixedPart)).toThrow(expect.objectContaining({ reason: "unsupported_encoding" }));
    expect(mixedPart.bodies.map((_b, i) => representationTypeOf(extractor.bodyToStep(mixedPart, i).step)).sort()).toEqual([
      "ADVANCED_BREP_SHAPE_REPRESENTATION",
      "MANIFOLD_SURFACE_SHAPE_REPRESENTATION",
    ]);
  });
});

describe("analyzeStepAssembly reads sections from tokens", () => {
  it("is not fooled by a fake DATA section in a header comment or section keywords inside names", () => {
    const source = build([{ name: "Top", children: ["Bolt ENDSEC; it's", "Bolt ENDSEC; it's"] }, unit("Bolt ENDSEC; it's")]);
    const fake = "/* ENDSEC;\nDATA;\n#1=PRODUCT('Fake','Fake','',(#2));\nENDSEC;\nEND-ISO-10303-21; */\n";
    const tricky = source.replace("ENDSEC;\nEND-ISO", `/* ENDSEC; END-ISO-10303-21; */\nENDSEC;\nEND-ISO`).replace("HEADER;\n", `HEADER;\n${fake}`);
    expect(tricky).not.toBe(source);
    const structure = analyze(tricky);
    expect(bomOf(structure)).toEqual({ "Bolt ENDSEC; it's": 2 });
    const extracted = createStepExtractor(tricky, { timestamp: "2026-01-01T00:00:00" }).partToStep(structure.parts[0]!);
    expect(analyze(extracted.step).parts[0]!.name).toBe("Bolt ENDSEC; it's");
  });
});

describe("analysis checks what extraction writes, bounded by references", () => {
  const timestamp = "2026-01-01T00:00:00";
  const plate = build([unit("Plate")]);
  const faceted = build([{ name: "Plate", boxes: [{ size: [10, 20, 30], faceted: true }] }]);

  it("records the representation type of every body", () => {
    expect(analyze(plate).parts[0]!.bodies.map((body) => body.representationType)).toEqual(["ADVANCED_BREP_SHAPE_REPRESENTATION"]);
    expect(analyze(faceted).parts[0]!.bodies.map((body) => body.representationType)).toEqual(["FACETED_BREP_SHAPE_REPRESENTATION"]);
  });

  it("refuses a faceted B-rep whose face lies on a surface that is not a plane", () => {
    const plane = /#(\d+)=PLANE\('',#(\d+)\);/.exec(faceted)!;
    const curved = faceted.replace(plane[0], `#${plane[1]}=CYLINDRICAL_SURFACE('',#${plane[2]},5.);`);
    expect(curved).not.toBe(faceted);
    const result = analyzeStepAssembly(curved);
    expect(result).toMatchObject({ status: "unsupported", reason: "unsupported_encoding" });
    expect(result.status === "unsupported" && result.message).toContain("not a plane");
    const part = analyze(faceted).parts[0]!;
    const extractor = createStepExtractor(curved, { timestamp });
    expect(() => extractor.partToStep(part)).toThrow(expect.objectContaining({ reason: "unsupported_encoding" }));
    expect(() => extractor.bodyToStep(part, 0)).toThrow(expect.objectContaining({ reason: "unsupported_encoding" }));
    // A face pointing at no surface at all is refused the same way.
    const missing = faceted.replace(/FACE_SURFACE\('',\((#\d+)\),#\d+,/, "FACE_SURFACE('',($1),$,");
    expect(missing).not.toBe(faceted);
    expect(analyzeStepAssembly(missing)).toMatchObject({ status: "unsupported" });
  });

  it("charges every reference before queueing it, so a repeated reference cannot exhaust memory", () => {
    const unit = /GLOBAL_UNIT_ASSIGNED_CONTEXT\(\((#\d+),/.exec(plate)!;
    const repeated = plate.replace(unit[0], `GLOBAL_UNIT_ASSIGNED_CONTEXT((${`${unit[1]},`.repeat(300_000)}`);
    expect(repeated.length).toBeGreaterThan(1_000_000);
    expect(analyzeStepAssembly(repeated, { limits: { maxReferences: 100_000 } })).toMatchObject({
      status: "unsupported",
      reason: "limits_exceeded",
    });
    const part = analyze(plate).parts[0]!;
    expect(() => createStepExtractor(repeated, { limits: { maxReferences: 100_000 } }).partToStep(part)).toThrow(
      expect.objectContaining({ reason: "limits_exceeded" }),
    );
    // Within the budget the repeats are queued once and the file still reads.
    expect(analyzeStepAssembly(repeated).status).toBe("ok");
  });

  it("caps the entities one body reaches", () => {
    expect(analyzeStepAssembly(plate, { limits: { maxClosureEntities: 20 } })).toMatchObject({ status: "unsupported", reason: "limits_exceeded" });
    const part = analyze(plate).parts[0]!;
    expect(() => createStepExtractor(plate, { limits: { maxClosureEntities: 20 } }).partToStep(part)).toThrow(
      expect.objectContaining({ reason: "limits_exceeded" }),
    );
  });

  it("reads AP203, AP214 and AP242 sources, writes AP214 throughout, and refuses other schemas", () => {
    const schemaOf = (step: string) => /FILE_SCHEMA\(\('([^']*)'/.exec(step)![1];
    for (const schema of ["CONFIG_CONTROL_DESIGN", "AUTOMOTIVE_DESIGN", "AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }"]) {
      const source = plate.replace(/FILE_SCHEMA\(\('[^']*'\)\);/, `FILE_SCHEMA(('${schema}'));`);
      const part = analyze(source).parts[0]!;
      const out = createStepExtractor(source, { timestamp }).partToStep(part).step;
      expect(schemaOf(out)).toBe("AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }");
      expect(out).toContain("APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1)");
    }
    const other = plate.replace(/FILE_SCHEMA\(\('[^']*'\)\);/, "FILE_SCHEMA(('STRUCTURAL_FRAME_SCHEMA'));");
    expect(analyzeStepAssembly(other)).toMatchObject({ status: "unsupported", reason: "unsupported_encoding" });
    expect(() => createStepExtractor(other)).toThrow(expect.objectContaining({ reason: "unsupported_encoding" }));
  });
});
