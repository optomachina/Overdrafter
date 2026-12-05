import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The staged pgTAP runner copies supabase/tests only, so the OVD-1171 suite re-applies the
// migration through a fixture copy. The copy must stay byte-identical to the migration.
describe("OVD-1171 pgTAP apply fixture", () => {
  it("is byte-identical to the migration", () => {
    const migration = readFileSync("supabase/migrations/20261204230000_ovd1171_request_details_saved_marker.sql", "utf8");
    const fixture = readFileSync("supabase/tests/fixtures/ovd1171_apply.inc", "utf8");
    expect(fixture).toBe(migration);
  });
});
