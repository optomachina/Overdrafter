import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, test } from "@playwright/test";

const step = (assembly: boolean) => `ISO-10303-21;
HEADER;FILE_DESCRIPTION(('Synthetic'),'2;1');ENDSEC;
DATA;
#1=PRODUCT('root','Synthetic root','',());
#2=PRODUCT_DEFINITION_FORMATION('','',#1);
#3=PRODUCT_DEFINITION('design','',#2,#99);
${assembly ? `#4=PRODUCT('child','Synthetic child','',());
#5=PRODUCT_DEFINITION_FORMATION('','',#4);
#6=PRODUCT_DEFINITION('design','',#5,#99);
#7=NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','','',#3,#6,$);` : ""}
ENDSEC;END-ISO-10303-21;`;

test("uploaded STEP structures appear in the matching lists", { tag: "@fixture" }, async () => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({ chromiumSandbox: false, args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] });
  const page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  await page.addInitScript(() => { (window as unknown as { __stepStructureJourney: boolean }).__stepStructureJourney = true; });
  await page.addInitScript({ path: fileURLToPath(new URL("./assembly-upload-fixture.js", import.meta.url)) });
  try {
    const origin = (test.info().project.use.baseURL ?? "http://127.0.0.1:4173").replace(/\/$/, "");
    await page.goto(`${origin}/parts?fixture=client-quoted`, { waitUntil: "commit" });
    const input = page.locator('input[aria-label="Choose part files to upload"]');
    await expect(input).toHaveCount(1);
    await expect(page.getByRole("listitem").first()).toBeVisible();
    await page.evaluate(({ assembly, part }) => {
      const target = document.querySelector('input[aria-label="Choose part files to upload"]') as HTMLInputElement;
      const transfer = new DataTransfer();
      transfer.items.add(new File([assembly], "Synthetic gearbox.step"));
      transfer.items.add(new File([part], "Synthetic bracket.step"));
      target.files = transfer.files;
      setTimeout(() => { target.dispatchEvent(new Event("input", { bubbles: true })); target.dispatchEvent(new Event("change", { bubbles: true })); }, 0);
    }, { assembly: step(true), part: step(false) });
    const dialog = page.getByRole("dialog", { name: /export-controlled/i });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("radio", { name: /^Not export-controlled/ }).check();
    await dialog.getByRole("button", { name: "Continue upload" }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __stepStructureCalls: unknown[] }).__stepStructureCalls)).toEqual([
      { fileId: "file-00000000-0000-4000-8000-000000000001", structure: "part" },
      { fileId: "file-00000000-0000-4000-8000-000000000002", structure: "assembly" },
    ]);
    const proof = process.env.OVD_PROOF_DIR;
    if (proof) await mkdir(proof, { recursive: true });
    await page.goto(`${origin}/assemblies?fixture=client-quoted`);
    await expect(page.getByRole("list", { name: "assemblies", exact: true }).getByText("Synthetic gearbox", { exact: true })).toHaveCount(1);
    await expect(page.getByRole("list", { name: "assemblies", exact: true }).getByText("Synthetic bracket", { exact: true })).toHaveCount(0);
    if (proof) await page.screenshot({ path: path.join(proof, "assembly-list.png"), fullPage: true });
    await page.goto(`${origin}/parts?fixture=client-quoted`);
    await expect(page.getByRole("list", { name: "parts", exact: true }).getByText("Synthetic bracket", { exact: true })).toHaveCount(1);
    await expect(page.getByRole("list", { name: "parts", exact: true }).getByText("Synthetic gearbox", { exact: true })).toHaveCount(0);
    if (proof) await page.screenshot({ path: path.join(proof, "parts-list.png"), fullPage: true });
  } finally {
    await browser.close();
  }
});
