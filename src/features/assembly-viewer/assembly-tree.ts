import type { OcctNode, OcctReadResult } from "occt-import-js";
export type AssemblyNode = {
  id: string;
  name: string;
  meshIndices: number[];
  descendantMeshIndices: number[];
  children: AssemblyNode[];
  instanceCount: number;
};
export type MeshBounds = {
  min: [
    number,
    number,
    number
  ];
  max: [
    number,
    number,
    number
  ];
};
export function buildAssemblyTree(result: OcctReadResult): AssemblyNode {
  let part = 0;
  const build = (node: OcctNode, id: string): AssemblyNode => {
    if (!node.name?.trim() && !node.meshes.length && node.children.length === 1)
      return build(node.children[0], `${id}/0`);
    const name = node.name?.trim() || `Part ${++part}`;
    const children = node.children.map((child, index) => build(child, `${id}/${index}`));
    return { id, name, meshIndices: [...node.meshes], descendantMeshIndices: [...node.meshes, ...children.flatMap((child) => child.descendantMeshIndices)], children, instanceCount: 1 };
  };
  const root = build(result.root, "0");
  const counts = new Map<string, number>();
  const count = (node: AssemblyNode) => {
    if (!node.children.length)
      counts.set(node.name, (counts.get(node.name) ?? 0) + 1);
    node.children.forEach(count);
  };
  const assign = (node: AssemblyNode) => {
    node.instanceCount = counts.get(node.name) ?? 1;
    node.children.forEach(assign);
  };
  count(root);
  assign(root);
  return root;
}
export function isAssemblyResult(result: OcctReadResult): boolean {
  let count = 0;
  const visit = (node: OcctNode) => {
    if (node.meshes.length)
      count++;
    node.children.forEach(visit);
  };
  visit(result.root);
  return count >= 2;
}
export type BomLine = {
  name: string;
  quantity: number;
};
export function summarizeBom(tree: AssemblyNode): BomLine[] {
  const counts = new Map<string, number>();
  const visit = (node: AssemblyNode) => {
    if (!node.children.length)
      counts.set(node.name, (counts.get(node.name) ?? 0) + 1);
    else
      node.children.forEach(visit);
  };
  visit(tree);
  return [...counts].map(([name, quantity]) => ({ name, quantity }));
}
export function explodeOffsets(tree: AssemblyNode, meshBounds: MeshBounds[], factor: number): Record<string, [
  number,
  number,
  number
]> {
  const components = tree.children.length ? tree.children : [tree];
  const bounds = (indices: number[]) => {
    const valid = indices.map((i) => meshBounds[i]).filter(Boolean);
    if (!valid.length)
      return null;
    return { min: [0, 1, 2].map((axis) => Math.min(...valid.map((b) => b.min[axis]))), max: [0, 1, 2].map((axis) => Math.max(...valid.map((b) => b.max[axis]))) };
  };
  const all = bounds(tree.descendantMeshIndices);
  if (!all)
    return {};
  const center = all.min.map((v, i) => (v + all.max[i]) / 2);
  const scale = Math.max(...all.max.map((v, i) => v - all.min[i]));
  return Object.fromEntries(components.map((node) => {
    const box = bounds(node.descendantMeshIndices);
    const direction = center.map((v, i) => box ? (box.min[i] + box.max[i]) / 2 - v : 0);
    const length = Math.hypot(...direction);
    return [node.id, direction.map((v) => length ? v / length * scale * 0.6 * Math.max(0, Math.min(1, factor)) : 0) as [
      number,
      number,
      number
    ]];
  }));
}
