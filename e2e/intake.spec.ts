import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Locator, type Page, type Request } from "@playwright/test";
import { step } from "./fixtures/intake/step";
import { test, expect } from "./test";

// Authenticated lane only (no @fixture tag): these cases need the local stack
// seeded by scripts/seed-dev.mjs, whose e2e/fixtures/beta-access.sql enrolls
// client.demo's organization in Founding Beta. No background worker runs in this lane, so
// CAD extraction never completes; the cases stop at browser intake, routing and
// the in-browser CAD viewer.
const CLIENT_EMAIL = "client.demo@overdrafter.local";
const CLIENT_PASSWORD = "Overdrafter123!";
const SUPABASE_ORIGIN = new URL(process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54321").origin;

// Fixture Machine Co., client.demo's organization: uuid(1) from scripts/seed-dev.mjs.
const CLIENT_ORGANIZATION_ID = "00000000-0000-4000-8000-000000000001";

const SAMPLE_STEP = fixtureFile("../test-fixtures/quoted-sample/1093-05589-02.STEP");
const SAMPLE_DRAWING = fixtureFile("../test-fixtures/quoted-sample/1093-05589-02.pdf");
// Intake titles the draft with the file name; the part header splits it into part number and revision.
const SAMPLE_JOB_TITLE = "1093-05589-02";
const SAMPLE_PART_LABEL = /^1093-05589 rev 02$/i;
const EMPTY_STEP = fixtureFile("./fixtures/intake/empty.step");
const GARBAGE_STEP = fixtureFile("./fixtures/intake/garbage.step");
// Storage objects holding the quoted-sample model: the seeded copy (fixtures/quoted-sample.step),
// which a same-bytes intake reuses, and a fresh upload (org-sha256/<org>/<sha256>/1093-05589-02.step).
const SAMPLE_MODEL_OBJECT = /^\/storage\/v1\/object\/.+\/(?:quoted-sample|1093-05589-02)\.step$/i;

const PART_URL = /\/parts\/([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})(?:[?#]|$)/;
const CREATE_DRAFT_RPC = "api_create_client_draft";
// Every RPC the client intake path calls once a selection passes validation.
const INTAKE_RPCS = new Set([
  "api_declare_job_export_status",
  "api_prepare_part_intake",
  CREATE_DRAFT_RPC,
  "api_create_job",
  "api_prepare_job_file_upload",
  "api_finalize_job_file_upload",
  "api_reconcile_job_parts",
  "api_request_extraction",
]);
const BUSY_MESSAGE = "An upload is already in progress. Please wait before adding more files.";
const EMPTY_FILE_MESSAGE = "empty.step is empty. Choose a file with content.";

function fixtureFile(relativePath: string): string {
  return fileURLToPath(new URL(relativePath, import.meta.url));
}

/** The PostgREST function a browser POST calls, or null for any other request. */
function rpcCalled(request: Request): string | null {
  const url = new URL(request.url());
  const match = /^\/rest\/v1\/rpc\/(\w+)$/.exec(url.pathname);

  return request.method() === "POST" && url.origin === SUPABASE_ORIGIN && match ? match[1] : null;
}

type ClientSession = {
  page: Page;
  /** Intake RPCs this page has sent, in order. */
  intakeCalls: () => string[];
  /** Counts the organization's jobs through PostgREST with the page's own session. */
  countJobs: () => Promise<number>;
  readJob: (jobId: string) => Promise<unknown>;
  saveDrawingSpec: (jobId: string) => Promise<void>;
  readPartMetadata: (jobId: string) => Promise<unknown>;
  /** GETs a PostgREST path (table and query) with the page's own session and returns the JSON rows. */
  rest: (pathAndQuery: string) => Promise<unknown>;
  close: () => Promise<void>;
};

/** Signs client.demo in through the auth dialog in a fresh browser context. */
async function openClientSession(
  browser: Browser,
  baseURL: string | undefined,
  options: { meshModelOnPartPage?: boolean; unexpected?: string[] } = {},
): Promise<ClientSession> {
  // Playwright also applies test.use storageState to newContext. Never bring
  // the estimator's session into a fresh buyer login.
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  if (options.unexpected) {
    // The structure check only talks to the disposable app and database, with no dispatch.
    const blocked = options.unexpected;
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== baseURL && url.origin !== SUPABASE_ORIGIN) {
        blocked.push("external origin");
        return route.abort();
      }
      if (/^\/(functions\/v1\/|rest\/v1\/rpc\/api_(?:request_quote|start_quote_run|request_\w+_dispatch))/.test(url.pathname)) {
        blocked.push("dispatch");
        return route.abort();
      }
      return route.continue();
    });
  }
  // Meshing the quoted-sample model blocks a page's main thread for seconds (about 3.6 s per
  // copy on a 4-vCPU runner), and client.demo pages mesh every copy they show: the seeded parts
  // listed on /parts and the part page viewer. These cases test intake, routing and the intake
  // guards, not rendering, so their pages skip downloading that model for previews and do not
  // compete with parallel specs for CPU. Uploads still go through, and case 4 still runs the
  // browser CAD kernel on its own fixture.
  await context.route(
    (url) => url.origin === SUPABASE_ORIGIN && SAMPLE_MODEL_OBJECT.test(url.pathname),
    (route) => {
      // The 3D-viewer case lets the part page (and only it) download the model so its canvas renders.
      const onPartPage = PART_URL.test(route.request().frame().url());
      return route.request().method() === "GET" && !(options.meshModelOnPartPage && onPartPage)
        ? route.abort()
        : route.continue();
    },
  );
  const page = await context.newPage();
  const intakeCalls: string[] = [];
  let publishableKey: string | undefined;

  page.on("request", (request) => {
    if (new URL(request.url()).origin !== SUPABASE_ORIGIN) {
      return;
    }

    publishableKey ??= request.headers()["apikey"];
    const rpc = rpcCalled(request);
    if (rpc && INTAKE_RPCS.has(rpc)) {
      intakeCalls.push(rpc);
    }
  });

  await page.goto("/?auth=signin&debug=1");
  await page.locator("#auth-email").fill(CLIENT_EMAIL);
  await page.locator("#auth-password").fill(CLIENT_PASSWORD);
  await page.locator("form").getByRole("button", { name: /^Log in$/ }).click();
  await expect(page.getByRole("button", { name: /open account menu/i })).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(/\/parts/);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();

  const buyerHeaders = async () => {
    const accessToken = await page.evaluate(() => {
      const key = Object.keys(window.localStorage).find((name) => /^sb-.+-auth-token$/.test(name));
      const stored: { access_token?: unknown } | null = key
        ? JSON.parse(window.localStorage.getItem(key) ?? "null")
        : null;
      return typeof stored?.access_token === "string" ? stored.access_token : null;
    });
    expect(accessToken, "the page should hold client.demo's Supabase session").toBeTruthy();
    expect(publishableKey, "the app should have called Supabase with its publishable key").toBeTruthy();

    return { apikey: publishableKey!, Authorization: `Bearer ${accessToken}` };
  };

  const restGet = async (pathAndQuery: string): Promise<unknown> => {
    const response = await page.request.get(`${SUPABASE_ORIGIN}/rest/v1/${pathAndQuery}`, {
      headers: await buyerHeaders(),
      maxRedirects: 0,
    });
    expect(response.status(), `GET /rest/v1/${pathAndQuery}`).toBe(200);
    return response.json();
  };

  return {
    page,
    intakeCalls: () => [...intakeCalls],
    countJobs: async () => {
      const rows = await restGet(`jobs?select=id&organization_id=eq.${CLIENT_ORGANIZATION_ID}`);
      expect(Array.isArray(rows)).toBe(true);
      return (rows as unknown[]).length;
    },
    readJob: (jobId) => restGet(`jobs?select=id,title&id=eq.${jobId}`),
    rest: restGet,
    async readPartMetadata(jobId) {
      const response = await page.request.post(SUPABASE_ORIGIN + "/rest/v1/rpc/api_list_client_part_metadata", {
        headers: await buyerHeaders(),
        data: { p_job_ids: [jobId] },
        maxRedirects: 0,
      });
      expect(response.status()).toBe(200);
      return response.json();
    },
    async saveDrawingSpec(jobId) {
      const response = await page.request.post(SUPABASE_ORIGIN + "/rest/v1/rpc/api_update_client_part_request", {
        headers: await buyerHeaders(),
        data: { p_job_id: jobId, p_material: "AL 7075-T6", p_tightest_tolerance_inch: 0.003, p_quantity: 4 },
        maxRedirects: 0,
      });
      expect(response.status()).toBe(200);
    },
    close: () => context.close(),
  };
}

type HeldRpc = {
  calls: () => number;
  answered: () => number;
  release: () => void;
};

/** Holds the page's first call to `rpc` until release(); later calls pass straight through. */
async function holdFirstRpc(page: Page, rpc: string): Promise<HeldRpc> {
  let calls = 0;
  let answered = 0;
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const countAnswer = (request: Request) => {
    if (rpcCalled(request) === rpc) {
      answered += 1;
    }
  };

  page.on("requestfinished", countAnswer);
  page.on("requestfailed", countAnswer);
  await page.route(
    (url) => url.origin === SUPABASE_ORIGIN && url.pathname === `/rest/v1/rpc/${rpc}`,
    async (route) => {
      if (rpcCalled(route.request()) === rpc) {
        calls += 1;
        if (calls === 1) {
          await released;
        }
      }

      await route.continue();
    },
  );

  return { calls: () => calls, answered: () => answered, release };
}

function intakeInput(page: Page): Locator {
  return page.getByLabel("Choose part files to upload");
}

/**
 * OVD-723: every upload asks the export-control question before any job or
 * file is created. These cases upload the repository's own sample parts, so
 * they answer "Not export-controlled" and continue.
 */
async function answerNotExportControlled(page: Page): Promise<void> {
  const dialog = page.getByRole("dialog", { name: /export-controlled\?/i });
  await expect(dialog, "the export-control question should open before intake").toBeVisible({ timeout: 15_000 });
  await dialog.getByRole("radio", { name: /^Not export-controlled/ }).check();
  await dialog.getByRole("button", { name: "Continue upload" }).click();
  await expect(dialog).toBeHidden();
}

function toastWithText(page: Page, text: string): Locator {
  return page.locator("[data-sonner-toast]").filter({ hasText: text });
}

/** Compare the actual browser download, even when this structure-only model cannot be meshed. */
async function checkOriginal(page: Page, action: Locator, name: string, assembly: boolean) {
  await expect(action).toBeEnabled({ timeout: 15_000 });
  const [download] = await Promise.all([page.waitForEvent("download"), action.click()]);
  expect(download.suggestedFilename()).toBe(name);
  expect(readFileSync(await download.path()).equals(Buffer.from(step(assembly))), name).toBe(true);
}

test.describe("client STEP intake from the parts page", () => {
  test.describe.configure({ timeout: 120_000 });

  test("STEP structure and Library links survive a new buyer sign-in", async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    expect(baseURL).toBe("http://127.0.0.1:4173");
    expect(SUPABASE_ORIGIN).toBe("http://127.0.0.1:54321");
    const unexpected: string[] = [];
    const first = await openClientSession(browser, baseURL, { unexpected });
    const upload = async (name: string, assembly: boolean) => {
      const { page } = first;
      await intakeInput(page).setInputFiles({ name, mimeType: "model/step", buffer: Buffer.from(step(assembly)) });
      await answerNotExportControlled(page);
      await expect(page).toHaveURL(PART_URL, { timeout: 60_000 });
      return PART_URL.exec(page.url())![1];
    };

    let partId: string;
    let assemblyId: string;
    try {
      partId = await upload("Synthetic bracket.step", false);
      await first.page.goto("/parts");
      await expect(first.page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
      assemblyId = await upload("Synthetic gearbox.step", true);
      expect(assemblyId).not.toBe(partId);
    } finally {
      await first.close();
    }

    // Fresh context and login, without the original page's query cache or local storage.
    const second = await openClientSession(browser, baseURL, { unexpected });
    try {
      const files = await second.rest(
        `job_files?select=job_id,original_name,step_structure&job_id=in.(${partId},${assemblyId})`,
      );
      expect(files).toHaveLength(2);
      expect(files).toEqual(expect.arrayContaining([
        { job_id: partId, original_name: "Synthetic bracket.step", step_structure: "part" },
        { job_id: assemblyId, original_name: "Synthetic gearbox.step", step_structure: "assembly" },
      ]));

      const { page } = second;
      const parts = page.getByRole("list", { name: "parts", exact: true });
      const partLink = parts.locator(`a[href="/parts/${partId}"]`);
      await expect(partLink).toBeVisible();
      await expect(parts.locator(`a[href*="/${assemblyId}"]`)).toHaveCount(0);

      await partLink.click();
      await expect(page).toHaveURL(`/parts/${partId}`);
      await checkOriginal(page, page.getByTitle("Download Synthetic bracket.step", { exact: true }), "Synthetic bracket.step", false);

      await page.goto("/parts");
      await page.getByRole("navigation", { name: "Item type" }).getByRole("link", { name: "Assemblies" }).click();
      const assemblies = page.getByRole("list", { name: "assemblies", exact: true });
      const assemblyLink = assemblies.locator(`a[href="/assemblies/${assemblyId}"]`);
      await expect(assemblyLink).toBeVisible();
      await expect(assemblies.locator(`a[href*="/${partId}"]`)).toHaveCount(0);

      await assemblyLink.click();
      await expect(page).toHaveURL(`/assemblies/${assemblyId}`);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "More part actions" }).click();
      const download = page.getByRole("menuitem", { name: "Download CAD file" });
      await checkOriginal(page, download, "Synthetic gearbox.step", true);
    } finally {
      await second.close();
    }
    expect(unexpected).toEqual([]);
  });

  test("a STEP upload opens its part, and a reload shows the same part", async ({ browser, baseURL }) => {
    const session = await openClientSession(browser, baseURL);

    try {
      const { page } = session;
      await intakeInput(page).setInputFiles(SAMPLE_STEP);
      await answerNotExportControlled(page);
      await expect(page).toHaveURL(PART_URL, { timeout: 60_000 });

      const partUrl = page.url();
      const jobId = PART_URL.exec(partUrl)![1];
      const title = page.getByRole("heading", { level: 1, name: SAMPLE_PART_LABEL });
      // The CAD panel names the uploaded file; its preview download is skipped (see openClientSession).
      const cadPreview = page.getByLabel("CAD preview for 1093-05589-02.STEP");
      await expect(title).toBeVisible();
      await expect(cadPreview).toBeVisible();

      await page.reload();
      await expect(page).toHaveURL(partUrl);
      await expect(page.getByRole("button", { name: /open account menu/i })).toBeVisible({ timeout: 15_000 });
      await expect(title).toBeVisible();
      await expect(cadPreview).toBeVisible();
      await expect(page.getByText("This part could not be loaded.")).toHaveCount(0);
      expect(await session.readJob(jobId)).toEqual([{ id: jobId, title: SAMPLE_JOB_TITLE }]);
    } finally {
      await session.close();
    }
  });

  test("a STEP and its drawing selected together become one part holding both files", async ({ baseURL }) => {
    // The authenticated lane's browser has no guaranteed WebGL, so this case launches its own with the
    // software renderer the fixture lane uses (playwright.config.ts) to make the 3D canvas render.
    const browser = await chromium.launch({
      channel: process.env.CI === "true" ? "chrome" : undefined,
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    });
    const session = await openClientSession(browser, baseURL, { meshModelOnPartPage: true });

    try {
      const { page } = session;
      const jobsBefore = await session.countJobs();
      const partsBefore = (await session.rest(`parts?select=id&organization_id=eq.${CLIENT_ORGANIZATION_ID}`)) as unknown[];
      const extractionRequested = page.waitForResponse((response) => rpcCalled(response.request()) === "api_request_extraction");

      await intakeInput(page).setInputFiles([SAMPLE_STEP, SAMPLE_DRAWING]);
      await answerNotExportControlled(page);
      await expect(page).toHaveURL(PART_URL, { timeout: 60_000 });
      const jobId = PART_URL.exec(page.url())![1];

      // Raw rows, read back through PostgREST: one new job and one new part, with both files attached.
      expect(await session.countJobs(), "the intake should add exactly one job").toBe(jobsBefore + 1);
      const parts = (await session.rest(`parts?select=id,cad_file_id,drawing_file_id&job_id=eq.${jobId}`)) as Array<{
        id: string;
        cad_file_id: string | null;
        drawing_file_id: string | null;
      }>;
      expect(parts, "the pair should land on a single part").toHaveLength(1);
      expect(
        await session.rest(`parts?select=id&organization_id=eq.${CLIENT_ORGANIZATION_ID}`),
        "the organization should gain exactly one part",
      ).toHaveLength(partsBefore.length + 1);
      expect(parts[0].cad_file_id, "the part should reference its CAD file").toBeTruthy();
      expect(parts[0].drawing_file_id, "the part should reference its drawing file").toBeTruthy();
      expect(parts[0].drawing_file_id).not.toBe(parts[0].cad_file_id);

      const files = (await session.rest(`job_files?select=id,original_name,file_kind&job_id=eq.${jobId}`)) as Array<{
        id: string;
        original_name: string;
        file_kind: string;
      }>;
      expect(files.find((file) => file.id === parts[0].cad_file_id)).toMatchObject({
        original_name: "1093-05589-02.STEP",
        file_kind: "cad",
      });
      expect(files.find((file) => file.id === parts[0].drawing_file_id)).toMatchObject({
        original_name: "1093-05589-02.pdf",
        file_kind: "drawing",
      });

      // No worker runs here, so only the request for extraction is checked, not its result.
      expect((await extractionRequested).ok(), "api_request_extraction should be accepted").toBe(true);
      expect(session.intakeCalls()).toContain("api_request_extraction");

      // Rendered UI: the 3D canvas for the STEP, then the PDF in the Drawing tab.
      await expect(page.getByRole("heading", { level: 1, name: SAMPLE_PART_LABEL })).toBeVisible();
      await expect(page.getByLabel("CAD preview for 1093-05589-02.STEP").locator("canvas")).toBeVisible({ timeout: 60_000 });
      await page.getByRole("tab", { name: "Drawing" }).click();
      await expect(page.getByTitle("1093-05589-02.pdf PDF preview")).toBeVisible();
    } finally {
      await session.close();
      await browser.close();
    }
  });

  test("a repeated selection while intake is pending creates exactly one job", async ({ browser, baseURL }) => {
    const session = await openClientSession(browser, baseURL);

    try {
      const { page } = session;
      const jobsBefore = await session.countJobs();
      const held = await holdFirstRpc(page, CREATE_DRAFT_RPC);
      const busyToast = toastWithText(page, BUSY_MESSAGE);

      await intakeInput(page).setInputFiles(SAMPLE_STEP);
      await answerNotExportControlled(page);
      await expect
        .poll(held.calls, { message: `the first selection should reach ${CREATE_DRAFT_RPC}`, timeout: 30_000 })
        .toBe(1);

      await intakeInput(page).setInputFiles(SAMPLE_STEP);
      // The repeated selection is handled once it is either refused or has started its own intake.
      let busyToastSeen = false;
      await expect
        .poll(
          async () => {
            busyToastSeen ||= (await busyToast.count()) > 0;
            return busyToastSeen || held.calls() > 1;
          },
          { message: "the repeated selection should be handled while the first intake is held", timeout: 15_000 },
        )
        .toBe(true);

      held.release();
      await expect(page).toHaveURL(PART_URL, { timeout: 60_000 });
      await expect
        .poll(() => held.answered() === held.calls(), { message: `every ${CREATE_DRAFT_RPC} call should be answered` })
        .toBe(true);

      expect(await session.countJobs(), "the organization's job count should rise by exactly one").toBe(jobsBefore + 1);
      expect(held.calls()).toBe(1);
      expect(session.intakeCalls().filter((rpc) => rpc === "api_prepare_part_intake")).toHaveLength(1);
      expect(busyToastSeen, "the repeated selection should be refused with the in-progress toast").toBe(true);
    } finally {
      await session.close();
    }
  });

  test("an empty STEP file shows the empty-file toast and never reaches intake", async ({ browser, baseURL }) => {
    expect(statSync(EMPTY_STEP).size, "the empty.step fixture must stay 0 bytes").toBe(0);
    const session = await openClientSession(browser, baseURL);

    try {
      const { page } = session;
      const jobsBefore = await session.countJobs();
      const emptyToast = toastWithText(page, EMPTY_FILE_MESSAGE);

      await intakeInput(page).setInputFiles(EMPTY_STEP);
      await expect
        .poll(async () => (await emptyToast.count()) > 0 || session.intakeCalls().length > 0, {
          message: "the empty selection should be handled",
          timeout: 15_000,
        })
        .toBe(true);

      expect(session.intakeCalls(), "an empty file must not reach any intake RPC").toEqual([]);
      await expect(emptyToast).toBeVisible();
      expect(page.url()).not.toMatch(PART_URL);
      expect(await session.countJobs(), "an empty file must not create a job").toBe(jobsBefore);
    } finally {
      await session.close();
    }
  });

  test("a non-STEP payload named .step ends in the CAD viewer's error state", async ({ browser, baseURL }) => {
    const session = await openClientSession(browser, baseURL);

    try {
      const { page } = session;
      // Intake does not inspect STEP headers, so this upload is expected to succeed;
      // only the in-browser viewer's terminal state is asserted.
      await intakeInput(page).setInputFiles(GARBAGE_STEP);
      await answerNotExportControlled(page);
      await expect(page).toHaveURL(PART_URL, { timeout: 60_000 });

      const viewer = page.getByLabel("CAD preview for garbage.step");
      await expect(viewer).toBeVisible();
      await expect(viewer.getByText("Preview unavailable")).toBeVisible({ timeout: 30_000 });
      await expect(viewer.getByText("The STEP file could not be triangulated for preview.")).toBeVisible();
      await expect(viewer.getByRole("button", { name: "Download garbage.step" })).toBeVisible();
      await expect(viewer.getByText("Generating preview")).toHaveCount(0);
      await expect(viewer.locator("canvas")).toHaveCount(0);
    } finally {
      await session.close();
    }
  });
});

const suppliers = [
  { name: "Xometry", vendor: "xometry", days: 8, price: 19.5, sourcing: "" },
  { name: "Fictiv", vendor: "fictiv", days: 4, price: 31.25, sourcing: "" },
  { name: "RMFG", vendor: "rmfg", days: 5, price: 15, sourcing: "Domestic" },
  { name: "Quickparts", vendor: "quickparts", days: 11, price: 48.75, sourcing: "" },
  { name: "SendCutSend", vendor: "sendcutsend", days: 6, price: 22.25, sourcing: "" },
  { name: "OSH Cut", vendor: "oshcut", days: 7, price: 21.25, sourcing: "" },
] as const;

const manualSave = "api_record_manual_vendor_quote";

async function saveManualOffer(page: Page, jobId: string, partId: string, sample: typeof suppliers[number]) {
  const { name, vendor, price, days, sourcing } = sample;
  const card = page.getByRole("heading", { name: "Manual quote intake", exact: true }).locator("../..");
  const reference = `DEMO-${vendor}-${jobId.slice(0, 8)}`;
  await card.getByRole("combobox").nth(1).click();
  await page.getByRole("option", { name, exact: true }).click();
  const link = card.getByLabel("Vendor quote or purchasing link");
  await expect(link).toHaveValue("");
  if (vendor === "rmfg") await expect(link).toBeDisabled();
  else await expect(link).toBeEnabled();
  if (sourcing) await card.getByPlaceholder("Domestic", { exact: true }).fill(sourcing);
  const amount = card.getByPlaceholder("1250.00", { exact: true });
  await amount.fill(String(price));
  await card.getByPlaceholder("10", { exact: true }).fill(String(days));
  await card.getByPlaceholder("Q-10459", { exact: true }).fill(reference);

  const accepted = page.waitForResponse((response) => rpcCalled(response.request()) === manualSave);
  await card.getByRole("button", { name: "Record manual quote" }).click();
  const response = await accepted;
  expect(response.ok(), `manual save returned HTTP ${response.status()}`).toBe(true);
  expect(response.request().postDataJSON()).toMatchObject({
    p_job_id: jobId, p_part_id: partId, p_vendor: vendor, p_quote_url: null,
    p_offers: [expect.objectContaining({ quoteRef: reference, totalPriceUsd: price, leadTimeBusinessDays: days })],
  });
  const { vendorQuoteResultId: id, quoteRunId: run } = await response.json();
  expect(id).toEqual(expect.any(String));
  expect(run).toEqual(expect.any(String));
  await expect(amount).toHaveValue("");
  return {
    result: { id, quote_run_id: run, part_id: partId, vendor, quote_url: null, raw_payload: expect.objectContaining({ source: "manual-quote-intake" }) },
    offer: {
      vendor_quote_result_id: id, supplier: name, sourcing: sourcing || null, geographic_origin: "unknown",
      total_price_usd: price, lead_time_business_days: days, quote_ref: reference,
    },
  };
}

// Keep uploads in this file serial with the intake cases that count organization jobs.
test.describe("manual quote persistence", () => {
  test.use({ storageState: "playwright/.auth/internal.json", serviceWorkers: "block" });

  test("an estimator reload keeps both offers on the buyer's newly uploaded part", async ({ browser, baseURL, page }) => {
    await checkManualReload(browser, baseURL, page, suppliers.slice(0, 2), "Manual pricing sample");
  });

  test("an estimator reload keeps all six launch offers on the buyer's newly uploaded part", async ({ browser, baseURL, page }) => {
    await checkManualReload(browser, baseURL, page, suppliers, "Six supplier sample");
  });

  test("the buyer selects one of two published options from Library after six manual quotes", async ({ browser, baseURL, page }) => {
    const { jobId, runId, saved, offers, unexpected } = await checkManualReload(
      browser, baseURL, page, suppliers, "Manual buyer publication",
    );
    for (const offer of offers) expect(offer).toMatchObject({ unit_price_usd: null });
    // The button has its fallback label even before readiness is loaded.
    await expect(page.getByText(/Auto-publication requires a prior published package/)).toBeVisible();
    const publish = "api_publish_quote_package";
    let publications = 0;
    // Only this test can publish, only once, to the exact loopback RPC and the new run.
    await page.route(`${SUPABASE_ORIGIN}/rest/v1/rpc/${publish}`, async (route) => {
      const request = route.request();
      if (rpcCalled(request) !== publish) return route.fallback();
      const payload = request.postDataJSON();
      if (++publications !== 1 || payload.p_job_id !== jobId || payload.p_quote_run_id !== runId || payload.p_force !== true) {
        unexpected.push("unexpected publication");
        return route.abort();
      }
      await route.fulfill({ response: await route.fetch({ maxRedirects: 0 }) });
    });
    const [published] = await Promise.all([
      page.waitForResponse(response => rpcCalled(response.request()) === publish),
      page.getByRole("button", { name: "Publish with internal approval", exact: true }).click(),
    ]);
    expect(published.ok()).toBe(true);
    const packageId: string = await published.json();
    const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
    expect(packageId).toMatch(uuid);
    const href = `/client/packages/${packageId}`;
    await expect(page.getByRole("link", { name: "Open latest client package" })).toHaveAttribute("href", href);

    const buyer = await openClientSession(browser, baseURL, { unexpected });
    let selections = 0;
    try {
      const packages = await buyer.rest(`published_quote_packages?select=id,job_id,quote_run_id&id=eq.${packageId}`);
      expect(packages).toEqual([{ id: packageId, job_id: jobId, quote_run_id: runId }]);
      const options = await buyer.rest(`published_quote_options?select=*&package_id=eq.${packageId}`) as
        { id: string; option_kind: string; published_price_usd: number }[];
      // Balanced repeats the cheapest result. Verify exact source IDs and the seed's 12% markup.
      expect(options).toHaveLength(2);
      for (const [vendor, kind, price] of [
        ["rmfg", "lowest_cost", 16.8],
        ["fictiv", "fastest_delivery", 35],
      ] as const) {
        const source = saved.find(item => item.result.vendor === vendor)!;
        const offer = offers.find(item => item.vendor_quote_result_id === source.result.id)!;
        expect(offer.id).toMatch(uuid);
        expect(options.find(option => option.option_kind === kind)).toMatchObject({
          source_vendor_quote_id: source.result.id, source_vendor_quote_offer_id: offer.id,
          lead_time_business_days: source.offer.lead_time_business_days, published_price_usd: price,
        });
      }
      const optionId = options.find(option => option.option_kind === "lowest_cost")!.id;
      expect(optionId).toMatch(uuid);
      const select = "api_select_quote_option";
      await buyer.page.route("**/rest/v1/rpc/**", async (route) => {
        const request = route.request();
        const rpc = rpcCalled(request);
        if (rpc && /publish|checkout|order|set_job_selected_vendor_quote_offer/.test(rpc)) {
          unexpected.push("unexpected buyer action");
          return route.abort();
        }
        if (rpc !== select) return route.fallback();
        const payload = request.postDataJSON();
        if (++selections !== 1 || payload.p_package_id !== packageId || payload.p_option_id !== optionId) {
          unexpected.push("unexpected buyer selection");
          return route.abort();
        }
        await route.fulfill({ response: await route.fetch({ maxRedirects: 0 }) });
      });
      // Start from the buyer's own Library. A direct package link bypasses the
      // comparison, which must accept these published totals without unit prices.
      const library = buyer.page.getByRole("list", { name: "parts", exact: true });
      const quoted = buyer.page.getByRole("button", { name: "Quoted", exact: true });
      await quoted.click();
      await expect(quoted).toHaveAttribute("aria-pressed", "true");
      await library.locator(`a[href="/parts/${jobId}"]`).click();
      await expect(buyer.page).toHaveURL(`/parts/${jobId}`);
      const panel = buyer.page.getByRole("region", { name: "Quote information" });
      const rows = panel.locator("tr[data-quote-key]");
      const choice = panel.locator(`tr[data-quote-key="published:${optionId}"]`);
      const showUnknownOrigins = async () => {
        // Free-text "Domestic" entered by the estimator does not verify US origin.
        await expect(panel.getByRole("button", { name: "US-only sourcing" })).toHaveAttribute("aria-pressed", "true");
        await expect(rows).toHaveCount(0);
        await panel.getByRole("button", { name: "Show all sourcing", exact: true }).click();
        await expect(rows).toHaveCount(2);
        // Disabled rows do not carry a quote key. Count them too.
        await expect(panel.getByTestId("quote-vendor-table").locator("tbody tr")).toHaveCount(2);
        for (const option of options) {
          const total = `$${option.published_price_usd.toFixed(2)}`;
          const row = panel.locator(`tr[data-quote-key="published:${option.id}"]`);
          await expect(row).toBeVisible();
          await expect(row).toContainText(`≥ ${total}`);
          const point = panel.locator(`[data-quote-point="published:${option.id}"]`);
          await expect(point).toBeVisible();
          await expect(point.locator("title")).toContainText(`Expected delivered cost at least ${total}`);
        }
      };
      await showUnknownOrigins();
      await expect(choice).toContainText("Lowest Cost");
      const [selected] = await Promise.all([
        buyer.page.waitForResponse(response => rpcCalled(response.request()) === select),
        choice.press("Enter"),
      ]);
      expect(selected.ok()).toBe(true);
      const selectionId: string = await selected.json();
      expect(selectionId).toMatch(uuid);
      await expect(buyer.page.getByText("Selected quote updated.", { exact: true })).toBeVisible();
      await buyer.page.reload();
      await showUnknownOrigins();
      await expect(choice).toHaveAttribute("aria-selected", "true");

      // The estimator's package link should agree with the buyer's saved choice.
      await buyer.page.goto(href);
      const cheapest = buyer.page.getByRole("heading", { name: "Lowest Cost", exact: true }).locator("../../..");
      await expect(buyer.page.getByRole("heading", { name: "Fastest Delivery", exact: true })).toBeVisible();
      const receipt = buyer.page.getByRole("heading", { name: "Selection received" });
      await expect(receipt).toBeVisible();
      await expect(receipt.locator("../..")).toContainText("Lowest Cost · $16.80");
      await expect(cheapest.getByRole("button")).toHaveAttribute("aria-pressed", "true");
      expect(await buyer.rest(`client_selections?select=id,package_id,option_id&package_id=eq.${packageId}`))
        .toEqual([{ id: selectionId, package_id: packageId, option_id: optionId }]);
    } finally {
      await buyer.close();
    }
    expect({ publications, selections, unexpected }).toEqual({ publications: 1, selections: 1, unexpected: [] });
  });

  async function checkManualReload(
    browser: Browser, baseURL: string | undefined, page: Page, samples: ReadonlyArray<typeof suppliers[number]>, title: string,
  ) {
    test.setTimeout(180_000);
    expect(baseURL).toBe("http://127.0.0.1:4173");
    expect(SUPABASE_ORIGIN).toBe("http://127.0.0.1:54321");
    const unexpected: string[] = [];
    const buyer = await openClientSession(browser, baseURL, { unexpected });
    let jobId: string;
    let partId: string;
    try {
      await intakeInput(buyer.page).setInputFiles({
        name: `${title}.step`, mimeType: "model/step",
        buffer: Buffer.from(samples.length === 2 ? step(false) : step(false).replace("Synthetic root", title)),
      });
      await answerNotExportControlled(buyer.page);
      await expect(buyer.page).toHaveURL(PART_URL, { timeout: 60_000 });
      jobId = PART_URL.exec(buyer.page.url())![1];
      const parts = await buyer.rest(`parts?select=id&job_id=eq.${jobId}`) as { id: string }[];
      expect(parts).toHaveLength(1);
      partId = parts[0].id;
    } finally {
      await buyer.close();
    }

    const writes: string[] = [];
    await page.route("**/*", (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const rpc = rpcCalled(request);
      if (![baseURL, SUPABASE_ORIGIN].includes(url.origin) || url.pathname.startsWith("/functions/v1/") ||
          (rpc && /dispatch|request_quote|start_quote_run|publish|checkout|order/.test(rpc))) {
        unexpected.push("blocked request");
        return route.abort();
      }
      if (rpc === manualSave) writes.push(request.postDataJSON().p_vendor);
      return route.continue();
    });
    await page.goto(`/internal/jobs/${jobId}`);
    const saved = [];
    for (const sample of samples) {
      saved.push(await saveManualOffer(page, jobId, partId, sample));
    }
    const first = saved[0];
    expect(new Set(saved.map(({ result }) => result.id)).size).toBe(samples.length);
    expect(new Set(saved.map(({ result }) => result.quote_run_id)).size).toBe(1);

    // The save also refreshes the old document. Only inspect reads that start
    // after the new document commits. Capture the actual loopback response
    // before passing it to the app so Chromium cannot discard its body.
    const results = "/rest/v1/vendor_quote_results";
    const offers = "/rest/v1/vendor_quote_offers";
    const reads = new Map<string, unknown>();
    let reloaded = false;
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) reloaded = true;
    });
    await page.route("**/rest/v1/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const matches = (url.pathname === results && url.search.includes(first.result.quote_run_id)) ||
        (url.pathname === offers && url.search.includes(first.result.id));
      if (!reloaded || !matches || request.method() !== "GET" || url.origin !== SUPABASE_ORIGIN) {
        return route.fallback();
      }
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.ok(), `reload ${url.pathname} returned HTTP ${response.status()}`).toBe(true);
      const rows: unknown = await response.json();
      await route.fulfill({ response });
      reads.set(url.pathname, rows);
    });
    await page.reload();
    await expect.poll(() => reads.size).toBe(2);
    for (const [path, expected] of [
      [results, saved.map((item) => item.result)],
      [offers, saved.map((item) => item.offer)],
    ] as const) {
      const rows = reads.get(path);
      expect(rows).toHaveLength(samples.length);
      for (const row of expected) expect(rows).toContainEqual(expect.objectContaining(row));
    }
    expect(writes).toEqual(samples.map(({ vendor }) => vendor));
    expect(unexpected).toEqual([]);
    return {
      jobId, runId: first.result.quote_run_id, saved, unexpected,
      offers: reads.get(offers) as { id: string; vendor_quote_result_id: string }[],
    };
  }
});

async function followImportedPartOnPhone(page: Page, bom: Locator, assemblyUrl: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(assemblyUrl);
  const part = "baseline-5mm";
  const row = bom.getByRole("row").filter({ hasText: part });
  const partCell = row.getByRole("cell").filter({ hasText: part });
  const panel = bom.getByRole("complementary", { name: "Part panel" });
  const detail = bom.getByRole("region", { name: "Imported part detail" });
  const heading = detail.getByRole("heading", { name: part, exact: true });

  // Follow both real links in the same buyer session. A new navigation to a
  // constructed item URL would mask any loss of the app marker on click.
  await partCell.click();
  await panel.getByRole("link", { name: "Open part page" }).click();
  await expect(heading).toBeVisible();
  const itemUrl = new URL(page.url());
  expect(itemUrl.searchParams.getAll("item")).toEqual([expect.stringMatching(/^[a-f0-9-]{36}$/)]);
  itemUrl.searchParams.delete("item");
  expect(itemUrl.href).toBe(assemblyUrl);

  const selectedUrl = page.url();
  await page.reload();
  await expect(heading).toBeVisible();
  await expect(page).toHaveURL(selectedUrl);
  await expect(detail.getByText("Used in synthetic-assembly", { exact: true })).toBeVisible();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await partCell.click();
  await panel.getByRole("link", { name: "Back to assembly" }).click();
  await expect(page).toHaveURL(assemblyUrl);
  await expect(panel).toHaveCount(0);
  await expect(detail).toHaveCount(0);
  await expect(bom.locator("tbody tr")).toHaveCount(2);
  await expect(partCell).toBeVisible();
}

// Only the authenticated CI job owns a disposable stack. Local runs exercise
// the denial instead of reading local credentials or starting a package task.
if (process.env.GITHUB_ACTIONS !== "true") {
  test("the package handler refuses a non-CI stack", async () => {
    const { syntheticPack } = await import("../worker/test-support/synthetic-pack");
    expect(() => syntheticPack()).toThrow("requires the isolated CI stack");
  });
} else {
  test("a buyer reopens the assembly and two parts from a synthetic Pack and Go", async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    expect(baseURL).toBe("http://127.0.0.1:4173");
    expect(SUPABASE_ORIGIN).toBe("http://127.0.0.1:54321");
    const { createFlagOnServer } = await import("./journeys/flag-on-dev-server");
    const { syntheticPack } = await import("../worker/test-support/synthetic-pack");
    const pack = syntheticPack();
    const server = createFlagOnServer(4198, pack.serverFlags);
    try {
      await server.start();
      const session = await openClientSession(browser, server.origin);
      try {
        const { page } = session;
        const [response] = await Promise.all([
          page.waitForResponse((r) => rpcCalled(r.request()) === "cad_import_request", { timeout: 60_000 }),
          intakeInput(page).setInputFiles(pack.file).then(() => answerNotExportControlled(page)),
        ]);
        expect(response.ok()).toBe(true);
        const importId = await response.json();
        expect(importId).toMatch(/^[a-f0-9-]{36}$/);
        const query = "cad_imports?select=status,root_item_version_id,job_id&id=eq." + importId;
        expect(await session.rest(query)).toEqual([expect.objectContaining({ status: "queued", root_item_version_id: null })]);

        const { result, jobId } = await pack.handle(importId, CLIENT_ORGANIZATION_ID);
        expect(result).toMatchObject({ status: "succeeded", counts: { created: 3, failed: 0, bom_lines: 2 } });
        const saved = await session.rest(query);
        expect(saved).toEqual([{ status: "succeeded", root_item_version_id: expect.any(String), job_id: jobId }]);
        await page.goto("/assemblies/" + jobId);
        const bom = page.getByRole("region", { name: "Imported assembly", exact: true });
        await expect(bom.getByText("synthetic-assembly", { exact: true })).toBeVisible();
        await page.reload();
        await expect(bom.locator("tbody tr")).toHaveCount(2);
        for (const name of ["baseline-5mm", "candidate-8mm"]) {
          await expect(bom.getByRole("row").filter({ hasText: name })).toBeVisible();
        }
        await followImportedPartOnPhone(page, bom, `${server.origin}/assemblies/${jobId}?app=ios`);
        expect(await session.rest(query)).toEqual(saved);
      } finally {
        await session.close();
      }
    } finally {
      await server.stop();
    }
  });
}

if (process.env.GITHUB_ACTIONS === "true") {
  test("a saved buyer part keeps its review hold across the worker PostgREST read", async ({ browser, baseURL }) => {
    test.setTimeout(150_000);
    expect(baseURL).toBe("http://127.0.0.1:4173");
    expect(SUPABASE_ORIGIN).toBe("http://127.0.0.1:54321");
    const { savedDrawingProbe } = await import("../worker/test-support/synthetic-pack");
    const unexpected: string[] = [];
    const buyer = await openClientSession(browser, baseURL, { unexpected });
    const name = "review-" + crypto.randomUUID();
    let jobId: string;
    let partId: string;
    try {
      const queued = buyer.page.waitForResponse((r) => rpcCalled(r.request()) === "api_request_extraction");
      await intakeInput(buyer.page).setInputFiles([
        { name: name + ".step", mimeType: "model/step", buffer: Buffer.from(step(false)) },
        { name: name + ".pdf", mimeType: "application/pdf", buffer: readFileSync(SAMPLE_DRAWING) },
      ]);
      await answerNotExportControlled(buyer.page);
      await expect(buyer.page).toHaveURL(PART_URL, { timeout: 60_000 });
      expect((await queued).ok()).toBe(true);
      jobId = PART_URL.exec(buyer.page.url())![1];
      const rows = await buyer.rest("parts?select=id&job_id=eq." + jobId) as { id: string }[];
      expect(rows).toHaveLength(1);
      partId = rows[0].id;
      const probe = await savedDrawingProbe(jobId, partId, CLIENT_ORGANIZATION_ID, name + ".pdf");
      expect(await probe.read()).toEqual({ approvedCount: 0, reviewHold: true });
      await buyer.saveDrawingSpec(jobId);
      expect(await probe.read()).toEqual({ approvedCount: 1, reviewHold: false });
      await probe.hold();
      expect(await probe.read()).toEqual({ approvedCount: 1, reviewHold: true });
      await probe.markApproved();
      expect(await probe.read()).toEqual({ approvedCount: 1, reviewHold: false });
    } finally {
      await buyer.close();
    }
    const reopened = await openClientSession(browser, baseURL, { unexpected });
    try {
      await reopened.page.goto("/parts/" + jobId);
      // A buyer sees the projection used by jobs-api, never the internal approval row.
      const internal = await reopened.rest(
        "approved_part_requirements?select=material,tightest_tolerance_inch,quantity&part_id=eq." + partId,
      );
      expect(internal).toEqual([]);
      expect(await reopened.readPartMetadata(jobId)).toEqual([
        expect.objectContaining({ jobId, partId, material: "AL 7075-T6", tightestToleranceInch: 0.003, quantity: 4 }),
      ]);
      expect(unexpected).toEqual([]);
    } finally {
      await reopened.close();
    }
  });
}

test.describe("staff drawing review", () => {
  test.use({ storageState: "playwright/.auth/internal.json", serviceWorkers: "block" });

  const selected = process.env.OVD_ISOLATED_PICKUP === "1" ? ["automatic pickup"] as const : ["staged", "worker"] as const;
  const modes = process.env.GITHUB_ACTIONS === "true" ? selected : [];
  for (const mode of modes) {
    test(`staff correct a held drawing before a fresh buyer sees approved values (${mode})`, async ({ browser, baseURL, page }) => {
      test.setTimeout(150_000);
      expect(baseURL).toBe("http://127.0.0.1:4173");
      expect(SUPABASE_ORIGIN).toBe("http://127.0.0.1:54321");
      const { automaticReview, stageStaffReview } = await import("../worker/test-support/synthetic-pack");
      const unexpected: string[] = [];
      const { minimalPdf, syntheticSheet } = await import("../worker/test-support/minimalPdf");
      const drawing = mode !== "staged"
        ? minimalPdf(syntheticSheet({ finish: null }))
        : readFileSync(SAMPLE_DRAWING);
      const name = "staff-" + crypto.randomUUID();
      const upload = async () => {
        const buyer = await openClientSession(browser, baseURL, { unexpected });
        try {
          const queued = buyer.page.waitForResponse((r) => rpcCalled(r.request()) === "api_request_extraction");
          await intakeInput(buyer.page).setInputFiles([
            { name: name + ".step", mimeType: "model/step", buffer: Buffer.from(step(false).replace("Synthetic root", name)) },
            { name: name + ".pdf", mimeType: "application/pdf", buffer: drawing },
          ]);
          await answerNotExportControlled(buyer.page);
          await expect(buyer.page).toHaveURL(PART_URL, { timeout: 60_000 });
          expect((await queued).ok()).toBe(true);
          const jobId = PART_URL.exec(buyer.page.url())![1];
          const rows = await buyer.rest("parts?select=id&job_id=eq." + jobId) as { id: string }[];
          expect(rows).toHaveLength(1);
          return { jobId, partId: rows[0].id };
        } finally {
          await buyer.close();
        }
      };
      const file = name + ".pdf";
      const org = CLIENT_ORGANIZATION_ID;
      const directReview = async (source: "staged" | "worker") => {
        const { jobId, partId } = await upload();
        const state = await stageStaffReview(jobId, partId, org, file, source);
        return { jobId, partId, state };
      };
      const { jobId, partId, state } = mode === "automatic pickup"
        ? await automaticReview(org, file, upload)
        : await directReview(mode);
      expect(await state()).toEqual({ status: "needs_spec_review", requirements: 0 });

      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (![baseURL, SUPABASE_ORIGIN].includes(url.origin) || url.pathname.startsWith("/functions/v1/") ||
            /dispatch|request_quote|start_quote_run|publish|checkout|order/.test(rpcCalled(route.request()) ?? "")) {
          unexpected.push("blocked request");
          return route.abort();
        }
        return route.continue();
      });
      await page.goto("/internal/jobs/" + jobId);
      await expect(page.getByText(/Extracted: AL 6061-T6/)).toBeVisible();
      await page.getByLabel("Description", { exact: true }).fill("Inspected plate");
      await page.getByLabel("Material", { exact: true }).fill("AL 7075-T6");
      await page.getByLabel("Tightest tolerance (inches)", { exact: true }).fill("0.003");
      await page.getByLabel("Quantity", { exact: true }).fill("4");
      const saved = page.waitForResponse((r) => rpcCalled(r.request()) === "api_approve_job_requirements");
      await page.getByRole("button", { name: "Save approved requirements" }).click();
      const approval = await saved;
      expect(approval.ok()).toBe(true);
      expect(await approval.json()).toBe(1);
      expect(await state()).toEqual({ status: "ready_to_quote", requirements: 1 });

      const reopened = await openClientSession(browser, baseURL, { unexpected });
      try {
        await reopened.page.goto("/parts/" + jobId);
        expect(await reopened.readPartMetadata(jobId)).toEqual([
          expect.objectContaining({
            jobId, partId, description: "Inspected plate", material: "AL 7075-T6", tightestToleranceInch: 0.003, quantity: 4,
          }),
        ]);
        expect(unexpected).toEqual([]);
      } finally {
        await reopened.close();
      }
    });
  }
});
