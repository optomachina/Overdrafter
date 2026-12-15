import { describe, expect, it } from "vitest";
import type { OcctMesh, OcctNode, OcctReadResult } from "occt-import-js";
import { meshMetrics, rollupAssembly, productName, compareToReference, findPartNumber, classifyLine, shouldCost, bomFlags, buildCostedBom, referenceBomGroups } from "./index";
function box(x: number, y: number, z: number): OcctMesh {
  return { attributes: { position: { array: [0,0,0, x,0,0, x,y,0, 0,y,0, 0,0,z, x,0,z, x,y,z, 0,y,z] } }, index: { array: [0,2,1,0,3,2,4,5,6,4,6,7,0,1,5,0,5,4,1,2,6,1,6,5,2,3,7,2,7,6,3,0,4,3,4,7] } };
}
function cylinder(d: number, length: number): OcctMesh {
  const p: number[] = [], idx: number[] = [], n = 32;
  for (const z of [0, length]) for (let i = 0; i < n; i++) { const a = 2 * Math.PI * i / n; p.push(d / 2 * Math.cos(a), d / 2 * Math.sin(a), z); }
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(i, j, n+j, i, n+j, n+i); if (i > 0 && i < n-1) idx.push(0, i+1, i, n, n+i, n+i+1); }
  return { attributes: { position: { array: p } }, index: { array: idx } };
}
const node = (name: string, meshes: number[] = [], children: OcctNode[] = []): OcctNode => ({ name, meshes, children });
const result = (children: OcctNode[], meshes: OcctMesh[] = [box(1,1,1)]): OcctReadResult => ({ success: true, root: node("", [], [node("assembly", [], children)]), meshes });
describe("assembly BOM", () => {
  it("measures box geometry", () => { const m = meshMetrics(box(10,20,30)); expect(m.volume).toBeCloseTo(6000); expect(m.area).toBeCloseTo(2200); expect(m.dims).toEqual([30,20,10]); });
  it("rolls up nested instances and matches reference", () => {
    const r = result([node("2426T65_Cardinal Caster", [0]), node("sub", [], [node("2426T65_Cardinal Caster", [0]), node("Plate_Default", [0], [node("ignored", [0])])])]);
    const lines = rollupAssembly(r, 3); expect(lines.find(l => l.key.startsWith("2426"))?.quantity).toBe(6);
    expect(compareToReference(lines, [{ name: "2426T65", quantity: 2 }, { name: "Plate", quantity: 1 }]).matched).toBe(true);
    expect(() => rollupAssembly(r, 0)).toThrow(RangeError);
    expect(buildCostedBom(r).totals.hardwareUsdPerBuild).toBeNull();
  });
  it("excludes only groups whose imported lines are all Reference from costs and totals", () => {
    const r = result([node("Plate_Default", [0]), node("Shared_Default", [0]), node("Screw_Default", [0])]);
    const excluded = referenceBomGroups([
      { name: "Plate", configuration: "Default", partType: "reference" },
      { name: "Shared", configuration: "Default", partType: "reference" },
      { name: "Shared", configuration: "Default", partType: "custom" },
      { name: "Screw", configuration: "Default", partType: "cots" },
    ]);
    const bom = buildCostedBom(r, 1, excluded);
    expect(bom.lines.map(line => line.name)).toEqual(["Screw", "Shared"]);
    expect(bom.flags.every(flag => !flag.keys.includes("Plate_Default"))).toBe(true);
  });
  it("splits only valid final configuration suffixes", () => {
    expect(productName("Dolly Tray_Rivet")).toEqual({ name: "Dolly Tray", configuration: "Rivet" });
    expect(productName("2426T65_Cardinal Caster_2426T65").name).toBe("2426T65_Cardinal Caster");
    for (const s of ["part", "part_two words", "part_", `part_${"x".repeat(41)}`]) expect(productName(s).configuration).toBeNull();
  });
  it("recognizes catalog numbers", () => {
    for (const s of ["2426T65_Caster", "47065T245", "91251A540"]) expect(findPartNumber(s)?.vendor).toBe("mcmaster");
    for (const s of ["HFS5-2020-500", "SHFS5-2020", "MSB10-200", "PSFJ8-100", "HBLFSN5"]) expect(findPartNumber(s)?.vendor).toBe("misumi");
    expect(findPartNumber("abc2426T65xyz")).toBeNull(); expect(findPartNumber("ordinary plate")).toBeNull();
  });
  it("classifies geometry and names and estimates cost", () => {
    const r = result([node("Caster", [0]), node("screw", [0]), node("placeholder", [0]), node("plate", [1]), node("sheet", [2]), node("rod", [3])], [box(1,1,1), box(50,40,10), box(100,50,1), cylinder(6.35,50)]);
    const lines = rollupAssembly(r), get = (s: string) => lines.find(l => l.name === s)!;
    expect(classifyLine(get("Caster")).class).toBe("hardware"); expect(classifyLine(get("screw")).class).toBe("hardware"); expect(classifyLine(get("placeholder")).class).toBe("buy");
    expect(classifyLine(get("plate")).process).toBe("milled"); expect(classifyLine(get("sheet")).process).toBe("sheet_metal"); expect(classifyLine(get("rod")).process).toBe("turned");
    const cost = shouldCost(get("plate"), "milled")!; expect(cost.stockMassKg).toBeGreaterThan(0); expect(cost.byQuantity[0].unitUsd).toBeGreaterThan(cost.byQuantity[1].unitUsd); expect(cost.byQuantity[1].unitUsd).toBeGreaterThan(cost.byQuantity[2].unitUsd);
  });
  it("flags duplicate geometry and standard rod", () => {
    const lines = rollupAssembly(result([node("rod one", [0]), node("rod two", [0])], [cylinder(6.35, 50)]));
    const flags = bomFlags(lines, Object.fromEntries(lines.map(l => [l.key, classifyLine(l)])));
    expect(flags.some(f => f.kind === "consolidate")).toBe(true); expect(flags.some(f => f.message === "Cut from 1/4 in rod stock")).toBe(true);
  });
});
