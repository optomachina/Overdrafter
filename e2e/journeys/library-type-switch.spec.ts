import type { Locator, Page } from "@playwright/test";
import { test, expect } from "../test";

// OVD-1258: the rail is Projects · Library, and the Library switches between its
// Parts and Assemblies types with a PARTS | ASSEMBLIES control. The client-quoted
// fixture holds one part (FX-101) and no assemblies.
const FIXTURE = "fixture=client-quoted&debug=1";
const PART = "FX-101 rev A";

async function open(page: Page, route: string) {
  await page.goto(route);
  await page.locator("[data-client-shell]").waitFor();
}

async function expectCurrent(nav: Locator, current: string, other: string) {
  await expect(nav.getByRole("link", { name: current, exact: true })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: other, exact: true })).not.toHaveAttribute("aria-current", "page");
}

test.describe("Library rail and type switch", { tag: "@fixture" }, () => {
  test("the rail opens the Library and the type switch moves between Parts and Assemblies", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, `/projects?${FIXTURE}`);

    const rail = page.getByRole("navigation", { name: "Primary" });
    await expectCurrent(rail, "Projects", "Library");
    await rail.getByRole("link", { name: "Library", exact: true }).click();

    await expect(page).toHaveURL(/\/parts\?/);
    await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
    const types = page.getByRole("navigation", { name: "Item type" });
    await expectCurrent(types, "Parts", "Assemblies");
    await expectCurrent(rail, "Library", "Projects");
    await expect(page.getByText("Search parts", { exact: true })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: PART })).toHaveCount(1);
    await page.screenshot({ path: test.info().outputPath("library-parts.png") });

    await types.getByRole("link", { name: "Assemblies", exact: true }).click();
    await expect(page).toHaveURL(/\/assemblies\?/);
    await expectCurrent(types, "Assemblies", "Parts");
    await expectCurrent(rail, "Library", "Projects");
    await expect(page.getByText("Search assemblies", { exact: true })).toBeVisible();
    await expect(page.getByText("No assemblies yet", { exact: true })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: PART })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("library-assemblies.png") });

    // The chosen type is the route, so a reload keeps it and Back returns to Parts.
    await page.reload();
    await page.locator("[data-client-shell]").waitFor();
    await expectCurrent(page.getByRole("navigation", { name: "Item type" }), "Assemblies", "Parts");
    await page.goBack();
    await expect(page).toHaveURL(/\/parts\?/);
    await expectCurrent(page.getByRole("navigation", { name: "Item type" }), "Parts", "Assemblies");
    await expect(page.getByRole("listitem").filter({ hasText: PART })).toHaveCount(1);
  });

  test("the iOS collections row keeps Library current across both types and keeps app mode", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, `/projects?${FIXTURE}&app=ios`);

    const collections = page.getByRole("navigation", { name: "Collections" });
    await expectCurrent(collections, "Projects", "Library");
    await collections.getByRole("link", { name: "Library", exact: true }).click();
    await expect(page).toHaveURL(/\/parts\?.*app=ios/);
    await expectCurrent(collections, "Library", "Projects");

    const types = page.getByRole("navigation", { name: "Item type" });
    await types.getByRole("link", { name: "Assemblies", exact: true }).click();
    await expect(page).toHaveURL(/\/assemblies\?.*app=ios/);
    await expectCurrent(types, "Assemblies", "Parts");
    await expectCurrent(collections, "Library", "Projects");
    await page.screenshot({ path: test.info().outputPath("library-ios-assemblies.png") });
  });
});
