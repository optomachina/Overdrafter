import { expect, test } from "../test";

test.describe("password recovery without a session", { tag: "@fixture" }, () => {
  for (const app of ["", "&app=ios"]) {
    test(`retains focus across a resize and restarts in the same browser (${app ? "iPhone" : "web"})`, async ({ page, baseURL }) => {
      const resets: string[] = [];
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith("/auth/v1/recover")) resets.push(route.request().method());
        return url.origin === new URL(baseURL!).origin ? route.continue() : route.abort();
      });

      const phone = { width: 390, height: 844 };
      const desktop = { width: 1440, height: 900 };
      await page.setViewportSize(app ? phone : desktop);
      await page.goto(`/signin?mode=recovery${app}&stale=discard#discard`);
      await expect(page.locator("#auth-password")).toHaveCount(1);
      await expect(page.locator("#auth-confirm-password")).toHaveCount(1);
      const password = page.getByLabel("New password", { exact: true });
      const confirmation = page.getByLabel("Confirm new password", { exact: true });
      await expect(password).toHaveCount(1);
      await expect(confirmation).toHaveCount(1);
      const restart = page.getByRole("button", { name: "Request a new reset link" });
      await expect(restart).toBeInViewport();
      await expect(page.getByRole("link", { name: "Back to log in" })).toHaveAttribute("href", `/?auth=signin${app}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await confirmation.fill("test-only");
      await password.fill("test-only");
      await page.setViewportSize(app ? desktop : phone);
      await expect(password).toBeVisible();
      await expect(password).toBeFocused();
      await expect(password).toHaveValue("test-only");
      await expect(confirmation).toHaveValue("test-only");
      await expect(page.getByRole("button", { name: "Update password" })).toBeDisabled();

      await restart.click();
      await expect(page).toHaveURL(new URL(`/?auth=forgot-password${app}`, baseURL).href);
      await expect(page.getByRole("button", { name: "Send reset link" })).toBeVisible();
      expect(resets).toEqual([]);
    });
  }
});
