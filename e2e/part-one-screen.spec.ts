import type { Page, TestInfo } from "@playwright/test";
import { test, expect } from "./test";

// OVD-1227: part and assembly detail fit one screen. The document never scrolls; panes scroll inside.
const SCENARIOS = [
  ["part-quoted", "/parts/fx-job-quoted-a?fixture=client-quoted&debug=1"],
  ["assembly-quoted", "/assemblies/fx-job-quoted-a?fixture=client-quoted&debug=1"],
  ["part-needs-attention", "/parts/fx-job-needs-attention?fixture=client-needs-attention&debug=1"],
  ["part-comparison", "/parts/fx-job-comparison?fixture=client-comparison&debug=1"],
] as const;

const VIEWPORTS = [
  ["1440x900", { width: 1440, height: 900 }],
  ["1280x800", { width: 1280, height: 800 }],
  ["390x844", { width: 390, height: 844 }],
] as const;

// The fixture dev server serves the app entry lazily, so the first mount can be slow.
const APP_ENTRY_TIMEOUT_MS = 20_000;

async function openDetail(page: Page, route: string) {
  await page.goto(route);
  await page.locator("[data-client-shell]").waitFor();
  await expect(page.getByRole("tablist").last()).toBeVisible({ timeout: APP_ENTRY_TIMEOUT_MS });
}

async function documentMetrics(page: Page) {
  return page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    scrollWidth: document.documentElement.scrollWidth,
    innerHeight: window.innerHeight,
    clientWidth: document.documentElement.clientWidth,
    scrollY: window.scrollY,
  }));
}

async function expectInViewport(page: Page, selector: ReturnType<Page["locator"]>) {
  const box = await selector.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height);
}

async function attachScreenshot(page: Page, testInfo: TestInfo, name: string) {
  await testInfo.attach(name, { body: await page.screenshot(), contentType: "image/png" });
}

test.describe("one-screen part and assembly detail", { tag: "@fixture" }, () => {
  for (const [viewportName, viewport] of VIEWPORTS) {
    for (const [scenario, route] of SCENARIOS) {
      test(`${scenario} fits ${viewportName} without page scroll`, async ({ page }, testInfo) => {
        await page.setViewportSize(viewport);
        await openDetail(page, route);

        const metrics = await documentMetrics(page);
        expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight);
        expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
        expect(metrics.scrollY).toBe(0);
        // The primary workspace is a frame, not a scroller.
        await expect(page.locator('[data-workspace-scroll="primary"]')).toHaveCSS("overflow-y", "hidden");

        const quoteAction = page.getByRole("button", { name: "Quote", exact: true });
        await expectInViewport(page, quoteAction);
        await expectInViewport(page, page.getByRole("region", { name: "Part preview" }));

        if (viewport.width >= 1024) {
          await expectInViewport(page, page.getByRole("heading", { level: 1 }));
          await expectInViewport(page, page.getByRole("complementary", { name: "Part details" }));
          const status = page.locator("[data-part-status]");
          if (await status.count()) {
            await expectInViewport(page, status);
          }
          await expectInViewport(page, page.getByRole("tab", { name: "Quotes" }));
        } else {
          // Phone: segmented tabs, primary action in the bottom bar, 44px touch targets.
          for (const name of ["Overview", "Details", "Quote"]) {
            const tab = page.getByRole("tab", { name, exact: true });
            await expectInViewport(page, tab);
            expect((await tab.boundingBox())!.height).toBeGreaterThanOrEqual(44);
          }
          expect((await quoteAction.boundingBox())!.height).toBeGreaterThanOrEqual(44);
          expect((await page.getByRole("button", { name: "More part actions" }).boundingBox())!.height)
            .toBeGreaterThanOrEqual(44);
        }

        await attachScreenshot(page, testInfo, `${scenario}-${viewportName}.png`);
      });
    }
  }

  test("keeps every pane reachable inside the desktop frame", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openDetail(page, "/parts/fx-job-comparison?fixture=client-comparison&debug=1");

    const rail = page.getByRole("complementary", { name: "Part details" });
    await expect(rail.getByRole("heading", { name: "Part information" })).toBeAttached();
    await expect(rail.getByRole("button", { name: "Save request details" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Quote information" })).toBeVisible();

    await page.getByRole("tab", { name: "Activity" }).click();
    await expect(page.getByRole("region", { name: "Activity" })).toBeVisible();
    await page.getByRole("tab", { name: "Comments" }).click();
    await expect(page.getByLabel("Leave a comment")).toBeVisible();

    await page.getByRole("button", { name: "More part actions" }).click();
    await expect(page.getByRole("menuitem", { name: "Show version history" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Delete part" })).toBeVisible();
    await page.keyboard.press("Escape");

    const metrics = await documentMetrics(page);
    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight);
    await attachScreenshot(page, testInfo, "comparison-comments-1280x800.png");
  });

  test("opens the assembly route on its bill of materials when an import exists", async ({ page }, testInfo) => {
    test.skip(
      process.env.VITE_ENABLE_CAD_PACKAGE_IMPORT !== "1",
      "The imported-assembly fixture renders only with the CAD package import flag on.",
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDetail(page, "/assemblies/fx-job-quoted-a?fixture=client-quoted&debug=1");

    await expect(page.getByRole("tab", { name: "BOM" })).toHaveAttribute("aria-selected", "true");
    const bom = page.getByRole("region", { name: "Imported assembly" });
    await expect(bom.getByText("Test Fixture Assembly")).toBeVisible();
    await expect(bom.getByRole("table", { name: "Bill of materials" })).toBeVisible();
    await expect(bom.getByRole("listitem")).toHaveCount(1);

    const metrics = await documentMetrics(page);
    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight);
    await attachScreenshot(page, testInfo, "assembly-bom-1440x900.png");
  });
});
