import { expect, test } from "../test";

test("the CAD viewer offers View in AR for a sample model", async ({ page }) => {
  await page.goto("/dev/cad-ar");
  await expect(page.getByRole("heading", { name: "View in AR preview" })).toBeVisible();
  await expect(page.getByRole("button", { name: "View in AR" })).toBeVisible();
  await page.getByRole("button", { name: "View in AR" }).click();
  await expect(page.getByText(/AR needs Safari on iPhone/)).toBeVisible();
  await page.screenshot({ path: "e2e/journeys/artifacts/cad-view-in-ar.png", fullPage: true });
});
