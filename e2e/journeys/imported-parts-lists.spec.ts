import { test, expect } from "../test";
import { createFlagOnServer, FLAG_ON_SERVER_START_TIMEOUT_MS } from "./flag-on-dev-server";

const server = createFlagOnServer(4186, { VITE_ENABLE_CAD_PACKAGE_IMPORT: "1" });
const sourceJob = "fx-job-quoted-a";
const rootVersion = "synthetic-root-version";
const tables: Record<string, Record<string, unknown>[]> = {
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

test.describe("imported parts in workspace lists", { tag: "@fixture" }, () => {
  test.beforeAll(async () => {
    test.setTimeout(FLAG_ON_SERVER_START_TIMEOUT_MS + 10_000);
    await server.start();
  });
  test.afterAll(() => server.stop());

  test("opens an imported assembly and its made/purchased children from the main lists", async ({ page }) => {
    test.setTimeout(90_000);
    // Only the import-table transport is synthetic; routing, queries and list/detail rendering are real.
    await page.route("**/rest/v1/**", async (route) => {
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "content-type": "application/json" };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      const url = new URL(route.request().url());
      const table = url.pathname.split("/").pop()!;
      let rows = [...(tables[table] ?? [])];
      for (const [column, value] of url.searchParams) {
        if (value.startsWith("eq.")) rows = rows.filter((row) => String(row[column]) === value.slice(3));
        if (value.startsWith("in.(")) {
          const ids = value.slice(4, -1).split(",");
          rows = rows.filter((row) => ids.includes(String(row[column])));
        }
      }
      await route.fulfill({ status: 200, headers, body: JSON.stringify(rows) });
    });
    await page.goto(`${server.origin}/assemblies?fixture=client-quoted`);
    const assembly = page.getByRole("listitem").filter({ hasText: "Synthetic fixture assembly" });
    await expect(assembly).toHaveCount(1);
    await expect(assembly.getByRole("link")).toHaveAttribute("href", `/assemblies/${sourceJob}?fixture=client-quoted`);
    await expect(page.getByRole("button", { name: "Show purchased" })).toHaveCount(0);

    await page.goto(`${server.origin}/parts?fixture=client-quoted`);
    const made = page.getByRole("listitem").filter({ hasText: "Synthetic made bracket" });
    await expect(made).toHaveCount(1);
    await expect(page.getByRole("listitem")).toHaveCount(1);
    await expect(made.getByRole("checkbox")).toHaveCount(0);
    await expect(made.getByRole("link", { name: "Synthetic fixture assembly", exact: true })).toBeVisible();
    await expect(page.getByText("Synthetic purchased fastener", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Show purchased" }).click();
    await expect(page).toHaveURL(/purchased=show/);
    await expect(page.getByText("Synthetic purchased fastener", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Show purchased" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Synthetic purchased fastener", { exact: true })).toBeVisible();
    await made.getByRole("link", { name: /Synthetic made bracket/ }).click();
    await expect(page).toHaveURL(new RegExp(`/assemblies/${sourceJob}\\?item=synthetic-child&fixture=client-quoted`));
    const detail = page.getByRole("region", { name: "Imported part detail" });
    await expect(detail.getByRole("heading", { name: "Synthetic made bracket" })).toBeVisible();
    await expect(detail).toContainText("BR-1");
    await expect(detail).toContainText("Used in Synthetic fixture assembly");
    await expect(detail.getByRole("group", { name: "Custom or COTS" })).toBeVisible();
    await expect(detail.getByRole("button", { name: "Custom" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("row", { selected: true })).toContainText("Synthetic made bracket");
    await expect(page.getByRole("row", { selected: true }).getByRole("button", { name: "Custom" })).toHaveAttribute("aria-pressed", "true");
  });

  test("a Custom override shows a purchased import in the parts list", async ({ page }) => {
    test.setTimeout(90_000);
    const fixture = {
      ...tables,
      items: tables.items.map((row) => row.id === "synthetic-bought" ? { ...row, custom_or_cots_override: "custom" } : row),
    };
    await page.route("**/rest/v1/**", async (route) => {
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "content-type": "application/json" };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      const url = new URL(route.request().url());
      const table = url.pathname.split("/").pop()!;
      let rows = [...(fixture[table] ?? [])];
      for (const [column, value] of url.searchParams) {
        if (value.startsWith("eq.")) rows = rows.filter((row) => String(row[column]) === value.slice(3));
        if (value.startsWith("in.(")) {
          const ids = value.slice(4, -1).split(",");
          rows = rows.filter((row) => ids.includes(String(row[column])));
        }
      }
      await route.fulfill({ status: 200, headers, body: JSON.stringify(rows) });
    });
    await page.goto(`${server.origin}/parts?fixture=client-quoted`);
    await expect(page.getByText("Synthetic purchased fastener", { exact: true })).toBeVisible();
    await expect(page.getByText("Synthetic made bracket", { exact: true })).toBeVisible();
  });

  test("a STEP import lists by its structure: assembly root under Assemblies, single-part root under Parts", async ({ page }) => {
    test.setTimeout(90_000);
    const stepImport = (kind: "assembly" | "part", name: string) => ({
      ...tables,
      items: [{ id: "synthetic-root", display_name: name, kind, is_purchased: false }],
      assembly_bom_lines: [],
    });
    let fixture = stepImport("assembly", "Synthetic STEP gearbox");
    await page.route("**/rest/v1/**", async (route) => {
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "content-type": "application/json" };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      const url = new URL(route.request().url());
      const table = url.pathname.split("/").pop()!;
      let rows = [...(fixture[table] ?? [])];
      for (const [column, value] of url.searchParams) {
        if (value.startsWith("eq.")) rows = rows.filter((row) => String(row[column]) === value.slice(3));
        if (value.startsWith("in.(")) {
          const ids = value.slice(4, -1).split(",");
          rows = rows.filter((row) => ids.includes(String(row[column])));
        }
      }
      await route.fulfill({ status: 200, headers, body: JSON.stringify(rows) });
    });
    // The fixture job has no native assembly file, so only the imported root kind can make it an assembly.
    await page.goto(`${server.origin}/assemblies?fixture=client-quoted`);
    const gearbox = page.getByRole("listitem").filter({ hasText: "Synthetic STEP gearbox" });
    await expect(gearbox).toHaveCount(1);
    await gearbox.screenshot({ path: test.info().outputPath("step-assembly-under-assemblies.png") });
    await page.goto(`${server.origin}/parts?fixture=client-quoted`);
    await expect(page.getByText("Synthetic STEP gearbox", { exact: true })).toHaveCount(0);

    fixture = stepImport("part", "Synthetic STEP bracket");
    await page.goto(`${server.origin}/parts?fixture=client-quoted`);
    const bracket = page.getByRole("listitem").filter({ hasText: "Synthetic STEP bracket" });
    await expect(bracket).toHaveCount(1);
    await bracket.screenshot({ path: test.info().outputPath("step-part-under-parts.png") });
    await page.goto(`${server.origin}/assemblies?fixture=client-quoted`);
    await expect(page.getByText("No assemblies yet")).toBeVisible();
    await expect(page.getByText("Upload an assembly with its parts to see it here.")).toBeVisible();
  });
});
