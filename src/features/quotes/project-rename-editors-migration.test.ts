// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const filename = "20261201200000_project_rename_editors.sql";
const migration = readFileSync(`supabase/migrations/${filename}`, "utf8");
// The first function in this file is the owner-only api_update_project the migration replaces.
const previous = readFileSync("supabase/migrations/20260308110000_add_project_and_job_archiving.sql", "utf8");
const rollback = readFileSync("docs/migration-drafts/project-rename-editors.rollback.sql", "utf8");
const body = (sql: string) => sql.split("as $$")[1].split("$$;")[0];
const signature = "public.api_update_project(uuid,text,text)";

describe("project rename for editors migration", () => {
  it("sorts after the previous newest migration", () => {
    const names = readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql"));
    expect(names).toContain(filename);
    // Only a migration that is not newer than the requeue one may sort before this file.
    expect(filename > "20261201184904_native_conversion_requeue.sql").toBe(true);
  });

  it("lets editors rename and keeps the description when none is sent", () => {
    const sql = body(migration);
    expect(sql).toContain("if not public.user_can_edit_project(v_project.id) then");
    expect(sql).not.toContain("user_is_project_owner");
    expect(sql).toContain("raise exception 'You do not have permission to update this project.';");
    expect(sql).toContain("when p_description is null then description");
    expect(sql).toContain("else nullif(trim(p_description), '')");
    for (const kept of [
      "perform public.require_verified_auth();",
      "v_project.archived_at is not null",
      "raise exception 'Project name is required.';",
      "'project.updated'",
    ]) {
      expect(sql).toContain(kept);
    }
  });

  it("keeps the signature and the ACL, with a pinned search_path", () => {
    expect(migration).toContain(
      "create or replace function public.api_update_project(\n  p_project_id uuid,\n  p_name text,\n  p_description text default null\n)\nreturns uuid\nlanguage plpgsql\nsecurity definer\nset search_path = pg_catalog\nas $$",
    );
    expect(migration).toContain(`revoke all on function ${signature} from public, anon;`);
    expect(migration).toContain(`grant execute on function ${signature} to authenticated, service_role;`);
  });

  it("rolls back to the owner-only body byte for byte", () => {
    expect(body(rollback)).toBe(body(previous));
    expect(body(rollback)).toContain("public.user_is_project_owner(v_project.id)");
    expect(rollback).toContain(`grant execute on function ${signature} to authenticated, service_role;`);
  });
});
