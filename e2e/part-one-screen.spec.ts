import type { Page, TestInfo } from "@playwright/test";
import { test, expect } from "./test";
import { createFlagOnServer, FLAG_ON_SERVER_START_TIMEOUT_MS } from "./journeys/flag-on-dev-server";

const cadImportServer = createFlagOnServer(4187, { VITE_ENABLE_CAD_PACKAGE_IMPORT: "1" });

// OVD-1227: part and assembly detail fit one screen. The document never scrolls; panes scroll inside.
const SCENARIOS = [
  ["part-quoted", "/parts/fx-job-quoted-a?fixture=client-quoted&debug=1"],
  ["assembly-quoted", "/assemblies/fx-job-quoted-a?fixture=client-quoted&debug=1&importedFixture=1"],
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

/** An imported (or native) assembly opens on its BOM and gets the assembly rail instead of the part request form. */
async function isAssemblyView(page: Page) {
  return (await page.getByRole("tab", { name: "BOM" }).count()) > 0;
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

        const assembly = await isAssemblyView(page);
        const quoteAction = page.getByRole("button", { name: "Quote", exact: true });
        if (assembly) {
          // The assembly is never offered a disabled Quote of its own: either the quote gate is open, or no button.
          if (await quoteAction.count()) {
            await expect(quoteAction).toBeEnabled();
          }
        } else {
          await expectInViewport(page, quoteAction);
        }
        await expectInViewport(page, page.getByRole("region", { name: "Part preview" }));

        if (viewport.width >= 1024) {
          await expectInViewport(page, page.getByRole("heading", { level: 1 }));
          const rail = page.getByRole("complementary", { name: assembly ? "Assembly details" : "Part details" });
          await expectInViewport(page, rail);
          const status = page.locator("[data-part-status]");
          if (await status.count()) {
            await expectInViewport(page, status);
          }
          // The rail leads with the next step, or with the quote status card that carries it.
          const lead = rail.locator('[aria-label="Next step"], [aria-label="Quote status"], [aria-label="Automatic quote access"]').first();
          await expectInViewport(page, lead);
          await expectInViewport(page, page.getByRole("tablist").last());
        } else {
          // Phone: segmented tabs, actions in the bottom bar, 44px touch targets.
          for (const name of assembly ? ["Overview", "BOM"] : ["Overview", "Details", "Quote"]) {
            const tab = page.getByRole("tab", { name, exact: true });
            await expectInViewport(page, tab);
            expect((await tab.boundingBox())!.height).toBeGreaterThanOrEqual(44);
          }
          if (await quoteAction.count()) {
            expect((await quoteAction.boundingBox())!.height).toBeGreaterThanOrEqual(44);
          }
          expect((await page.getByRole("button", { name: "More part actions" }).boundingBox())!.height)
            .toBeGreaterThanOrEqual(44);
        }

        await attachScreenshot(page, testInfo, `${scenario}-${viewportName}.png`);
      });
    }
  }

  for (const [width, height, suffix] of [
    [390, 844, "&app=ios"],
    [390, 844, "&app=ios&embed=1"],
    [320, 670, "&app=ios&embed=1"],
    [390, 844, ""],
    [640, 920, ""],
  ] as const) {
    test(`keeps part type buttons clear of header actions at ${width} ${suffix || "web"}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openDetail(page, `/parts/fx-job-published?fixture=client-published&debug=1${suffix}`);
      const group = page.getByRole("group", { name: "Part type", exact: true });
      await expect(group).toHaveCount(1);
      await expect(page.getByRole("tabpanel", { name: "Overview" }).getByRole("group", { name: "Part type" })).toBeVisible();
      await expect(group.getByRole("button", { name: "Custom", exact: true })).toHaveAttribute("aria-pressed", "true");
      for (const name of ["Custom", "COTS", "Reference"]) {
        const control = group.getByRole("button", { name, exact: true });
        await expect(control).toBeInViewport({ ratio: 1 });
        await control.click({ trial: true });
        const bounds = await control.boundingBox();
        expect(Math.min(bounds!.height, bounds!.width)).toBeGreaterThanOrEqual(44);
      }
      for (const name of ["More part actions", "Open account menu"]) {
        await page.getByRole("button", { name, exact: true }).click({ trial: true });
      }
      const metrics = await documentMetrics(page);
      expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight);
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
    });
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

  test("always gives Needs specification review a step that opens the request details", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openDetail(page, "/parts/fx-job-needs-attention?fixture=client-needs-attention&debug=1");

    const next = page.getByRole("complementary", { name: "Part details" }).getByRole("region", { name: "Next step" });
    await expect(next).toContainText("Needs specification review");
    await next.getByRole("button", { name: "Review specification" }).click();
    await expect(page.locator("#part-request-details :focus")).toHaveCount(1);
    await attachScreenshot(page, testInfo, "needs-spec-review-1280x800.png");
  });

  // The imported-assembly fixture renders only with the CAD package import flag on.
  test.describe("with CAD package import on", () => {
    test.beforeAll(async () => {
      test.setTimeout(FLAG_ON_SERVER_START_TIMEOUT_MS + 10_000);
      await cadImportServer.start();
    });
    test.afterAll(async () => {
      await cadImportServer.stop();
    });

    for (const [viewportName, viewport] of VIEWPORTS) {
      test(`assembly page opens on its BOM with an assembly rail at ${viewportName}`, async ({ page }, testInfo) => {
        await page.setViewportSize(viewport);
        await openDetail(
          page,
          `${cadImportServer.origin}/assemblies/fx-job-quoted-a?fixture=client-quoted&debug=1&importedFixture=1`,
        );

        await expect(page.getByRole("tab", { name: "BOM" })).toHaveAttribute("aria-selected", "true");
        const bom = page.getByRole("region", { name: "Imported assembly" });
        await expect(bom.getByText("Test Fixture Assembly")).toBeVisible();
        await expect(bom.getByRole("table", { name: "Bill of materials" })).toBeVisible();
        await expect(bom.getByRole("listitem")).toHaveCount(1);
        // No part request form, no empty "Used in", and no disabled Quote for the assembly (the fixture's quote
        // access is unverified, so the gate is closed).
        await expect(page.getByRole("heading", { name: "Part information" })).toHaveCount(0);
        await expect(page.getByText("Used in", { exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Quote", exact: true })).toHaveCount(0);

        if (viewport.width >= 1024) {
          const rail = page.getByRole("complementary", { name: "Assembly details" });
          const summary = rail.getByRole("region", { name: "Assembly summary" });
          await expect(summary).toContainText("Test Fixture Assembly");
          await expect(summary).toContainText("18 parts");
          await expect(summary).toContainText("12 parts");
        }

        // The request editor stays reachable, one tab away, not as an empty form beside the assembly.
        await page.getByRole("tab", { name: "Request", exact: true }).click();
        await expect(page.getByRole("heading", { name: "Part information" })).toBeVisible();
        await page.getByRole("tab", { name: "BOM", exact: true }).click();

        const metrics = await documentMetrics(page);
        expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight);
        expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
        await attachScreenshot(page, testInfo, `assembly-bom-${viewportName}.png`);
      });
    }
  });
});
