import { describe, expect, it } from "vitest";
import type { OcctMesh } from "occt-import-js";
import { classifyLine, meshMetrics, shouldCost, guessMaterial, type BomLine } from "./index";

function box(x: number, y: number, z: number): OcctMesh {
  return { attributes: { position: { array: [0, 0, 0, x, 0, 0, x, y, 0, 0, y, 0, 0, 0, z, x, 0, z, x, y, z, 0, y, z] } },
    index: { array: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7] } };
}
const line = (name: string, mesh: OcctMesh): BomLine => ({ key: name, name, partNumber: null, configuration: null, quantityPerBuild: 1, quantity: 1, meshIndices: [0], metrics: meshMetrics(mesh) });

describe("process classification", () => {
  it("does not treat a square plate as a turned disk", () => {
    expect(classifyLine(line("Deck Plate", box(600, 600, 6))).process).not.toBe("turned");
  });
  it("keeps thin plastic plates out of sheet metal", () => {
    expect(classifyLine(line("Dolly Deck HDPE", box(600, 600, 6))).process).toBe("milled");
    expect(classifyLine(line("Cover Plate", box(600, 600, 2))).process).toBe("sheet_metal");
  });
  it("recognizes weldments and prices them as steel", () => {
    const frame = line("Dolly Frame Weldment TS1.5", box(600, 600, 150));
    expect(classifyLine(frame).process).toBe("weldment");
    expect(guessMaterial(frame.name).key).toBe("steel_1018");
    expect(shouldCost(frame, "weldment")?.byQuantity[0].unitUsd).toBeGreaterThan(0);
  });
  it("defaults sheet metal to 5052 and plates to plate-thickness stock", () => {
    expect(shouldCost(line("Cover", box(600, 600, 2)), "sheet_metal")?.material).toBe("aluminum_5052");
    expect(shouldCost(line("Deck", box(600, 600, 6)), "milled")?.stock.dimsMm[2]).toBeCloseTo(6.5);
  });
});
