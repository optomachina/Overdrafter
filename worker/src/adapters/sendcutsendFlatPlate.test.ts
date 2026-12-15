// @vitest-environment node
import { describe, expect, it } from "vitest";
import { sendCutSendSyntheticPlate } from "./fixtures/sendcutsendSyntheticPlate";
import { inspectSendCutSendFlatPlate } from "./sendcutsendFlatPlate";
import { inspectSendCutSendStepGeometry } from "./sendcutsendEnvelope";

const inspect = (cad: string) => inspectSendCutSendFlatPlate({ fileName: "synthetic.step", buffer: Buffer.from(cad) });

describe("SendCutSend offline extrusion proof (OVD-1177)", () => {
  it.each([0.125, 0.250])("measures a 24 x 24 x %s in plate with four full-circle through-holes", (thickness) => {
    expect(inspect(sendCutSendSyntheticPlate(thickness))).toBeCloseTo(thickness, 9);
  });

  it.each(["round_arcs", "cutout", "none"] as const)("accepts full-depth %s walls", (feature) => {
    expect(inspect(sendCutSendSyntheticPlate(0.250, feature))).toBeCloseTo(0.250, 9);
  });

  it.each(["countersink", "blind", "counterbore"] as const)("refuses a %s even though the overall thickness matches", (feature) => {
    expect(inspect(sendCutSendSyntheticPlate(0.250, feature))).toBeNull();
  });

  it("keeps round faces outside the existing CNC topology gate", () => {
    expect(inspectSendCutSendStepGeometry({ fileName: "synthetic.step", buffer: Buffer.from(sendCutSendSyntheticPlate(0.250)) })).toBeNull();
  });

  it.each(["x", "y"])("accepts a plate normal to %s", (axis) => {
    const cad = sendCutSendSyntheticPlate(0.250).replace(/(CARTESIAN_POINT|DIRECTION)\('',\(([^)]+)\)\)/g, (_match, type: string, tuple: string) => {
      const coordinates = tuple.split(",");
      const index = axis === "x" ? 0 : 1;
      [coordinates[index], coordinates[2]] = [coordinates[2]!, coordinates[index]!];
      return `${type}('',(${coordinates.join(",")}))`;
    });
    expect(inspect(cad)).toBeCloseTo(0.250, 9);
  });

  it.each([
    ["a cylinder radius that disagrees with its boundary", (cad: string) => cad.replace(/CYLINDRICAL_SURFACE\('',(#\d+),3\)/, "CYLINDRICAL_SURFACE('',$1,4)")],
    ["a circle that bows beyond its stated endpoints", (cad: string) => cad.replace(/CIRCLE\('',(#\d+),3\)/, "CIRCLE('',$1,4)")],
    ["a tilted cylinder with unchanged cap vertices", (cad: string) => cad.replace(/(DIRECTION\('',\(0,0,)1(\)\);\n#\d+=DIRECTION\('',\(1,0,0\)\);\n#\d+=AXIS2_PLACEMENT_3D[^\n]+\n#\d+=CYLINDRICAL_SURFACE)/, (match) => match.replace("DIRECTION('',(0,0,1))", "DIRECTION('',(0.1,0,1))"))],
    ["a complementary top arc", (cad: string) => cad.replace(/(EDGE_CURVE\('',#\d+,#\d+,#\d+,)\.T\.(\);\n#\d+=EDGE_CURVE)/, "$1.F.$2")],
    ["a missing analytic parameter", (cad: string) => cad.replace(/CYLINDRICAL_SURFACE\('',(#\d+),3\)/, "CYLINDRICAL_SURFACE('',$1,$)")],
    ["two bodies", (cad: string) => cad.replace(/(MANIFOLD_SOLID_BREP\('',#\d+\);)/, "$1\n#9999=$1")],
    ["an occurrence transform", (cad: string) => cad.replace("ENDSEC;\nEND-ISO", "#9999=CARTESIAN_TRANSFORMATION_OPERATOR_3D('',0.,0.,0.);\nENDSEC;\nEND-ISO")],
  ])("refuses %s", (_label, mutate) => {
    const cad = sendCutSendSyntheticPlate(0.250, "round_arcs");
    const changed = mutate(cad);
    expect(changed).not.toBe(cad);
    expect(inspect(changed)).toBeNull();
  });
});
