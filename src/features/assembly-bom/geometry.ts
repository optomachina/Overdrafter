import type { OcctMesh } from "occt-import-js";

export type MeshMetrics = { volume: number; area: number; bbox: { min: [number, number, number]; max: [number, number, number] }; dims: [number, number, number] };
type Vec = [number, number, number];
const dimensions = (min: Vec, max: Vec): Vec => min.map((v, i) => max[i] - v).sort((a, b) => b - a) as Vec;

export function meshMetrics(mesh: OcctMesh): MeshMetrics {
  const p = mesh.attributes.position.array;
  const min: Vec = [Infinity, Infinity, Infinity], max: Vec = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < p.length; i += 3) for (let j = 0; j < 3; j++) { min[j] = Math.min(min[j], p[i + j]); max[j] = Math.max(max[j], p[i + j]); }
  if (!p.length) return { volume: 0, area: 0, bbox: { min: [0, 0, 0], max: [0, 0, 0] }, dims: [0, 0, 0] };
  let volume = 0, area = 0;
  const indices = mesh.index.array;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    area += Math.hypot(x, y, z) / 2;
    volume += (p[a] * x + p[a + 1] * y + p[a + 2] * z) / 6;
  }
  return { volume: Math.abs(volume), area, bbox: { min, max }, dims: dimensions(min, max) };
}
export function combineMetrics(list: MeshMetrics[]): MeshMetrics {
  if (!list.length) return { volume: 0, area: 0, bbox: { min: [0, 0, 0], max: [0, 0, 0] }, dims: [0, 0, 0] };
  const min = [0, 1, 2].map(i => Math.min(...list.map(m => m.bbox.min[i]))) as Vec;
  const max = [0, 1, 2].map(i => Math.max(...list.map(m => m.bbox.max[i]))) as Vec;
  return { volume: list.reduce((s, m) => s + m.volume, 0), area: list.reduce((s, m) => s + m.area, 0), bbox: { min, max }, dims: dimensions(min, max) };
}
