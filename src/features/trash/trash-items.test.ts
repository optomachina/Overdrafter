import { describe, expect, it } from "vitest";
import type { ArchivedJobSummary, ArchivedProjectSummary } from "@/features/quotes/types";
import { daysLeftInTrash, effectiveTrashedAt } from "./trash-api";
import { buildTrashItems, filterTrashItems, trashHref } from "./trash-items";

const job = (id: string, title: string, archivedAt: string, projectNames: string[] = []) =>
  ({
    job: { id, title, description: null, tags: ["hardware"], archived_at: archivedAt },
    summary: null,
    projectNames,
  }) as unknown as ArchivedJobSummary;

const project = (id: string, name: string, archivedAt: string) =>
  ({
    project: { id, name, description: null, archived_at: archivedAt },
    currentUserRole: "owner",
    partCount: 3,
  }) as unknown as ArchivedProjectSummary;

describe("Trash items", () => {
  const items = buildTrashItems(
    [job("job-1", "Caster plate", "2026-11-20T00:00:00Z", ["WPT2 Dolly"]), job("job-2", "Hanger rod", "2026-11-29T00:00:00Z")],
    [project("project-1", "Old fixture", "2026-11-25T00:00:00Z")],
  );

  it("lists projects and parts together, most recently deleted first", () => {
    expect(items.map((item) => item.key)).toEqual(["part:job-2", "project:project-1", "part:job-1"]);
    expect(items[1]).toMatchObject({ kind: "project", meta: "Project · 3 parts" });
    expect(items[2]).toMatchObject({ kind: "part", meta: "Part · WPT2 Dolly" });
  });

  it("labels assembly files using the shared upload classification", () => {
    const assembly = { ...job("job-a", "Gearbox", "2026-11-20T00:00:00Z"), fileNames: ["Gearbox.SLDASM"] };
    expect(buildTrashItems([assembly])[0]).toMatchObject({ key: "part:job-a", kind: "part", meta: "Assembly" });
  });

  it("searches by name, project and tag with every term required", () => {
    expect(filterTrashItems(items, "caster").map((item) => item.id)).toEqual(["job-1"]);
    expect(filterTrashItems(items, "dolly caster").map((item) => item.id)).toEqual(["job-1"]);
    expect(filterTrashItems(items, "dolly rod")).toEqual([]);
    expect(filterTrashItems(items, "HARDWARE")).toHaveLength(2);
    expect(filterTrashItems(items, "  ")).toHaveLength(3);
  });

  it("builds the Trash link with the query", () => {
    expect(trashHref(" caster plate ")).toBe("/trash?q=caster%20plate");
    expect(trashHref("")).toBe("/trash");
  });

  it("counts the days left before the purge", () => {
    const now = new Date("2026-12-01T12:00:00Z");
    expect(daysLeftInTrash("2026-12-01T00:00:00Z", now)).toBe(30);
    expect(daysLeftInTrash("2026-11-20T00:00:00Z", now)).toBe(19);
    expect(daysLeftInTrash("2026-10-01T00:00:00Z", now)).toBe(0);
    expect(daysLeftInTrash(null, now)).toBeNull();
  });
});

it("starts legacy retention at the cutover and hides unknown deadlines", () => {
  const cutover = "2026-12-01T00:00:00Z";
  expect(daysLeftInTrash(effectiveTrashedAt("2026-09-01T00:00:00Z", cutover), new Date(cutover))).toBe(30);
  expect(effectiveTrashedAt("2026-12-02T00:00:00Z", cutover)).toBe("2026-12-02T00:00:00.000Z");
  expect(effectiveTrashedAt("2026-09-01T00:00:00Z", null)).toBeNull();
});
