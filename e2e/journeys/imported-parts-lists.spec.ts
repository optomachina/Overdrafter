import { test, expect } from "../test";
import type { Page } from "@playwright/test";
import { createFlagOnServer, FLAG_ON_SERVER_START_TIMEOUT_MS } from "./flag-on-dev-server";
import { serveTables, sourceJob, tables, type Tables } from "./synthetic-import-tables";

const server = createFlagOnServer(4186, { VITE_ENABLE_CAD_PACKAGE_IMPORT: "1" });
test.describe("imported parts in workspace lists", { tag: "@fixture" }, () => {
  test.beforeAll(async () => {
    test.setTimeout(FLAG_ON_SERVER_START_TIMEOUT_MS + 10_000);
    await server.start();
  });
  test.afterAll(async () => {
    await server.stop();
  });

  test("keeps missing package members visible on desktop and mobile after reload", async ({ page }) => {
    test.setTimeout(90_000);
    const report = { missing: [{ file: "subfolder/bracket.SLDPRT", kind: "part", list_only: true }] };
    const fixture = { ...tables, cad_imports: tables.cad_imports.map((row) => ({ ...row, report })) };
    await serveTables(page, () => fixture);
    await page.goto(`${server.origin}/assemblies/${sourceJob}?fixture=client-quoted`);
    const assembly = page.getByRole("region", { name: "Imported assembly", exact: true });
    const notice = assembly.getByRole("note", { name: "Missing from this upload" });
    await expect(notice).toContainText("bracket.SLDPRT");
    await expect(notice).not.toContainText("subfolder");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("earlier version");
    await expect(assembly.getByRole("table")).toBeVisible();
  });

  test("opens an imported assembly and its made/purchased children from the main lists", async ({ page }) => {
    test.setTimeout(90_000);
    await serveTables(page, () => tables);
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
    await expect(detail.getByRole("group", { name: "Part type" })).toBeVisible();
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
    await serveTables(page, () => fixture);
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
    await serveTables(page, () => fixture);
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
