import { test, expect } from "../test";
import type { Page } from "@playwright/test";
import { createFlagOnServer, FLAG_ON_SERVER_START_TIMEOUT_MS } from "./flag-on-dev-server";
import { filterRows } from "./synthetic-import-tables";

const server = createFlagOnServer(4187, { VITE_ENABLE_CAD_PACKAGE_IMPORT: "1" });
const sourceJob = "fx-job-needs-attention";
const rootVersion = "synthetic-root-version";

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

const parts = [
  { key: "bracket", name: "Synthetic made bracket", partNumber: "BR-1", bought: false, quantity: 2 },
  { key: "fastener", name: "Synthetic purchased fastener", partNumber: null, bought: true, quantity: 8 },
  { key: "motor", name: "SYNTHETIC MOTOR, PLACEHOLDER", partNumber: null, bought: false, quantity: 1 },
  { key: "battery", name: "SYNTHETIC BATTERY, PLACEHOLDER", partNumber: null, bought: false, quantity: 1 },
  { key: "plate", name: "Synthetic base plate", partNumber: "BP-9", bought: false, quantity: 1 },
];

function buildTables(): Tables {
  return {
    cad_imports: [{ id: "synthetic-import", job_id: sourceJob, root_item_version_id: rootVersion, created_at: "2026-12-01T00:00:00Z", status: "succeeded", report: {}, configuration_name: null }],
    item_versions: [
      { id: rootVersion, item_id: "synthetic-root", source_part_id: null },
      ...parts.map((part) => ({ id: `${part.key}-version`, item_id: `synthetic-${part.key}`, source_part_id: null })),
    ],
    items: [
      { id: "synthetic-root", display_name: "Synthetic panel assembly", kind: "assembly", is_purchased: false },
      ...parts.map((part) => ({ id: `synthetic-${part.key}`, display_name: part.name, part_number: part.partNumber, kind: "part", is_purchased: part.bought })),
    ],
    assembly_bom_lines: parts.map((part) => ({
      id: `line-${part.key}`, assembly_item_version_id: rootVersion, child_item_version_id: `${part.key}-version`,
      quantity: part.quantity, is_bought_part: part.bought, configuration_name: null,
    })),
  };
}

/** Only the import-table transport is synthetic; routing, queries and the part panel are real. */
async function serveTables(page: Page, tables: Tables, writes: { itemId: string; selection: string }[]) {
  await page.route("**/rest/v1/**", async (route) => {
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "content-type": "application/json" };
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const url = new URL(request.url());
    const name = url.pathname.split("/").pop()!;
    if (url.pathname.includes("/rpc/")) {
      if (name !== "api_set_custom_or_cots") return route.fulfill({ status: 200, headers, body: "null" });
      const body = request.postDataJSON() as { p_selection: string; p_item_id: string };
      writes.push({ itemId: body.p_item_id, selection: body.p_selection });
      const item = tables.items.find((row) => row.id === body.p_item_id);
      if (item) item.custom_or_cots_override = body.p_selection;
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ selection: body.p_selection, itemId: body.p_item_id }) });
    }
    await route.fulfill({ status: 200, headers, body: JSON.stringify(filterRows(tables[name] ?? [], url.searchParams)) });
  });
}

test.describe("assembly part panel", { tag: "@fixture" }, () => {
  test.beforeAll(async () => {
    test.setTimeout(FLAG_ON_SERVER_START_TIMEOUT_MS + 10_000);
    await server.start();
  });
  test.afterAll(async () => {
    await server.stop();
  });

  test("the iPhone assembly and selected part link to each other in app mode", async ({ page }) => {
    await serveTables(page, buildTables(), []);
    await page.setViewportSize({ width: 390, height: 844 });
    const assembly = `/assemblies/${sourceJob}`;
    const row = page.getByRole("table", { name: "Bill of materials" }).getByText("Synthetic made bracket");
    const panel = page.getByRole("complementary", { name: "Part panel" });
    const detail = page.getByRole("region", { name: "Imported part detail" });

    // This server needs fixture auth on every screen. Production links must omit it.
    await page.goto(`${server.origin}${assembly}?app=ios&fixture=client-uploaded-step`);
    await row.click();
    const target = `${assembly}?item=synthetic-bracket&app=ios`;
    await expect(panel.getByRole("link", { name: "Open part page" })).toHaveAttribute("href", target);
    await page.goto(`${server.origin}${target}&fixture=client-uploaded-step`);
    await expect(detail).toBeVisible();
    await row.click();
    await expect(panel.getByRole("link", { name: "Back to assembly" })).toHaveAttribute("href", `${assembly}?app=ios`);
  });

  test("row click opens the panel; Ctrl and Shift select; bulk sets Reference; Review parts steps through", async ({ page }) => {
    test.setTimeout(120_000);
    const tables = buildTables();
    const writes: { itemId: string; selection: string }[] = [];
    await serveTables(page, tables, writes);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${server.origin}/assemblies/${sourceJob}?fixture=client-uploaded-step`);

    const table = page.getByRole("table", { name: "Bill of materials" });
    await expect(table.getByRole("row", { name: /Synthetic made bracket/ })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("01-table.png") });

    await table.getByText("SYNTHETIC MOTOR, PLACEHOLDER").click();
    const panel = page.getByRole("complementary", { name: "Part panel" });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("SYNTHETIC MOTOR, PLACEHOLDER");
    await expect(panel.getByRole("link", { name: "Back to assembly" })).toBeVisible();
    await expect(panel.getByRole("link", { name: "Open part page" })).toHaveAttribute("href", new RegExp(`/assemblies/${sourceJob}\\?item=synthetic-motor`));
    await expect(panel).toContainText("Suggested: Reference");
    expect(writes).toHaveLength(0);
    await page.screenshot({ path: test.info().outputPath("02-panel.png") });
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);

    await table.getByRole("checkbox", { name: "Select Synthetic made bracket" }).check();
    const bulk = page.getByLabel("Bulk actions");
    await table.getByText("Synthetic base plate").click({ modifiers: ["ControlOrMeta"] });
    await expect(panel).toHaveCount(0);
    await expect(bulk).toContainText("3 selected");
    await bulk.getByRole("button", { name: "Clear selection" }).click();
    await expect(bulk).toHaveCount(0);

    // Rows are listed alphabetically: base plate, battery, bracket, motor, fastener.
    await table.getByRole("checkbox", { name: "Select Synthetic base plate" }).check();
    await table.getByText("Synthetic made bracket").click({ modifiers: ["Shift"] });
    await expect(bulk).toContainText("3 selected");
    await expect(panel).toHaveCount(0);
    await bulk.getByRole("button", { name: "Clear selection" }).click();

    await table.getByRole("checkbox", { name: "Select SYNTHETIC BATTERY, PLACEHOLDER" }).check();
    await table.getByText("SYNTHETIC MOTOR, PLACEHOLDER").click({ modifiers: ["ControlOrMeta"] });
    await expect(bulk).toContainText("2 selected");
    await page.screenshot({ path: test.info().outputPath("03-multi-select.png") });

    await expect(bulk.getByRole("button", { name: /placeholder parts to Reference/ })).toContainText("2 placeholder");
    await bulk.getByRole("button", { name: "Reference", exact: true }).click();
    await expect.poll(() => writes.length).toBe(2);
    expect(writes.every((write) => write.selection === "reference")).toBe(true);
    expect(writes.map((write) => write.itemId).sort()).toEqual(["synthetic-battery", "synthetic-motor"]);
    await expect(table.getByRole("row", { name: /SYNTHETIC MOTOR/ }).getByRole("button", { name: "Reference" })).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: test.info().outputPath("04-after-bulk-reference.png") });

    await page.getByRole("button", { name: "Review parts" }).click();
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("1 of");
    await page.screenshot({ path: test.info().outputPath("05-review-parts.png") });
    await panel.getByRole("button", { name: "Next part" }).click();
    await expect(panel).toContainText("2 of");
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);
  });
});
