import { describe, expect, it } from "vitest";
import { changedPaths, JOBS, selectJobs } from "./ci-job-selection.mjs";

const selected = (paths, event) => Object.entries(selectJobs(paths, event)).filter(([, value]) => value).map(([job]) => job);
const all = () => JOBS;
describe("CI job selection", () => {
  it.each([
    [["docs/guide.md"], ["lint", "test", "unit", "ovd591-qualification"]],
    [["docs/ci/gate-event-matrix.md"], ["lint", "test", "unit", "ovd591-qualification"]],
    [["src/app.ts"], ["lint", "typecheck", "test", "unit", "browser-test", "build", "verify-worker", "extraction-gate", "ovd591-qualification"]],
    [["worker/src/job.ts"], ["lint", "typecheck", "test", "unit", "browser-test", "verify-worker", "extraction-gate", "ovd591-qualification"]],
    [["supabase/migrations/example.sql"], ["lint", "test", "unit", "browser-test", "rls-deny-coverage", "ovd591-qualification", "ovd591-retention-qualification", "free-quote-sql-qualification", "migration-immutability"]],
    [["e2e/example.ts"], ["lint", "unit", "browser-test"]],
  ])("selects needed jobs for %s", (paths, expected) => expect(selected(paths)).toEqual(expected));
  it.each([[], ["unknown.file"], ["package.json"], ["worker/package-lock.json"], ["src/vite.config.ts"], ["e2e/admin-operations.config.ts"], [".github/workflows/ci.yml"], ["shared/a.ts"], ["scripts/a.mjs"], ["docs/migration-drafts/a.md"], ["docs/sensitive-paths.json"], ["docs/agent-graph/a.md"], ["AGENTS.md"], ["CLAUDE.md"], ["worker/AGENTS.md"], ["WORKFLOW.md"], ["README.md"], ["supabase/functions/_shared/billingCatalog.ts"], ["../src/a.ts"]])("runs all for uncertain or shared inputs %s", (paths) => expect(selected(paths)).toEqual(all()));
  it.each(["push", "merge_group"])("runs all for %s", (event) => expect(selected(["docs/a.md"], event)).toEqual(all()));
  it("combines selections and sees both sides of renames", () => {
    const run = (_command, args) => { expect(args).toContain("--no-renames"); return "docs/a.md\0src/a.ts\0"; };
    expect(selected(changedPaths("a".repeat(40), "b".repeat(40), run))).toEqual(selected(["src/a.ts"]));
  });
  it("runs all when the diff fails, is empty, or is malformed", () => {
    for (const run of [() => { throw new Error("failed"); }, () => "", () => "src/a.ts"]) {
      expect(selected(changedPaths("a".repeat(40), "b".repeat(40), run))).toEqual(all());
    }
    expect(selected(changedPaths("invalid", "b".repeat(40)))).toEqual(all());
  });
});
