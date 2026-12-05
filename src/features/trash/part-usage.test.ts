import { describe, expect, it } from "vitest";
import { buildAssemblyUsesByPartId, hasIncompleteAssemblyUsage, isPartUnused, joinNames } from "./part-usage";

const resolution = (name: string, jobId: string | null, status = "resolved", extra: Record<string, unknown> = {}) => ({
  name,
  status,
  jobId,
  jobFileId: jobId ? `${jobId}-file` : null,
  ...extra,
});

describe("part usage", () => {
  const assemblies = [
    { id: "asm-r3", title: "Dolly Configs r3", sourceJobFileId: "file-r3" },
    { id: "asm-r2", title: "Dolly Configs r2", sourceJobFileId: "file-r2" },
    { id: "asm-new", title: "Not converted", sourceJobFileId: null },
  ];
  const resolutions = new Map<string, unknown>([
    [
      "file-r3",
      [
        resolution("caster.SLDPRT", "part-caster"),
        resolution("deck.SLDPRT", "part-deck"),
        // Dropped from the exported configuration, but still in the assembly.
        resolution("tray.SLDPRT", "part-tray", "dropped", { reason: "suppressed", instances: 2 }),
        resolution("missing.SLDPRT", null, "missing"),
      ],
    ],
    ["file-r2", [resolution("caster.SLDPRT", "part-caster"), resolution("self.SLDASM", "asm-r2")]],
  ]);

  it("maps each part to the live assemblies that reference it", () => {
    const uses = buildAssemblyUsesByPartId(assemblies, resolutions);

    expect(uses.get("part-caster")?.map((use) => use.assemblyTitle)).toEqual(["Dolly Configs r3", "Dolly Configs r2"]);
    expect(uses.get("part-deck")).toEqual([{ assemblyId: "asm-r3", assemblyTitle: "Dolly Configs r3" }]);
    expect(uses.get("part-tray")).toHaveLength(1);
    expect(uses.has("asm-r2")).toBe(false);
    expect([...uses.keys()]).not.toContain(null);
  });

  it("a trashed assembly is not in the list, so its parts lose that use", () => {
    const uses = buildAssemblyUsesByPartId(assemblies.filter((assembly) => assembly.id !== "asm-r3"), resolutions);

    expect(uses.get("part-deck")).toBeUndefined();
    expect(uses.get("part-caster")).toHaveLength(1);
  });

  it("flags a part Unused only when no assembly and no project holds it", () => {
    const uses = buildAssemblyUsesByPartId(assemblies, resolutions);
    const projects = new Map([["part-bolt-in-project", ["project-1"]]]);

    expect(isPartUnused("part-deck", uses, projects)).toBe(false);
    expect(isPartUnused("part-bolt-in-project", uses, projects)).toBe(false);
    // Hardware is not special-cased: an orphaned bolt is Unused like any part.
    expect(isPartUnused("part-bolt", uses, projects)).toBe(true);
  });

  it("joins names for warning copy", () => {
    expect(joinNames([])).toBe("");
    expect(joinNames(["A"])).toBe("A");
    expect(joinNames(["A", "B"])).toBe("A and B");
    expect(joinNames(["A", "B", "C"])).toBe("A, B and C");
  });
});

it("treats missing source files and conversion resolutions as incomplete", () => {
  expect(hasIncompleteAssemblyUsage([{ id: "a", title: "A", sourceJobFileId: null }], new Map())).toBe(true);
  expect(hasIncompleteAssemblyUsage([{ id: "a", title: "A", sourceJobFileId: "file" }], new Map())).toBe(true);
  expect(hasIncompleteAssemblyUsage([{ id: "a", title: "A", sourceJobFileId: "file" }], new Map([["file", []]]))).toBe(true);
});

 it("allows unused parts when a successful assembly has no references", () => {
  const assemblies = [{ id: "a", title: "A", sourceJobFileId: "file" }];
  const data = new Map<string, unknown>([["file", { status: "succeeded", missing_references: [], reference_resolutions: [] }]]);
  expect(hasIncompleteAssemblyUsage(assemblies, data)).toBe(false);
  expect(isPartUnused("other", buildAssemblyUsesByPartId(assemblies, data), new Map())).toBe(true);
  expect(hasIncompleteAssemblyUsage(assemblies, new Map([["file", { status: "queued", missing_references: [], reference_resolutions: [] }]]))).toBe(true);
});
