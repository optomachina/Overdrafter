import { fileURLToPath } from "node:url";
import type { Locator, Page, Route } from "@playwright/test";
import { test, expect } from "../test";
import { revokeFriendsReleaseAccess, seedFriendsReleasePart } from "./friends-release-seed.mjs";

// OVD-1011: authenticated real-stack lane, deliberately NOT @fixture. No worker or vendor calls.
// seed:dev supplies the synthetic published-package path; this test gives a copy to its own upload.
const PART_URL = /\/parts\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:[?#]|$)/i;
const commerce = /\b(?:re)?order(?:s|ed|ing)?\b|\bcheck\s*out\b|\bcart\b|\bpay(?:ments?)?\b|\bpurchases?\b|\bbuy\b|\bPO\b/i;

async function noCommerce(page: Page) {
  // Disabled and hidden controls count, including the legacy "Review order" button.
  for (const role of ["button", "link", "menuitem"] as const) {
    await expect.soft(page.getByRole(role, { name: commerce, includeHidden: true })).toHaveCount(0, { timeout: 1_000 });
  }
}

async function saveDetails(page: Page) {
  const saved = page.waitForResponse((response) =>
    response.url().endsWith("/rpc/api_update_client_part_request") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Save request details" }).click();
  expect((await saved).ok()).toBe(true);
  await expect(page.getByText("Request details updated.", { exact: true })).toBeVisible();
}

// Capture the accepted option ID, not just the optimistic row highlight.
async function choosePublished(page: Page, row: Locator, input: "mouse" | "keyboard") {
  const key = await row.getAttribute("data-quote-key");
  const [saved] = await Promise.all([
    page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/rest/v1/rpc/api_select_quote_option" &&
      response.request().method() === "POST"),
    input === "keyboard" ? row.press("Enter") : row.getByRole("cell").first().click(),
  ]);
  expect(saved.ok()).toBe(true);
  const { p_package_id: packageId, p_option_id: optionId } = saved.request().postDataJSON();
  expect(key).toBe(`published:${optionId}`);
  const id = await saved.json();
  await expect(page.getByText("Selected quote updated.", { exact: true })).toBeVisible();
  return { id, package_id: packageId, option_id: optionId };
}

async function reloadChoice(page: Page, choice: Awaited<ReturnType<typeof choosePublished>>) {
  const [read] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === "GET" && url.pathname === "/rest/v1/client_selections" &&
        Boolean(url.searchParams.get("package_id")?.includes(choice.package_id));
    }),
    page.reload(),
  ]);
  expect(read.ok()).toBe(true);
  const records: { package_id: string }[] = await read.json();
  // Workspace reads return newest first. A stale selection in history does not count.
  expect(records.find((record) => record.package_id === choice.package_id)).toMatchObject(choice);
}

test.use({
  storageState: "playwright/.auth/client.json",
  viewport: { width: 1440, height: 1000 },
  launchOptions: { chromiumSandbox: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
});

test.describe("friends release golden journey (OVD-1011)", () => {
  let seededJobId: string | undefined;
  test.afterEach(() => {
    if (seededJobId) revokeFriendsReleaseAccess(seededJobId);
    seededJobId = undefined;
  });

  test("upload, edit, compare and inspect without ordering", async ({ page, baseURL }) => {
    test.setTimeout(180_000);
    // Refuse hosted targets; this test may only mutate the standard disposable CI stack.
    expect(new URL(baseURL!).origin).toBe("http://127.0.0.1:4173");
    expect(process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54321").toBe("http://127.0.0.1:54321");
    const unexpectedRequests: string[] = [];
    const selectionWrites: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const { pathname } = new URL(request.url());
      if (pathname === "/rest/v1/rpc/api_select_quote_option") selectionWrites.push(request.postDataJSON().p_option_id);
      if (pathname === "/rest/v1/rpc/api_set_job_selected_vendor_quote_offer") selectionWrites.push("legacy");
    });
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const local = ["http://127.0.0.1:4173", "http://127.0.0.1:54321"].includes(url.origin);
      const dispatch = /\/functions\/v1\/|\/rpc\/api_request_quote/.test(url.pathname);
      if ((url.protocol.startsWith("http") && !local) || dispatch) {
        unexpectedRequests.push(url.pathname);
        await route.abort();
      } else {
        await route.continue();
      }
    });

    await test.step("1. Upload STEP and drawing, then render the 3D view", async () => {
      await page.goto("/parts");
      await expect(page.getByRole("button", { name: /open account menu/i })).toBeVisible();
      await noCommerce(page);
      await page.getByLabel("Choose part files to upload").setInputFiles([
        fileURLToPath(new URL("../../test-fixtures/quoted-sample/1093-05589-02.STEP", import.meta.url)),
        fileURLToPath(new URL("../../test-fixtures/quoted-sample/1093-05589-02.pdf", import.meta.url)),
      ]);
      const declaration = page.getByRole("dialog", { name: /export-controlled\?/i });
      await declaration.getByRole("radio", { name: /^Not export-controlled/ }).check();
      await declaration.getByRole("button", { name: "Continue upload" }).click();
      await expect(page).toHaveURL(PART_URL, { timeout: 60_000 });
      await expect(page.getByLabel("CAD preview for 1093-05589-02.STEP").locator("canvas")).toBeVisible({ timeout: 60_000 });
      await page.getByRole("tab", { name: "Drawing", exact: true }).click();
      await expect(page.getByTitle("1093-05589-02.pdf PDF preview")).toBeVisible();
      await noCommerce(page);
    });

    const partUrl = page.url();
    const jobId = PART_URL.exec(partUrl)![1];
    // CI has no extraction worker: copy its existing synthetic extraction and published quotes.
    // Real upload/storage, auth, reads, edits and reloads remain on Supabase; no browser API mocks.
    seededJobId = jobId;
    seedFriendsReleasePart(jobId);
    await page.reload();

    await test.step("2. Edit extracted material and finish and persist after reload", async () => {
      const material = page.getByLabel("Material", { exact: true });
      const finish = page.getByLabel("Finish", { exact: true });
      // The copied approved requirement is 7075. Clients never read drawing_extractions, so the
      // reset target is the property default the first save freezes, where the requirement wins.
      // Check the seeded value before editing, then prove the new override survives reload.
      await expect(material).toHaveValue("7075 aluminum");
      await material.fill("7075-T6 aluminum");
      await finish.fill("As machined");
      await saveDetails(page);
      await page.reload();
      await expect(page).toHaveURL(partUrl);
      await expect(material).toHaveValue("7075-T6 aluminum");
      await expect(finish).toHaveValue("As machined");
      await expect(page.getByRole("button", { name: "Reset to extracted: 7075 aluminum", exact: true })).toBeVisible();
      await noCommerce(page);
    });

    await test.step("3. Show quantity and keep Need by display-only", async () => {
      // The CI default build has the single-quantity flag OFF (the ON state has its own journey).
      // Quote access is eligible (the seeded run-scoped trial), so the Need by filter is view state.
      await expect(page.getByLabel("Qty", { exact: true })).toHaveValue("25");
      const needBy = page.getByLabel("Need by date", { exact: true });
      const savedDate = await page.getByLabel("Need by", { exact: true }).inputValue();
      await needBy.fill("2031-01-05");
      await expect(needBy).toHaveValue("2031-01-05");
      await page.getByText("Need by date", { exact: true }).hover();
      await expect(page.getByRole("tooltip")).toContainText("not saved to the request");
      // Save another request field while the filter differs, then reload the persisted request date.
      await page.getByLabel("Notes", { exact: true }).fill("OVD-1011 synthetic journey");
      await saveDetails(page);
      await page.reload();
      await expect(page.getByLabel("Need by", { exact: true })).toHaveValue(savedDate);
      await expect(page.getByLabel("Qty", { exact: true })).toHaveValue("25");
      await noCommerce(page);
    });

    const panel = page.getByRole("region", { name: "Quote information" });
    const rows = panel.getByRole("row").filter({ has: page.getByRole("cell") });
    await test.step("4. Filter US and international origins", async () => {
      await expect(panel.getByRole("button", { name: "US-only sourcing" })).toHaveAttribute("aria-pressed", "true");
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText("Fixture US");
      await expect(rows).toContainText("US");
      await panel.getByRole("button", { name: "US-only sourcing" }).click();
      await expect(rows).toHaveCount(2);
      await expect(rows.filter({ hasText: "Fixture INTL" })).toContainText("International");
      await panel.getByRole("button", { name: "All sourcing" }).click();
      await expect(rows).toHaveCount(1);
      await expect(rows.filter({ hasText: "Fixture INTL" })).toHaveCount(0);
      await panel.getByRole("button", { name: "US-only sourcing" }).click();
    });

    await test.step("5. Plot price versus lead time", async () => {
      const chart = panel.getByRole("group", { name: "Quote comparison by delivered date and expected delivered cost" });
      await expect(chart).toBeVisible();
      await expect(chart.locator("[data-quote-point]")).toHaveCount(2);
      await expect(chart).toContainText("Expected delivered cost");
      await expect(chart).toContainText("Delivered date");
      // The delivered-date chart (OVD-571) projects each offer's lead time to a ship or delivery date.
      await chart.locator("[data-quote-point]").first().hover();
      await expect(chart.getByText(/^Expected delivered cost at least \$360\.00; /)).toBeVisible();
      await expect(chart.getByText(/^Ships \w{3}, \w{3} \d{1,2}, \d{4}; transit not quoted, arrives later$/)).toBeVisible();
    });

    const domestic = await test.step("6. Inspect quote price and lead time without purchasing controls", async () => {
      const choice = await choosePublished(page, rows.filter({ hasText: "Fixture US" }), "mouse");
      const detail = panel.getByTestId("selected-option-summary");
      await expect(detail).toBeVisible();
      await detail.getByText("Response source facts", { exact: true }).click();
      await expect(detail.getByText("Quoted total", { exact: true })).toBeVisible();
      // Owner acceptance (OVD-968 step 6, amended by OVD-996): the quote's price and lead time,
      // with provider notes hidden. The other summary facts are read-only context, not controls.
      await expect(detail.getByRole("term").filter({ hasText: /^(?:Quoted total|Ready to ship)$/ }))
        .toHaveText(["Quoted total", "Ready to ship"]);
      await expect(detail.getByText("Provider notes")).toHaveCount(0);
      await expect(detail.getByRole("definition").filter({ hasText: /^\$360\.00$/ })).toBeVisible();
      await expect(detail.getByRole("definition").filter({ hasText: /^9 working days$/ })).toBeVisible();
      await expect(detail.getByRole("button")).toHaveCount(0);
      await expect(detail.getByRole("link")).toHaveCount(0);
      return choice;
    });

    const international = await test.step("7. Restore the saved offer and replace it without changing the default filter", async () => {
      const selected = panel.locator('tr[data-quote-key][aria-selected="true"]');
      const usOnly = panel.getByRole("button", { name: "US-only sourcing" });
      await reloadChoice(page, domestic);
      await expect(page).toHaveURL(partUrl);
      await expect(usOnly).toHaveAttribute("aria-pressed", "true");
      await expect(selected).toHaveCount(1);
      await expect(selected).toHaveAttribute("data-quote-key", `published:${domestic.option_id}`);
      await noCommerce(page);

      await usOnly.click();
      const replacement = await choosePublished(page, rows.filter({ hasText: "Fixture INTL" }), "keyboard");
      expect(replacement.package_id).toBe(domestic.package_id);
      expect(replacement.option_id).not.toBe(domestic.option_id);
      await reloadChoice(page, replacement);
      await expect(usOnly).toHaveAttribute("aria-pressed", "true");
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText("Fixture US");
      await expect(selected).toHaveCount(0);

      await usOnly.click();
      await expect(selected).toHaveCount(1);
      await expect(selected).toHaveAttribute("data-quote-key", `published:${replacement.option_id}`);
      await expect(selected).toContainText("Fixture INTL");
      expect(selectionWrites).toEqual([domestic.option_id, replacement.option_id]);
      return replacement;
    });

    await test.step("8. Hold a US save and replace it before the database answers", async () => {
      const rpc = "http://127.0.0.1:54321/rest/v1/rpc/api_select_quote_option";
      const selected = panel.locator('tr[data-quote-key][aria-selected="true"]');
      const usOnly = panel.getByRole("button", { name: "US-only sourcing" });
      const saving = panel.getByText("Saving quote selection…", { exact: true });
      const previous = [domestic.option_id, international.option_id];
      const timeline: string[] = [];
      page.on("request", (request) => {
        if (request.url() === rpc && request.method() === "POST") {
          timeline.push(`write:${request.postDataJSON().p_option_id}`);
        }
      });
      page.on("response", (response) => {
        if (response.url() === rpc && response.request().method() === "POST") {
          timeline.push(`reply:${response.request().postDataJSON().p_option_id}`);
        }
      });
      const received = (optionId: string) => page.waitForResponse((response) =>
        response.url() === rpc && response.request().method() === "POST" &&
        response.request().postDataJSON().p_option_id === optionId);
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      // Delay only the transport. Both writes still go through the existing
      // loopback guard and must get a real response from the seeded stack.
      const delay = async (route: Route) => {
        if (route.request().method() === "POST") await held;
        await route.fallback();
      };
      await page.route(rpc, delay);
      try {
        await rows.filter({ hasText: "Fixture US" }).getByRole("cell").first().click();
        await expect.poll(() => selectionWrites.slice()).toEqual([...previous, domestic.option_id]);
        await expect(saving).toBeVisible();
        await expect(selected).toHaveAttribute("data-quote-key", `published:${domestic.option_id}`);
        await rows.filter({ hasText: "Fixture INTL" }).press("Enter");
        await expect(selected).toHaveAttribute("data-quote-key", `published:${international.option_id}`);
        await expect(saving).toBeVisible();
        expect(selectionWrites).toEqual([...previous, domestic.option_id]);
        const responses = Promise.all([received(domestic.option_id), received(international.option_id)]);
        release();
        const [first, last] = await responses;
        expect(timeline).toEqual([
          `write:${domestic.option_id}`, `reply:${domestic.option_id}`,
          `write:${international.option_id}`, `reply:${international.option_id}`,
        ]);
        expect(first.ok()).toBe(true);
        expect(last.ok()).toBe(true);
        expect(first.request().postDataJSON().p_package_id).toBe(domestic.package_id);
        expect(last.request().postDataJSON().p_package_id).toBe(international.package_id);
        const firstId = await first.json();
        const lastId = await last.json();
        expect(new Set([domestic.id, international.id, firstId, lastId]).size).toBe(4);
        await expect(saving).toHaveCount(0);
        await expect(page.getByText("Selected quote updated.", { exact: true })).toBeVisible();

        // The final offer was also selected before this pair. Only a new
        // selection ID proves this replacement survived the reload.
        const finalChoice = { ...international, id: lastId };
        await reloadChoice(page, finalChoice);
        await expect(usOnly).toHaveAttribute("aria-pressed", "true");
        await expect(selected).toHaveCount(0);
        await usOnly.click();
        await expect(selected).toHaveAttribute("data-quote-key", `published:${international.option_id}`);
        await reloadChoice(page, finalChoice);
        await expect(usOnly).toHaveAttribute("aria-pressed", "true");
        await expect(rows).toHaveCount(1);
        await expect(rows).toContainText("Fixture US");
        await expect(selected).toHaveCount(0);
        expect(selectionWrites).toEqual([...previous, ...previous]);
      } finally {
        release();
        await page.unroute(rpc, delay);
      }
    });

    await test.step("9. No order or checkout controls anywhere visited", async () => {
      await noCommerce(page);
      await page.getByRole("button", { name: /open account menu/i }).click();
      await noCommerce(page);
      expect(unexpectedRequests, "No vendor, remote backend or quote-dispatch request").toEqual([]);
    });
  });
});
