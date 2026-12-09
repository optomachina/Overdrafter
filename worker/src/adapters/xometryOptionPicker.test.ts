import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import type { Page } from "patchright";
import { sandboxedChromiumLaunchOptions } from "../../test-support/localPortalBrowserFixture.js";
import { configureXometryOptionPicker } from "./xometryOptionPicker.js";

let browser: Browser;
// Chromium start-up can exceed the default 10s hook deadline on a loaded CI shard.
beforeAll(async () => { browser = await chromium.launch({ headless: true, ...sandboxedChromiumLaunchOptions() }); }, 60_000);
afterAll(async () => { await browser?.close(); }, 45_000);

function fixture(field: string, id: string, current: string, options: string[], confirm = false, update = true) {
  const dropdown = id.replace("-select-", "-select-dropdown-");
  return `
    <div data-testid="${id}" class="OptionSelectPicker-styles__PickerRoot-fixture" style="width:600px;height:100px">
      <div id="${id}" role="button" tabindex="0" aria-haspopup="listbox"
        aria-expanded="false" aria-label="${field}: ${current}" style="width:100px">Open ${field}</div>
      <span style="position:absolute;left:200px;top:0;width:400px;height:100px">Panel subtree</span>
    </div>
    <div data-testid="${dropdown}" hidden><div role="listbox" aria-label="${field}">
      <div role="group" aria-label="Available">
        ${options.map((label) => `<div role="option" aria-selected="false"><span data-option-name="">${label}</span></div>`).join("")}
      </div>
    </div></div>
    <div role="dialog" aria-modal="true" hidden>Change process to CNC?
      <button>Cancel</button><button>Change Process</button>
    </div>
    <script>
      const trigger = document.getElementById('${id}');
      const panel = document.querySelector('[data-testid="${dropdown}"]');
      const dialog = document.querySelector('[role="dialog"]');
      trigger.onclick = () => { panel.hidden = false; trigger.setAttribute('aria-expanded', 'true'); };
      function apply(label) {
        ${update ? confirm
          ? `setTimeout(() => { const rebuilt = trigger.cloneNode(true); rebuilt.setAttribute('aria-label', '${field}: ' + label); trigger.replaceWith(rebuilt); }, 25);`
          : `trigger.setAttribute('aria-label', '${field}: ' + label);` : ""}
        trigger.setAttribute('aria-expanded', 'false'); panel.hidden = true;
      }
      document.querySelectorAll('[role="option"]').forEach(option => {
        option.onclick = () => {
          ${confirm ? `panel.hidden = true; dialog.hidden = false;
          dialog.querySelectorAll('button')[1].onclick = () => { dialog.hidden = true; apply(option.textContent); };` : "apply(option.textContent);"}
        };
      });
    </script>`;
}

async function withFixture(html: string, run: (page: Page) => Promise<void>) {
  const page = await browser.newPage();
  // Fixtures cannot navigate to a provider or fetch external resources.
  await page.route("**/*", (route) => route.abort());
  try { await page.setContent(html); await run(page); } finally { await page.close(); }
}

describe("Xometry OptionSelectPicker offline fixtures", { timeout: 30_000 }, () => {
  it("clicks the inner trigger and prefers best-available material over plate/bar options", async () => {
    await withFixture(fixture("Material", "material-select-material-select", "Aluminum 5052", [
      "Aluminum 6061-T651, Plate", "Aluminum 6061-T6/T6511, Bar/Rod", "Aluminum 6061-T6x (Best Available)",
    ]), async (page) => {
      expect(await configureXometryOptionPicker(page, "material", ["6061-T6", "6061"]))
        .toBe("Aluminum 6061-T6x (Best Available)");
    });
  });
  it("maps CNC exactly, confirms process change, and verifies the rebuilt value", async () => {
    await withFixture(fixture("Process", "option-select-process", "Sheet Cutting", ["CNC Turning", "CNC"], true), async (page) => {
      expect(await configureXometryOptionPicker(page, "process", ["CNC Machining"])).toBe("CNC");
      expect(await page.getByRole("dialog").isVisible()).toBe(false);
      expect(await page.locator("#option-select-process").getAttribute("aria-label")).toBe("Process: CNC");
    });
  });
  it("prefers an exact temper over stock-specific variants when best-available is absent", async () => {
    await withFixture(fixture("Material", "material-select-material-select", "Aluminum 5052", [
      "Aluminum 6061-T6/T6511, Bar/Rod", "Aluminum 6061-T6",
    ]), async (page) => {
      expect(await configureXometryOptionPicker(page, "material", ["6061-T6", "6061"]))
        .toBe("Aluminum 6061-T6");
    });
  });
  it("does not reopen an already matching material", async () => {
    await withFixture(fixture("Material", "material-select-material-select", "Aluminum 6061-T6x (Best Available)", []), async (page) => {
      expect(await configureXometryOptionPicker(page, "material", ["6061-T6", "6061"])).toBe("Aluminum 6061-T6x (Best Available)");
      expect(await page.locator("#material-select-material-select").getAttribute("aria-expanded")).toBe("false");
    });
  });
  it("accepts the current precision tolerance and selects a tighter requested value", async () => {
    await withFixture(fixture("Precision Tolerance", "option-select-tolerances-radio-metal", "±.005″ (±0.13mm)", ["±.010″", "±.005″", "±.001″"]), async (page) => {
      await configureXometryOptionPicker(page, "tolerance", [], 0.005);
      expect(await page.locator("#option-select-tolerances-radio-metal").getAttribute("aria-expanded")).toBe("false");
      expect(await configureXometryOptionPicker(page, "tolerance", [], 0.002)).toBe("±.001″");
    });
  });
  it("sets and verifies finish", async () => {
    await withFixture(fixture("Finish", "finish-select-finish-multiselect", "Anodize", ["Standard"]), async (page) => {
      expect(await configureXometryOptionPicker(page, "finish", ["As Machined", "Standard"])).toBe("Standard");
    });
  });
  it("never accepts a multiselect finish that carries extra selected tags", async () => {
    await withFixture(fixture("Finish", "finish-select-finish-multiselect", "Standard, Black Anodize", ["Standard"], false, false), async (page) => {
      await expect(configureXometryOptionPicker(page, "finish", ["Standard"], null, 200))
        .rejects.toMatchObject({ code: "selector_failure", payload: { reason: "selection_not_verified" } });
    });
  });
  it("fails closed when clicking an option does not change the trigger", async () => {
    await withFixture(fixture("Material", "material-select-material-select", "Aluminum 5052", ["Aluminum 6061-T6"], false, false), async (page) => {
      await expect(configureXometryOptionPicker(page, "material", ["6061-T6"], null, 200))
        .rejects.toMatchObject({ code: "selector_failure", payload: { terminalState: "selector_drift", reason: "selection_not_verified" } });
    });
  });
});
