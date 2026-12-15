import type { Page } from "@playwright/test";

// Synthetic CAD import tables for fixture-mode journeys. Only the import-table
// transport is synthetic; routing, queries and list/detail rendering are real.
export const sourceJob = "fx-job-quoted-a";
const rootVersion = "synthetic-root-version";
export const tables: Tables = {
  cad_imports: [{ id: "synthetic-import", job_id: sourceJob, root_item_version_id: rootVersion,
    created_at: "2026-12-01T00:00:00Z", status: "partial", report: {}, configuration_name: null }],
  item_versions: [
    { id: rootVersion, item_id: "synthetic-root", source_part_id: null },
    { id: "synthetic-child-version", item_id: "synthetic-child", source_part_id: null },
    { id: "synthetic-bought-version", item_id: "synthetic-bought", source_part_id: null },
  ],
  items: [
    { id: "synthetic-root", display_name: "Synthetic fixture assembly", kind: "assembly", is_purchased: false },
    { id: "synthetic-child", display_name: "Synthetic made bracket", part_number: "BR-1", kind: "part", is_purchased: false },
    { id: "synthetic-bought", display_name: "Synthetic purchased fastener", kind: "part", is_purchased: true },
  ],
  assembly_bom_lines: [
    { id: "synthetic-line-a", assembly_item_version_id: rootVersion, child_item_version_id: "synthetic-child-version", quantity: 2, is_bought_part: false, configuration_name: null },
    { id: "synthetic-line-b", assembly_item_version_id: rootVersion, child_item_version_id: "synthetic-bought-version", quantity: 4, is_bought_part: true, configuration_name: null },
  ],
};

export type Tables = Record<string, Record<string, unknown>[]>;

export async function serveTables(page: Page, current: () => Tables) {
  await page.route("**/rest/v1/**", async (route) => {
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "content-type": "application/json" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const url = new URL(route.request().url());
    const table = url.pathname.split("/").pop()!;
    let rows = [...(current()[table] ?? [])];
    for (const [column, value] of url.searchParams) {
      if (value.startsWith("eq.")) rows = rows.filter((row) => String(row[column]) === value.slice(3));
      if (value.startsWith("in.(")) {
        const ids = value.slice(4, -1).split(",");
        rows = rows.filter((row) => ids.includes(String(row[column])));
      }
    }
    await route.fulfill({ status: 200, headers, body: JSON.stringify(rows) });
  });
}
