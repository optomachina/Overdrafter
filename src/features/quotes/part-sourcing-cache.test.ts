import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { ImportedCollectionAssembly } from "@/features/quotes/api/imported-part-collection-api";
import { applyJobPartTypeToCachedReads, applyPartTypeToCachedReads } from "./part-sourcing-cache";

const part = (itemId: string, purchased = false) => ({ itemId, name: itemId, partNumber: null, purchased, preview: null });
const collection = (): ImportedCollectionAssembly[] => [
  { jobId: "job-1", name: "A", rootKind: "assembly", parts: [part("a"), part("b", true)] },
  { jobId: "job-2", name: "B", rootKind: "assembly", parts: [part("a")] },
];

describe("applyPartTypeToCachedReads", () => {
  it("updates the collection and focus caches for the saved part only", async () => {
    const client = new QueryClient();
    client.setQueryData(["imported-part-collection", "x"], collection());
    client.setQueryData(["imported-part-focus", "job-1", "a"], collection());
    await applyPartTypeToCachedReads(client, ["a"], "cots");
    for (const key of [["imported-part-collection", "x"], ["imported-part-focus", "job-1", "a"]]) {
      const [first] = client.getQueryData(key) as ImportedCollectionAssembly[];
      expect(first.parts.map((entry) => [entry.itemId, entry.partType, entry.purchased])).toEqual([["a", "cots", true], ["b", undefined, true]]);
    }
    await applyPartTypeToCachedReads(client, ["a"], "reference");
    const [after] = client.getQueryData(["imported-part-collection", "x"]) as ImportedCollectionAssembly[];
    expect(after.parts[0]).toMatchObject({ partType: "reference", purchased: false });
  });

  it("changes only the ids it is given, so a failed bulk item keeps its type", async () => {
    const client = new QueryClient();
    client.setQueryData(["imported-part-collection"], [{ jobId: "j", name: "A", rootKind: "assembly", parts: [part("ok"), part("failed"), part("also-ok")] }]);
    await applyPartTypeToCachedReads(client, ["ok", "also-ok"], "reference");
    const [assembly] = client.getQueryData(["imported-part-collection"]) as ImportedCollectionAssembly[];
    expect(assembly.parts.map((entry) => entry.partType)).toEqual(["reference", undefined, "reference"]);
  });

  it("restarts a first read that was still loading, so it is not left cancelled and empty", async () => {
    const client = new QueryClient();
    let calls = 0;
    const read = () => client.fetchQuery({ queryKey: ["job-imported-assembly", "job-1"], queryFn: () => new Promise((resolve) => { calls += 1; setTimeout(() => resolve({ name: "A", lines: [] }), 5); }) });
    const pending = read().catch(() => undefined);
    await applyPartTypeToCachedReads(client, ["a"], "cots");
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 1300));
    expect(calls).toBe(2);
    expect(client.getQueryData(["job-imported-assembly", "job-1"])).toBeTruthy();
  });

  it("ignores a save that a newer save of the same part has already shown", async () => {
    const client = new QueryClient();
    client.setQueryData(["imported-part-collection"], collection());
    await applyPartTypeToCachedReads(client, ["a"], "reference", 20);
    await applyPartTypeToCachedReads(client, ["a"], "cots", 10);
    const [assembly] = client.getQueryData(["imported-part-collection"]) as ImportedCollectionAssembly[];
    expect(assembly.parts[0].partType).toBe("reference");
  });

  it("does nothing for an empty list", async () => {
    const client = new QueryClient();
    client.setQueryData(["imported-part-collection"], collection());
    await applyPartTypeToCachedReads(client, [], "cots");
    expect((client.getQueryData(["imported-part-collection"]) as ImportedCollectionAssembly[])[0].parts[0].partType).toBeUndefined();
  });

  it("carries a subassembly change to the parts under it unless they have their own type", async () => {
    const client = new QueryClient();
    const node = (itemId: string, kind: string, override: string | null = null) => ({ itemId, kind, override, purchased: false });
    const typeGraph = {
      root: "v-root",
      rootItemId: "root",
      nodes: { "v-root": node("root", "assembly"), "v-sub": node("sub", "assembly"), "v-inherits": node("inherits", "part"), "v-own": node("own", "part", "custom"), "v-outside": node("outside", "part") },
      children: { "v-root": [{ child: "v-sub", bought: false }, { child: "v-outside", bought: false }], "v-sub": [{ child: "v-inherits", bought: false }, { child: "v-own", bought: false }] },
    };
    client.setQueryData(["imported-part-collection"], [{ jobId: "j", name: "A", rootKind: "assembly", parts: [part("inherits"), part("own"), part("outside")], typeGraph }]);
    await applyPartTypeToCachedReads(client, ["sub"], "cots");
    const [assembly] = client.getQueryData(["imported-part-collection"]) as ImportedCollectionAssembly[];
    expect(assembly.parts.map((entry) => [entry.itemId, entry.partType, entry.purchased])).toEqual([["inherits", "cots", true], ["own", "custom", false], ["outside", "custom", false]]);
    await applyPartTypeToCachedReads(client, ["sub"], "custom");
    const [back] = client.getQueryData(["imported-part-collection"]) as ImportedCollectionAssembly[];
    expect(back.parts.map((entry) => entry.purchased)).toEqual([false, false, false]);
  });

  it("restarts an unrelated read that was cancelled along the way, once saves go quiet", async () => {
    const client = new QueryClient();
    let calls = 0;
    client.setQueryData(["imported-part-collection", "other"], []);
    void client.fetchQuery({ queryKey: ["imported-part-collection", "other"], staleTime: 0, queryFn: () => new Promise((resolve) => { calls += 1; setTimeout(() => resolve([]), 5); }) }).catch(() => undefined);
    await applyPartTypeToCachedReads(client, ["a"], "cots");
    await applyPartTypeToCachedReads(client, ["b"], "cots");
    await new Promise((resolve) => setTimeout(resolve, 1300));
    expect(calls).toBe(2);
  });
});

describe("applyPartTypeToCachedReads ordering and roots", () => {
  it("does not let an older save that resumes after a newer one write its type", async () => {
    const client = new QueryClient();
    client.setQueryData(["imported-part-collection"], [{ jobId: "job-9", name: "Z", rootKind: "assembly", parts: [part("z")] }]);
    const older = applyPartTypeToCachedReads(client, ["z"], "cots", 1);
    const newer = applyPartTypeToCachedReads(client, ["z"], "reference", 2);
    await Promise.all([newer, older]);
    const [assembly] = client.getQueryData(["imported-part-collection"]) as ImportedCollectionAssembly[];
    expect(assembly.parts[0].partType).toBe("reference");
  });

  it("updates the root's own purchased state when the saved item is the root of a cached import", async () => {
    const client = new QueryClient();
    const typeGraph = { root: "v-root", rootItemId: "bracket", nodes: { "v-root": { itemId: "bracket", kind: "part", override: null, purchased: false } }, children: {} };
    client.setQueryData(["imported-part-collection"], [{ jobId: "j", name: "Bracket", rootKind: "part", purchased: false, parts: [], typeGraph }]);
    await applyPartTypeToCachedReads(client, ["bracket"], "cots");
    expect((client.getQueryData(["imported-part-collection"]) as ImportedCollectionAssembly[])[0].purchased).toBe(true);
  });
});

describe("applyJobPartTypeToCachedReads", () => {
  it("shows a job-level type in the cached part detail for that job only", async () => {
    const client = new QueryClient();
    client.setQueryData(["part-detail", "job-1"], { job: { id: "job-1", custom_or_cots_override: null }, other: 1 });
    client.setQueryData(["part-detail", "job-2"], { job: { id: "job-2", custom_or_cots_override: null } });
    await applyJobPartTypeToCachedReads(client, "job-1", "reference");
    expect(client.getQueryData(["part-detail", "job-1"])).toEqual({ job: { id: "job-1", custom_or_cots_override: "reference" }, other: 1 });
    expect(client.getQueryData(["part-detail", "job-2"])).toEqual({ job: { id: "job-2", custom_or_cots_override: null } });
  });
});
