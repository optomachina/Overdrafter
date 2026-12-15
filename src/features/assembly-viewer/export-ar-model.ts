import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { USDZExporter } from "three/examples/jsm/exporters/USDZExporter.js";
import type { OcctReadResult } from "occt-import-js";

/** OpenCascade tessellates this viewer in millimeters; glTF and AR are meters. */
export const MM_TO_METERS = 0.001;

export type ArMesh = {
  positions: ArrayLike<number>;
  normals?: ArrayLike<number>;
  indices: ArrayLike<number>;
  color?: [number, number, number];
};

export type ArModelExport = {
  glb: ArrayBuffer;
  usdz: Uint8Array;
  triangleCount: number;
  sizeMeters: { x: number; y: number; z: number };
};

/** Rotate a Z-up millimeter point into Y-up meters: (x, y, z) → (x, z, -y) / 1000. */
export function millimeterZUpToMeterYUp(x: number, y: number, z: number): [number, number, number] {
  return [x * MM_TO_METERS, z * MM_TO_METERS, -(y * MM_TO_METERS) || 0];
}

export function meshesFromOcct(result: OcctReadResult, hidden: number[] = []): ArMesh[] {
  const skip = new Set(hidden);
  return result.meshes.flatMap((mesh, index) => {
    const positions = mesh.attributes?.position?.array;
    const indices = mesh.index?.array;
    if (skip.has(index) || !positions?.length || !indices?.length)
      return [];
    const color = mesh.color;
    return [{
      positions,
      normals: mesh.attributes.normal?.array,
      indices,
      color: color && color.length >= 3 ? [color[0], color[1], color[2]] : undefined,
    }];
  });
}

export function buildArScene(meshes: ArMesh[]): {
  scene: THREE.Scene;
  triangleCount: number;
  sizeMeters: THREE.Vector3;
} {
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  const bounds = new THREE.Box3();
  let triangleCount = 0;

  for (const mesh of meshes) {
    const pos = new Float32Array(mesh.positions.length);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const [x, y, z] = millimeterZUpToMeterYUp(
        mesh.positions[i],
        mesh.positions[i + 1],
        mesh.positions[i + 2],
      );
      pos[i] = x;
      pos[i + 1] = y;
      pos[i + 2] = z;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geometry.setIndex(indexAttribute(mesh.indices));
    if (mesh.normals && mesh.normals.length === mesh.positions.length) {
      const normals = new Float32Array(mesh.normals.length);
      for (let i = 0; i < mesh.normals.length; i += 3) {
        // Same Z-up to Y-up rotation as the positions, without the millimeter scale.
        const x = mesh.normals[i];
        const y = mesh.normals[i + 1];
        const z = mesh.normals[i + 2];
        normals[i] = x;
        normals[i + 1] = z;
        normals[i + 2] = -y;
      }
      geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    }
    else {
      geometry.computeVertexNormals();
    }
    geometry.computeBoundingBox();
    if (geometry.boundingBox)
      bounds.union(geometry.boundingBox);
    triangleCount += mesh.indices.length / 3;
    group.add(new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({
        color: mesh.color ? new THREE.Color().setRGB(...mesh.color, THREE.SRGBColorSpace) : new THREE.Color(0xbac7d5),
        roughness: 0.75,
        metalness: 0,
      }),
    ));
  }

  if (!bounds.isEmpty())
    group.position.y = -bounds.min.y;
  group.updateMatrixWorld(true);
  scene.add(group);
  const sizeMeters = bounds.isEmpty() ? new THREE.Vector3() : bounds.getSize(new THREE.Vector3());
  return { scene, triangleCount, sizeMeters };
}

export async function exportArModel(meshes: ArMesh[]): Promise<ArModelExport> {
  if (meshes.length === 0)
    throw new Error("Nothing visible to show in AR.");
  const { scene, triangleCount, sizeMeters } = buildArScene(meshes);
  try {
    const [glb, usdz] = await Promise.all([exportGlb(scene), new USDZExporter().parseAsync(scene)]);
    return {
      glb,
      usdz: usdz instanceof Uint8Array ? usdz : new Uint8Array(usdz),
      triangleCount,
      sizeMeters: { x: sizeMeters.x, y: sizeMeters.y, z: sizeMeters.z },
    };
  }
  finally {
    disposeScene(scene);
  }
}

function indexAttribute(indices: ArrayLike<number>): THREE.BufferAttribute {
  let max = 0;
  for (let i = 0; i < indices.length; i++)
    max = Math.max(max, indices[i]);
  const typed = max > 65535 ? new Uint32Array(indices.length) : new Uint16Array(indices.length);
  typed.set(indices);
  return new THREE.BufferAttribute(typed, 1);
}

function exportGlb(scene: THREE.Scene): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    new GLTFExporter().parse(
      scene,
      (result) => {
        if (result instanceof ArrayBuffer)
          resolve(result);
        else
          reject(new Error("Expected a binary GLB"));
      },
      reject,
      { binary: true },
    );
  });
}

function disposeScene(scene: THREE.Scene) {
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh)
      return;
    mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material))
      material.forEach((item) => item.dispose());
    else
      material.dispose();
  });
}
