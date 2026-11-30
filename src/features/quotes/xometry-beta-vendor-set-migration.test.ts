// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = "20261130064930_ovd1179_beta_vendor_set.sql";
const read = (path: string) => readFileSync(path, "utf8");
const sql = read(`supabase/migrations/${migration}`);
const rollback = read("docs/migration-drafts/ovd-1179.rollback.sql");
const before = read("supabase/migrations/20261104032300_ovd1163_beta_6061_and_quote_as_machined.sql");
const quantity = read("supabase/migrations/20261101130100_ovd1007_xometry_beta_quantity_grant.sql");
const functions = (source: string) => [...source.matchAll(/create or replace function ([\w.]+)\([\s\S]*?as \$\$([\s\S]*?)\$\$;/g)];
const body = (source: string, name: string) => functions(source).find((entry) => entry[1] === name)?.[2];
const digest = (source: string) => createHash("md5").update(source).digest("hex");

describe("OVD-1179 guarded beta vendor migration", () => {
  it("changes only the resolver provider-set predicate and returned effective set", () => {
    const old = body(before, "private.resolve_xometry_beta_dispatch_scope_with_access")!;
    expect(digest(old)).toBe("4fd2484f5bfe9b524f5916b7e99ec88e");
    const intended = old.replace(
      "if v_effective_vendors is distinct from array['xometry']::public.vendor_name[] then",
      "if coalesce(v_effective_vendors @> array['xometry']::public.vendor_name[]\n    and v_effective_vendors <@ array['xometry', 'sendcutsend', 'oshcut', 'rmfg']::public.vendor_name[], false) is not true then",
    ).replace("'provider', v_candidate.vendor,", "'provider', v_candidate.vendor,\n    'effectiveVendors', pg_catalog.to_jsonb(v_effective_vendors),");
    expect(body(sql, "private.resolve_xometry_beta_dispatch_scope_with_access")).toBe(intended);
  });

  it("pins every new body in both forward and reverse guards", () => {
    const definitions = functions(sql);
    expect(definitions).toHaveLength(13);
    for (const [, , source] of definitions) {
      expect(sql.slice(0, sql.indexOf('$ovd1179_guard$;'))).toContain(digest(source));
      expect(rollback.slice(0, rollback.indexOf('$ovd1179_guard$;'))).toContain(digest(source));
    }
  });

  it("restores all prior bodies exactly and retains permit history", () => {
    for (const [name, source] of [
      ["private.resolve_xometry_beta_dispatch_scope_with_access", before],
      ["public.api_request_xometry_beta_dispatch", quantity],
      ["public.api_authorize_xometry_beta_worker_dispatch", quantity],
      ["private.record_quote_access_admission", read("supabase/migrations/20261129233000_free_quote_unlimited_beta.sql")],
      ["private.finalize_free_quote_job", read("supabase/migrations/20261101130000_ovd987_controlled_beta_user_quantity.sql")],
      ["public.api_reconcile_terminal_free_quote_tasks", read("supabase/migrations/20261101130000_ovd987_controlled_beta_user_quantity.sql")],
      ["public.api_set_project_vendor_preferences", read("supabase/migrations/20260812004204_restore_job_vendor_preferences.sql")],
      ["public.api_set_job_vendor_preferences", read("supabase/migrations/20260812004204_restore_job_vendor_preferences.sql")],
    ]) expect(body(rollback, name)).toBe(body(source, name));
    // The two byte-verified legacy setters clear preferences with DELETE.
    // Exclude only those known definitions; rollback itself must retain data.
    const rollbackOperations = functions(rollback).filter((entry) =>
      ["public.api_set_project_vendor_preferences", "public.api_set_job_vendor_preferences"].includes(entry[1]),
    ).reduce((source, entry) => source.replace(entry[0], ""), rollback);
    expect(rollbackOperations).not.toMatch(/\b(?:delete from|truncate|drop table)\b/i);
    expect(read("supabase/tests/fixtures/ovd1179_rollback.inc")).toBe(rollback);
  });

  it("uses the callable schema-qualified substring form for both file checks", () => {
    const denial = body(sql, "private.beta_extra_provider_denial")!;
    expect(denial.match(/pg_catalog\.substring\(f\.original_name, '\\\.\(\[\^\.\]\+\)\$'\)/g)).toHaveLength(2);
    expect(sql).not.toMatch(/pg_catalog\.substring\([^)]*\bfrom\b/i);
  });

  it("serializes preference writes and confirms the effective set after the lock", () => {
    const request = body(sql, "private.request_beta_vendor_dispatch")!;
    const key = "'quote-vendor-preferences:'";
    expect(request.indexOf(key)).toBeLessThan(request.indexOf("v_scope := private.resolve_xometry_beta_dispatch_scope_with_access"));
    expect(body(sql, "private.lock_quote_vendor_preferences_write")).toContain(key);
    for (const target of ["project", "job"]) {
      const setter = body(sql, `public.api_set_${target}_vendor_preferences`)!;
      expect(setter.indexOf(key)).toBeGreaterThan(0);
      expect(setter.indexOf(key)).toBeLessThan(setter.indexOf("v_allowed_vendors := coalesce("));
    }
    for (const table of ["org_vendor_configs", "project_vendor_preferences", "job_vendor_preferences"]) {
      expect(sql).toContain(`before insert or update or delete on public.${table}`);
    }
  });

  it("fences rollback with a separate exclusive-lock statement before its snapshot", () => {
    const key = "pg_catalog.hashtextextended('beta-vendor-dispatch-lifecycle', 0)";
    const request = body(sql, "private.request_beta_vendor_dispatch")!;
    expect(request).toContain(`pg_catalog.pg_advisory_xact_lock_shared(\n    ${key}`);
    expect(request.indexOf(key)).toBeLessThan(request.indexOf("private.lock_free_quote_capacity"));
    expect(rollback).toContain(`select pg_catalog.pg_advisory_xact_lock(\n  ${key}\n);`);
    expect(rollback.indexOf(key)).toBeLessThan(rollback.indexOf("do $ovd1179_rollback_quiescence$"));
  });

  it("is newer than every other migration and never enables provider metadata", () => {
    expect(readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql")).sort().at(-1)).toBe(migration);
    expect(sql).not.toMatch(/(?:insert into|update) private\.(?:quote_provider_admission_policies|provider_dispatch_envelope_reviews)\b/i);
    expect(read("docs/migration-drafts/ovd-723-contract.sql")).toContain(digest(body(sql, "public.api_authorize_xometry_beta_worker_dispatch")!));
  });
});
