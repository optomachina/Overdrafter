import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { OcctReadResult } from "occt-import-js";
import {
  buildArScene,
  exportArModel,
  meshesFromOcct,
  millimeterZUpToMeterYUp,
  type ArMesh,
} from "./export-ar-model";

function cubeMm(edge = 100, origin: [number, number, number] = [0, 0, 0], color?: [number, number, number]): ArMesh {
  const [ox, oy, oz] = origin;
  const positions = [
    ox, oy, oz, ox + edge, oy, oz, ox + edge, oy + edge, oz, ox, oy + edge, oz,
    ox, oy, oz + edge, ox + edge, oy, oz + edge, ox + edge, oy + edge, oz + edge, ox, oy + edge, oz + edge,
  ];
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ];
  return { positions, indices, color };
}

function asOcct(meshes: ArMesh[]): OcctReadResult {
  return {
    success: true,
    meshes: meshes.map((mesh) => ({
      attributes: { position: { array: mesh.positions } },
      index: { array: mesh.indices },
      color: mesh.color,
    })),
    root: { name: "Root", meshes: meshes.map((_, index) => index), children: [] },
  } as unknown as OcctReadResult;
}

describe("millimeterZUpToMeterYUp", () => {
  it("converts millimeters to meters and rotates Z-up into Y-up", () => {
    expect(millimeterZUpToMeterYUp(1000, 0, 0)).toEqual([1, 0, 0]);
    expect(millimeterZUpToMeterYUp(0, 1000, 0)).toEqual([0, 0, -1]);
    expect(millimeterZUpToMeterYUp(0, 0, 1000)).toEqual([0, 1, 0]);
  });
});

describe("buildArScene", () => {
  it("places a 100 mm cube on the floor at 0.1 m tall", () => {
    const { scene, sizeMeters, triangleCount } = buildArScene([cubeMm(100, [0, 0, 50])]);
    expect(triangleCount).toBe(12);
    expect(sizeMeters.x).toBeCloseTo(0.1);
    expect(sizeMeters.y).toBeCloseTo(0.1);
    expect(sizeMeters.z).toBeCloseTo(0.1);
    const world = new THREE.Box3().setFromObject(scene);
    expect(world.min.y).toBeCloseTo(0);
    expect(world.max.y).toBeCloseTo(0.1);
  });
});

describe("meshesFromOcct", () => {
  it("omits hidden meshes and meshes that have no positions", () => {
    const result = asOcct([cubeMm(), cubeMm(20, [200, 0, 0])]);
    (result.meshes[1] as { attributes?: unknown }).attributes = {};
    const visible = meshesFromOcct(asOcct([cubeMm(), cubeMm(20, [200, 0, 0])]), [1]);
    expect(visible).toHaveLength(1);
    expect(meshesFromOcct(result)).toHaveLength(1);
  });
});

describe("exportArModel", () => {
  it("writes a binary glTF and a USDZ zip at true scale", async () => {
    const exported = await exportArModel([cubeMm(100, [0, 0, 0], [1, 0, 0])]);
    expect(new TextDecoder().decode(new Uint8Array(exported.glb, 0, 4))).toBe("glTF");
    expect(new DataView(exported.glb).getUint32(4, true)).toBe(2);
    expect(String.fromCharCode(exported.usdz[0], exported.usdz[1])).toBe("PK");
    expect(exported.sizeMeters.x).toBeCloseTo(0.1);
    expect(exported.sizeMeters.y).toBeCloseTo(0.1);
    expect(exported.sizeMeters.z).toBeCloseTo(0.1);
  });

  it("exports sRGB mesh colors as linear GLB material values", async () => {
    const exported = await exportArModel([cubeMm(100, [0, 0, 0], [0.5, 0.25, 0.75])]);
    const jsonLength = new DataView(exported.glb).getUint32(12, true);
    const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(exported.glb, 20, jsonLength)));
    const [r, g, b, a] = gltf.materials[0].pbrMetallicRoughness.baseColorFactor;
    expect(r).toBeCloseTo(0.21404114);
    expect(g).toBeCloseTo(0.05087609);
    expect(b).toBeCloseTo(0.52252155);
    expect(a).toBe(1);
  });

  it("rejects an empty visible set", async () => {
    await expect(exportArModel([])).rejects.toThrow(/visible/i);
  });
});
