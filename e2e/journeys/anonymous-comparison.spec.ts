import { expect, test } from "../test";

test.describe("Sample part comparison", { tag: "@fixture" }, () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("the part views, quote table and decision record stay usable without an account", async ({ page }) => {
    await page.goto("/?fixture=landing-anonymous&embed=1");
    await page.getByRole("button", { name: "Top", exact: true }).tap();
    const view = page.getByRole("img", { name: /Top view showing two slots/ });
    await expect(view).toBeVisible();
    await view.evaluate((image: HTMLImageElement) => image.decode());
    await page.getByRole("link", { name: "Try the example" }).tap();

    const record = page.getByRole("region", { name: "How it works" });
    const apex = page.getByRole("button", { name: "Select Apex CNC example" });
    await apex.focus();
    await expect(record).toContainText("Mesa Precision");
    await page.keyboard.press("Enter");
    await expect(record).toContainText("$487.00 · 12 working days");

    // Recharts must keep the point mounted between pointer down and click, even as the row blurs.
    const points = page.locator(".recharts-scatter-symbol");
    await expect(points).toHaveCount(6);
    await points.first().click();
    await expect(record).toContainText("Northline Manufacturing");
    await expect(record).toContainText("$445.00 · 16 working days");
    await points.last().tap();
    await expect(record).toContainText("Summit Prototype");
    await expect(record).toContainText("$690.00 · 5 working days");
    await expect(page.getByRole("button", { name: "Select Summit Prototype example" }))
      .toHaveAttribute("aria-pressed", "true");
  });
});
