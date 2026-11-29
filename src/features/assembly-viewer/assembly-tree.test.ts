import { describe, expect, it } from "vitest";
import type { OcctReadResult } from "occt-import-js";
import { buildAssemblyTree, explodeOffsets, isAssemblyResult, summarizeBom } from "./assembly-tree";
const result = { success: true, meshes: [], root: { meshes: [], children: [{ name: "Assembly", meshes: [], children: [{ name: "Bolt", meshes: [0], children: [] }, { name: "Bolt", meshes: [1], children: [] }, { meshes: [2], children: [] }] }] } } satisfies OcctReadResult;
describe("assembly tree", () => {
  it("collapses wrappers, preserves paths, counts instances and summarizes leaves", () => {
    const tree = buildAssemblyTree(result);
    expect(tree.id).toBe("0/0");
    expect(tree.descendantMeshIndices).toEqual([0, 1, 2]);
    expect(tree.children.map((node) => node.name)).toEqual(["Bolt", "Bolt", "Part 1"]);
    expect(tree.children[0].instanceCount).toBe(2);
    expect(summarizeBom(tree)).toEqual([{ name: "Bolt", quantity: 2 }, { name: "Part 1", quantity: 1 }]);
    expect(isAssemblyResult(result)).toBe(true);
    expect(isAssemblyResult({ ...result, root: { meshes: [0, 1], children: [] } })).toBe(false);
  });
  it("moves components away from the assembly center and clamps the factor", () => {
    const tree = buildAssemblyTree(result);
    const bounds = [{ min: [-2, 0, 0], max: [-1, 1, 1] }, { min: [1, 0, 0], max: [2, 1, 1] }, { min: [0, 0, 0], max: [0, 1, 1] }] as const;
    const offsets = explodeOffsets(tree, bounds.map((b) => ({ min: [...b.min], max: [...b.max] })), 2);
    expect(offsets[tree.children[0].id][0]).toBeLessThan(0);
    expect(offsets[tree.children[1].id][0]).toBeGreaterThan(0);
    expect(offsets[tree.children[2].id]).toEqual([0, 0, 0]);
  });
});
