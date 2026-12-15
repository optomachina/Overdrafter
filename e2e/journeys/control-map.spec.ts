import { test, expect } from "../test";
import type { Page } from "@playwright/test";
import { createFlagOnServer, FLAG_ON_SERVER_START_TIMEOUT_MS } from "./flag-on-dev-server";

const server = createFlagOnServer(4187, { VITE_ENABLE_CAD_PACKAGE_IMPORT: "1" });
const sourceJob = "fx-job-quoted-a";
const rootVersion = "synthetic-root-version";
const tables: Tables = {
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

type Tables = Record<string, Record<string, unknown>[]>;

/** Only the import-table transport is synthetic; routing, queries and list/detail rendering are real. */
async function serveTables(page: Page, current: () => Tables) {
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

test.describe("control map", { tag: "@fixture" }, () => {
  test.beforeAll(async () => { test.setTimeout(FLAG_ON_SERVER_START_TIMEOUT_MS + 10_000); await server.start(); });
  test.afterAll(async () => { await server.stop(); });
  test.beforeEach(async () => { test.setTimeout(90_000); });

  test("control made-part-row", async ({ page }) => {
    await page.goto(`${server.origin}/parts?fixture=client-quoted`);
    const row = page.locator('[data-control-id="made-part-row"]').filter({ hasText: "FX-101" }).first();
    await expect(row).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("before.png") });
    const before = page.url();
    try {
      await row.click();
      await expect(page).toHaveURL(/\/parts\/fx-job-quoted-a/);
      expect(page.url()).not.toBe(before);
    } finally {
      await page.screenshot({ path: test.info().outputPath("after.png") });
    }
  });

  test("control imported-part-row", async ({ page }) => {
    await serveTables(page, () => tables);
    await page.goto(`${server.origin}/parts?fixture=client-quoted`);
    const row = page.locator('[data-control-id="imported-part-row"]').filter({ hasText: "Synthetic made bracket" });
    await expect(row).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("before.png") });
    const before = page.url();
    try {
      await row.click();
      await expect(page).toHaveURL(/item=synthetic-child/);
      expect(page.url()).not.toBe(before);
      await expect(page.getByRole("region", { name: "Imported part detail" }).getByRole("heading", { name: "Synthetic made bracket" })).toBeVisible();
    } finally {
      await page.screenshot({ path: test.info().outputPath("after.png") });
    }
  });

  test("control assembly-row", async ({ page }) => {
    await serveTables(page, () => tables);
    await page.goto(`${server.origin}/assemblies?fixture=client-quoted`);
    const row = page.locator('[data-control-id="assembly-row"]').filter({ hasText: "Synthetic fixture assembly" });
    await expect(row).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("before.png") });
    const before = page.url();
    try {
      await row.click();
      await expect(page).toHaveURL(/\/assemblies\/fx-job-quoted-a/);
      expect(page.url()).not.toBe(before);
    } finally {
      await page.screenshot({ path: test.info().outputPath("after.png") });
    }
  });

  test("control review-parts", async ({ page }) => {
    await page.goto(`${server.origin}/assemblies/fx-job-needs-attention?fixture=client-needs-attention&importedFixture=1`);
    const bom = page.getByRole("tab", { name: "BOM" });
    await expect(bom).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Comments" }).click();
    await expect(bom).toHaveAttribute("aria-selected", "false");
    await page.screenshot({ path: test.info().outputPath("before.png") });
    try {
      await page.locator('[data-control-id="review-parts"]').click();
      await expect(bom).toHaveAttribute("aria-selected", "true");
    } finally {
      await page.screenshot({ path: test.info().outputPath("after.png") });
    }
  });
});
