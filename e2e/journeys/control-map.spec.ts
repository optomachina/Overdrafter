import { test, expect } from "../test";
import type { Locator, Page } from "@playwright/test";
import { createFlagOnServer, FLAG_ON_SERVER_START_TIMEOUT_MS } from "./flag-on-dev-server";
import { serveTables, tables } from "./synthetic-import-tables";

const server = createFlagOnServer(4188, { VITE_ENABLE_CAD_PACKAGE_IMPORT: "1" });

/** Screenshot before, act, assert the outcome, screenshot after (also on failure). */
async function clickAndCapture(page: Page, control: Locator, assertOutcome: () => Promise<void>) {
  await expect(control).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("before.png") });
  try {
    await control.click();
    await assertOutcome();
  } finally {
    await page.screenshot({ path: test.info().outputPath("after.png") });
  }
}

/** A row control must move the page: the URL changes and matches the destination. */
async function clickRow(page: Page, control: Locator, destination: RegExp) {
  const before = page.url();
  await clickAndCapture(page, control, async () => {
    await expect(page).toHaveURL(destination);
    expect(page.url()).not.toBe(before);
  });
}

test.describe("control map", { tag: "@fixture" }, () => {
  test.beforeAll(async () => { test.setTimeout(FLAG_ON_SERVER_START_TIMEOUT_MS + 10_000); await server.start(); });
  test.afterAll(async () => { await server.stop(); });
  test.beforeEach(async () => { test.setTimeout(90_000); });

  test("control made-part-row", async ({ page }) => {
    await page.goto(`${server.origin}/parts?fixture=client-quoted`);
    await clickRow(page, page.locator('[data-control-id="made-part-row"]').filter({ hasText: "FX-101" }).first(), /\/parts\/fx-job-quoted-a/);
  });

  test("control imported-part-row", async ({ page }) => {
    await serveTables(page, () => tables);
    await page.goto(`${server.origin}/parts?fixture=client-quoted`);
    const before = page.url();
    await clickAndCapture(page, page.locator('[data-control-id="imported-part-row"]').filter({ hasText: "Synthetic made bracket" }), async () => {
      await expect(page).toHaveURL(/item=synthetic-child/);
      expect(page.url()).not.toBe(before);
      await expect(page.getByRole("region", { name: "Imported part detail" }).getByRole("heading", { name: "Synthetic made bracket" })).toBeVisible();
    });
  });

  test("control assembly-row", async ({ page }) => {
    await serveTables(page, () => tables);
    await page.goto(`${server.origin}/assemblies?fixture=client-quoted`);
    await clickRow(page, page.locator('[data-control-id="assembly-row"]').filter({ hasText: "Synthetic fixture assembly" }), /\/assemblies\/fx-job-quoted-a/);
  });

  test("control review-parts", async ({ page }) => {
    await page.goto(`${server.origin}/assemblies/fx-job-needs-attention?fixture=client-needs-attention&importedFixture=1`);
    const bom = page.getByRole("tab", { name: "BOM" });
    await expect(bom).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Comments" }).click();
    await expect(bom).toHaveAttribute("aria-selected", "false");
    await clickAndCapture(page, page.locator('[data-control-id="review-parts"]'), async () => {
      await expect(bom).toHaveAttribute("aria-selected", "true");
    });
  });
});
