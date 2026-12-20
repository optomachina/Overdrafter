import { randomUUID } from "node:crypto";
import { test, expect, type Browser } from "@playwright/test";
import { createFlagOnServer } from "./flag-on-dev-server";

const app = "http://127.0.0.1:8080";
const api = "http://127.0.0.1:54321";
const inbox = "http://127.0.0.1:54324";

// Use the disposable mailbox only. Never include messages, session URLs or
// passwords in assertions, attachments or traces.
async function recoveryLink(email: string) {
  let link: URL | undefined;
  await expect.poll(async () => {
    const response = await fetch(inbox + "/api/v1/search?query=" + encodeURIComponent('to:"' + email + '"'), {
      redirect: "error",
    });
    if (!response.ok) return false;
    const { messages } = await response.json();
    const id = messages?.[0]?.ID;
    if (typeof id !== "string" || !/^[a-z0-9_-]+$/i.test(id)) return false;
    const message = await fetch(inbox + "/api/v1/message/" + id, { redirect: "error" });
    if (!message.ok) return false;
    const body = (await message.json()).Text ?? "";
    const match = /https?:\/\/[^\s"'<>]+\/auth\/v1\/verify\?[^\s"'<>]+/.exec(body);
    if (!match) return false;
    const url = new URL(match[0].replaceAll("&amp;", "&"));
    if (url.origin !== api || url.pathname !== "/auth/v1/verify" ||
        url.searchParams.get("type") !== "recovery" || url.username || url.password) {
      throw new Error("Unexpected local confirmation target");
    }
    link = url;
    return true;
  }, { message: "A reset message arrived in the isolated mailbox", timeout: 25_000 }).toBe(true);
  return link!.href;
}

async function isolatedBrowser(browser: Browser) {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] }, serviceWorkers: "block", viewport: { width: 390, height: 844 },
  });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return url.origin === app || (url.origin === api && !url.pathname.startsWith("/functions/v1/"))
      ? route.continue() : route.abort();
  });
  return context;
}

test.use({ trace: "off", screenshot: "off", video: "off" });

const workspaces = process.env.GITHUB_ACTIONS === "true" ? ["web", "ios"] : [];
for (const workspace of workspaces) {
  test(`a ${workspace} buyer resets a password from the local inbox and signs in again`, async ({ browser }) => {
    test.setTimeout(150_000);
    const { createInboxBuyer } = await import("../../worker/test-support/synthetic-pack");
    const buyer = await createInboxBuyer();
    const marker = workspace === "ios" ? "&app=ios" : "";
    const replacement = "New9!" + randomUUID();
    const server = createFlagOnServer(8080, {
      VITE_APP_URL: app, VITE_SUPABASE_URL: api, VITE_SUPABASE_PUBLISHABLE_KEY: buyer.publishable,
      VITE_ENABLE_ENGINEERING_WORKBENCH: "0", VITE_ENABLE_FIXTURE_MODE: "0",
    });
    try {
      await server.start();
      const first = await isolatedBrowser(browser);
      try {
        const page = await first.newPage();
        await page.goto(app + "/?auth=forgot-password" + marker);
        await page.locator("#auth-email").fill(buyer.email);
        const sent = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/auth/v1/recover");
        await page.getByRole("button", { name: "Send reset link" }).click();
        expect((await sent).ok()).toBe(true);
        const link = await recoveryLink(buyer.email);
        try {
          await page.goto(link);
        } catch {
          throw new Error("Local reset link did not reach the app");
        }
        const update = page.getByRole("button", { name: "Update password" });
        await expect(update).toBeEnabled();
        const expectedApp = workspace === "ios" ? "ios" : null;
        expect(new URL(page.url()).searchParams.get("app") === expectedApp).toBe(true);
        await page.getByLabel("New password", { exact: true }).fill(replacement);
        await page.getByLabel("Confirm new password", { exact: true }).fill(replacement);
        const saved = page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === "/auth/v1/user");
        await update.click();
        expect((await saved).ok()).toBe(true);
        await expect.poll(() => {
          const url = new URL(page.url());
          return ["/", "/parts"].includes(url.pathname) && url.searchParams.get("app") === expectedApp;
        }, { message: "Password update returns to the original workspace" }).toBe(true);
      } finally {
        await first.close();
      }
      const previous = await fetch(api + "/auth/v1/token?grant_type=password", {
        method: "POST", redirect: "error",
        headers: { apikey: buyer.publishable, "Content-Type": "application/json" },
        body: JSON.stringify({ email: buyer.email, password: buyer.password }),
      });
      expect(previous.status).toBe(400);
      expect((await previous.json()).error_code).toBe("invalid_credentials");
      const fresh = await isolatedBrowser(browser);
      try {
        const page = await fresh.newPage();
        await page.goto(app + "/?auth=signin");
        await page.locator("#auth-email").fill(buyer.email);
        await page.locator("#auth-password").fill(replacement);
        const signed = page.waitForResponse((r) => r.request().method() === "POST" &&
          new URL(r.url()).pathname === "/auth/v1/token" && new URL(r.url()).searchParams.get("grant_type") === "password");
        await page.locator("form").getByRole("button", { name: /^Log in$/ }).click();
        expect((await signed).ok()).toBe(true);
        await expect(page.getByRole("button", { name: /open account menu/i })).toBeVisible();
      } finally {
        await fresh.close();
      }
    } finally {
      await server.stop();
    }
  });
}
