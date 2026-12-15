// @vitest-environment node
import fs from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chromium } from "playwright";
import { authorizeLiveEvaluationInput } from "../liveEvaluationFiles";
import { buildLiveEvaluationAdapterRegistry } from "./index";
import type { VendorQuoteAdapterInput } from "../types";
import { productionCadStager, observedLiveConfig } from "../../test-support/productionPortalTestHarness";
import { oshcutDispatchAuthorization, oshcutDispatchEnvelope } from "../../test-support/oshcutDispatchFixture";
import { oshcutRowFixture } from "../../test-support/oshcutRowFixture";
import { buildOshcutProductionPortalDefinition } from "./oshcutProductionPortal";
import { oshcutFileName } from "./oshcutRowBinding";
import { buildExpectedProviderPortalApproval, runProviderPortalKernel } from "./providerPortalKernel";

const dirs: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))); });

async function setup(quantity = 10, thickness = 0.25, evaluation = false) {
  const fixture = await oshcutRowFixture();
  const cad = await productionCadStager("oshcut", dirs)();
  const envelope = oshcutDispatchEnvelope({ cadSha256: cad.trustedContentSha256, requestedQuantity: quantity });
  let input = {
    executionContext: "production_dispatch", requestedQuantity: quantity,
    stagedCadFile: cad, stagedDrawingFile: null,
    providerDispatchAuthorization: oshcutDispatchAuthorization(envelope),
    requirement: { material: "Aluminum 6061-T6", spec_snapshot: {
      process: "Laser Cutting", geometryFamily: "flat_sheet", sheetThicknessInch: thickness,
    } },
  } as VendorQuoteAdapterInput;
  if (evaluation) {
    input = (await authorizeLiveEvaluationInput({
      ...input, executionContext: "live_evaluation", providerDispatchAuthorization: undefined,
      liveEvaluationAuthorization: { nonExportControlled: true, cadFileSha256: cad.trustedContentSha256, drawingFileSha256: null },
      providerPortalExecutionScope: { cadPath: cad.localPath, drawingPath: null, requestedQuantities: [quantity] },
    }))!;
    input.providerPortalApproval = buildExpectedProviderPortalApproval(buildOshcutProductionPortalDefinition(), input)!;
  }
  const config = observedLiveConfig("oshcut").config;
  fixture.upload.mockImplementation(async (file) => { fixture.add(file.name, `${thickness.toFixed(3)} in`); });
  const run = () => runProviderPortalKernel(buildOshcutProductionPortalDefinition({ controlWaitMs: 0, priceWaitMs: 0 }),
    config, input, { launchBrowser: async () => fixture.browser, captureEvidence: async () => [] });
  return { ...fixture, input, config, run };
}

const stopped = { payload: { terminalState: "selector_drift", providerMutationPossible: true } };

describe("OSH Cut exact uploaded-row configuration through the kernel (OVD-1055)", () => {
  it.each([1, 10, 100])("configures quantity %s only on the adopted beta plate and reads only its prices", async (quantity) => {
    const fixture = await setup(quantity);
    const result = await fixture.run();
    expect(result).toMatchObject({ state: "offers_extracted", offers: [{ quantity, unitPriceUsd: 5, totalPriceUsd: 5 * quantity }] });
    expect(fixture.mutations).toEqual([`fill:${quantity}`, "click:Select material", "click:6061 T6 Aluminum", 'click:0.250"']);
    expect(fixture.document.querySelector<HTMLInputElement>('.part input')!.value).toBe(String(quantity));
    expect(fixture.document.querySelector<HTMLInputElement>('input[name="quantity"]')!.value).toBe("777");
    expect(result.cartCleanup).toMatchObject({ status: "failed", removed: 0 });
    expect(fixture.document.querySelectorAll('.part')).toHaveLength(1);
  });

  it("adopts the captured nesting with a filename text node beside Select material", async () => {
    const fixture = await setup();
    fixture.upload.mockImplementation(async (file) => {
      const row = fixture.add(file.name);
      const information = row.querySelector(".cartInformationArea")!;
      expect(information.textContent).toBe(`${file.name} Select material`);
      expect(information.firstChild!.textContent).toBe(`${file.name} `);
      expect(information.querySelector("span.error.link")!.textContent).toBe("Select material");
    });
    expect(await fixture.run()).toMatchObject({ state: "offers_extracted" });
    expect(fixture.mutations).toHaveLength(4);
  });

  it.each(["nested suffix", "duplicate filename", "unknown child", "missing separator"])("refuses an unverified filename anchor: %s", async (change) => {
    const fixture = await setup();
    fixture.upload.mockImplementation(async (file) => {
      const information = fixture.add(file.name).querySelector(".cartInformationArea")!;
      if (change === "nested suffix") information.insertAdjacentHTML("beforeend", "<span>.bak</span>");
      if (change === "duplicate filename") information.prepend(fixture.document.createTextNode(file.name));
      if (change === "unknown child") information.querySelector("span")!.className = "unverified";
      if (change === "missing separator") information.firstChild!.textContent = file.name;
    });
    await expect(fixture.run()).rejects.toMatchObject(stopped);
    expect(fixture.mutations).toEqual([]);
  });

  it("runs operator-authorized local evaluation through the actual registry and kernel", async () => {
    const fixture = await setup(10, 0.25, true);
    vi.spyOn(chromium, "launch").mockResolvedValue(fixture.browser);
    const adapter = buildLiveEvaluationAdapterRegistry(fixture.config).oshcut!;
    expect(adapter.evaluateLocallyReachesProvider).toBe(true);
    const result = await adapter.evaluateLocally!(fixture.input);
    expect(result).toMatchObject({ unitPriceUsd: 5, totalPriceUsd: 50 });
    expect(fixture.mutations).toHaveLength(4);
  });

  it.each(["absent", "wrong provider", "wrong quantity", "wrong origin"])("rejects %s operator approval before session access or browser launch", async (condition) => {
    const fixture = await setup(10, 0.25, true);
    if (condition === "absent") fixture.input.providerPortalApproval = undefined;
    if (condition === "wrong provider") fixture.input.providerPortalApproval!.providerKey = "quickparts";
    if (condition === "wrong quantity") fixture.input.providerPortalApproval!.requestedQuantities = [100];
    if (condition === "wrong origin") fixture.input.providerPortalApproval!.allowedOrigins = ["https://www.oshcut.com"];
    const launch = vi.spyOn(chromium, "launch");
    await expect(fixture.run()).rejects.toMatchObject({ payload: { terminalState: "unsupported", providerInteractionAttempted: false } });
    expect(fixture.upload).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(fixture.mutations).toEqual([]);
  });

  it("supports 0.125 in plate using the row's thickness", async () => {
    const fixture = await setup(10, 0.125);
    expect(await fixture.run()).toMatchObject({ state: "offers_extracted" });
    expect(fixture.mutations.at(-1)).toBe('click:0.125"');
  });

  it.each([0.125, 0.25])("replays checkbox selection and the configured bare span for %s in plate", async (thickness) => {
    const fixture = await setup(10, thickness);
    const selected: string[] = [];
    fixture.document.addEventListener("change", (event) => {
      const target = event.target as HTMLInputElement;
      if (target.type === "checkbox" && target.checked) selected.push(target.closest(".filterItem")!.textContent!.trim());
    }, true);
    expect(await fixture.run()).toMatchObject({ state: "offers_extracted", offers: [{ totalPriceUsd: 50 }] });
    expect(selected).toEqual(["6061 T6 Aluminum", `${thickness.toFixed(3)}"`]);
    const information = fixture.document.querySelector(".part .cartInformationArea")!;
    expect(oshcutFileName(information)).toBe(fixture.input.stagedCadFile!.originalName);
    expect(information.firstChild!.textContent).toBe(`${fixture.input.stagedCadFile!.originalName} `);
    expect(information.lastChild!.textContent).toBe(`6061 T6 Aluminum ${thickness.toFixed(3)}"`);
    expect((information.lastChild as Element).outerHTML).toBe(`<span>6061 T6 Aluminum ${thickness.toFixed(3)}"</span>`);
    expect(fixture.document.querySelector(".Slideover")).toBeNull();
  });

  it.each(['5052 Aluminum 0.250"', '6061 T6 Aluminum 0.375"', '6061 T6 Aluminum 0.25"',
    '6061 T6 Aluminum 0.250" extra', '6061 T6 Aluminum', '6061 T6 Aluminum 0.250" ', '6061 T6 Aluminum 0.250"\n'])(
    "refuses an unpermitted configured-material label: %s", async (label) => {
      const fixture = await setup();
      fixture.onBeforePriceRead(() => { fixture.document.querySelector(".part .cartInformationArea span")!.textContent = label; });
      await expect(fixture.run()).rejects.toMatchObject(stopped);
      expect(oshcutFileName(fixture.document.querySelector(".part .cartInformationArea")!)).toBeNull();
    });

  it("keeps exact filename proof after the configured-span transition", async () => {
    const fixture = await setup();
    fixture.onBeforePriceRead(() => {
      fixture.document.querySelector(".part .cartInformationArea")!.firstChild!.textContent += ".bak";
    });
    await expect(fixture.run()).rejects.toMatchObject(stopped);
  });

  it("rejects a supported configured label whose thickness disagrees with the approved part", async () => {
    const fixture = await setup();
    fixture.onBeforePriceRead(() => {
      fixture.document.querySelector(".part .cartInformationArea span")!.textContent = '6061 T6 Aluminum 0.125"';
    });
    await expect(fixture.run()).rejects.toMatchObject({ payload: { reason: "oshcut_row_thickness_mismatch" } });
  });

  it.each(["reparented control", "control outside row", "competing row", "renamed row", "changed thickness", "disabled control"])(
    "repeats the complete ownership proof between input and change: %s", async (change) => {
      const fixture = await setup();
      let inputs = 0;
      let changes = 0;
      fixture.upload.mockImplementation(async (file) => {
        const row = fixture.add(file.name);
        const control = row.querySelector<HTMLInputElement>(".cartQuantity input")!;
        control.addEventListener("change", () => { changes++; });
        control.addEventListener("input", () => {
          inputs++;
          if (change === "reparented control") fixture.add("foreign.step").querySelector(".cartQuantity")!.append(control);
          if (change === "control outside row") fixture.document.body.append(control);
          if (change === "competing row") fixture.add("foreign.step");
          if (change === "renamed row") row.querySelector(".cartInformationArea")!.firstChild!.textContent = "foreign.step ";
          if (change === "changed thickness") row.querySelector(".cartThickness")!.textContent = "0.125 in";
          if (change === "disabled control") control.disabled = true;
        });
      });
      await expect(fixture.run()).rejects.toMatchObject(stopped);
      expect(inputs).toBe(1);
      expect(changes).toBe(0);
      expect(fixture.mutations).toEqual(["fill:10"]);
    });

  it.each(["missing input", "missing container", "duplicate container"])(
    "refuses a %s despite a decoy notes input, with zero writes", async (condition) => {
      const fixture = await setup();
      fixture.upload.mockImplementation(async (file) => {
        const row = fixture.add(file.name);
        row.insertAdjacentHTML("beforeend", '<input class="input" name="notes" value="keep notes">');
        if (condition === "missing input") row.querySelector(".cartQuantity input")!.remove();
        if (condition === "missing container") row.querySelector(".cartQuantity")!.remove();
        if (condition === "duplicate container") row.insertAdjacentHTML("beforeend", '<div class="cartQuantity"></div>');
      });
      await expect(fixture.run()).rejects.toMatchObject(stopped);
      expect(fixture.mutations).toEqual([]);
      expect(fixture.document.querySelector<HTMLInputElement>('input[name="notes"]')!.value).toBe("keep notes");
      expect(fixture.document.querySelector<HTMLInputElement>(".cartQuantity input")?.value ?? "1").toBe("1");
    });

  it.each(["missing", "duplicated"])("rechecks a quantity container %s after asynchronous proof", async (condition) => {
    const fixture = await setup();
    fixture.onBeforeMutation(() => {
      const row = fixture.document.querySelector(".part")!;
      if (condition === "missing") row.querySelector(".cartQuantity")!.remove();
      else row.insertAdjacentHTML("beforeend", '<div class="cartQuantity"></div>');
      row.insertAdjacentHTML("beforeend", '<input class="input" name="notes" value="keep notes">');
    });
    await expect(fixture.run()).rejects.toMatchObject(stopped);
    expect(fixture.mutations).toEqual([]);
    expect(fixture.document.querySelector<HTMLInputElement>('input[name="notes"]')!.value).toBe("keep notes");
  });

  it("fills only the quantity container input when a notes input is also present", async () => {
    const fixture = await setup();
    fixture.upload.mockImplementation(async (file) => {
      fixture.add(file.name).insertAdjacentHTML("afterbegin", '<input class="input" name="notes" value="keep notes">');
    });
    expect(await fixture.run()).toMatchObject({ state: "offers_extracted" });
    expect(fixture.document.querySelector<HTMLInputElement>('input[name="notes"]')!.value).toBe("keep notes");
    expect(fixture.document.querySelector<HTMLInputElement>(".cartQuantity input")!.value).toBe("10");
  });

  it.each(["before upload", "after upload"])("rejects an unrelated row %s without configuring anything", async (when) => {
    const fixture = await setup();
    if (when === "before upload") fixture.add("unrelated.step");
    else fixture.upload.mockImplementation(async (file) => { fixture.add(file.name); fixture.add("unrelated.step"); });
    await expect(fixture.run()).rejects.toMatchObject({ payload: { terminalState: when === "before upload" ? "manual_review" : "selector_drift" } });
    expect(fixture.mutations).toEqual([]);
    if (when === "before upload") expect(fixture.upload).not.toHaveBeenCalled();
  });

  it("rejects a row appearing between the empty-cart check and upload before any configuration", async () => {
    const fixture = await setup();
    fixture.input.beforeProviderDisclosure = async () => { fixture.add("late-existing.step"); };
    await expect(fixture.run()).rejects.toMatchObject(stopped);
    expect(fixture.mutations).toEqual([]);
    expect(fixture.document.querySelectorAll('.part')).toHaveLength(2);
  });

  it("rejects a pre-existing row even when its full filename matches", async () => {
    const fixture = await setup();
    fixture.add();
    await expect(fixture.run()).rejects.toMatchObject({ payload: { terminalState: "manual_review", providerMutationPossible: false } });
    expect(fixture.upload).not.toHaveBeenCalled();
    expect(fixture.mutations).toEqual([]);
  });

  it.each(["prefix-part.step", "part.step.bak", "part.step ", "part.STEP"])("rejects partial or normalized filename %s", async (name) => {
    const fixture = await setup();
    fixture.upload.mockImplementation(async () => { fixture.add(name); });
    await expect(fixture.run()).rejects.toMatchObject(stopped);
    expect(fixture.mutations).toEqual([]);
  });

  it("rejects two matching rows before any configuration", async () => {
    const fixture = await setup();
    fixture.upload.mockImplementation(async (file) => { fixture.add(file.name); fixture.add(file.name); });
    await expect(fixture.run()).rejects.toMatchObject(stopped);
    expect(fixture.mutations).toEqual([]);
  });

  it.each([1, 2, 3, 4])("rechecks ownership after the kill-switch await at mutation %s", async (mutation) => {
    const fixture = await setup();
    let calls = 0;
    fixture.input.providerKillSwitchCheckpoint = async (stage) => {
      // The kernel first checks before entering configuration, then each bound mutation checks.
      if (stage === "before_configure" && ++calls === mutation + 1) fixture.add("late.step");
    };
    await expect(fixture.run()).rejects.toMatchObject(stopped);
    expect(fixture.mutations).toHaveLength(mutation - 1);
  });

  it.each([1, 2, 3, 4])("rejects a row rendered after asynchronous proof at mutation %s", async (mutation) => {
    const fixture = await setup();
    let calls = 0;
    fixture.onBeforeMutation(() => { if (++calls === mutation) fixture.add("last-moment.step"); });
    await expect(fixture.run()).rejects.toMatchObject(stopped);
    expect(fixture.mutations).toHaveLength(mutation - 1);
  });

  it.each([false, true])("refuses a competing row inserted into a shadow root after ownership proof (nested=%s)", async (nested) => {
    const fixture = await setup();
    fixture.onBeforeMutation(() => {
      const host = fixture.document.createElement("div");
      fixture.document.body.append(host);
      let shadow = host.attachShadow({ mode: "open" });
      if (nested) {
        const nestedHost = fixture.document.createElement("div");
        shadow.append(nestedHost);
        shadow = nestedHost.attachShadow({ mode: "open" });
      }
      shadow.append(fixture.add("shadow-competitor.step"));
    });
    await expect(fixture.run()).rejects.toMatchObject(stopped);
    expect(fixture.mutations).toEqual([]);
    expect(fixture.document.querySelector<HTMLInputElement>(".part input")!.value).toBe("1");
    expect(await fixture.page.locator(":has(> .cartInformationArea)").count()).toBe(2);
  });

  it("rejects a thickness change after asynchronous proof before quantity fill", async () => {
    const fixture = await setup();
    fixture.onBeforeMutation(() => { fixture.document.querySelector('.part .cartThickness')!.textContent = "0.125 in"; });
    await expect(fixture.run()).rejects.toMatchObject({ payload: { reason: "oshcut_row_thickness_mismatch" } });
    expect(fixture.mutations).toEqual([]);
  });

  it.each(["removed", "replaced", "renamed"])("stops on an adopted row that is %s", async (change) => {
    const fixture = await setup();
    let calls = 0;
    fixture.input.providerKillSwitchCheckpoint = async (stage) => {
      if (stage !== "before_configure" || ++calls !== 3) return;
      const row = fixture.document.querySelector('.part')!;
      if (change === "renamed") row.querySelector('.cartInformationArea')!.firstChild!.textContent = "other.step ";
      else { row.remove(); if (change === "replaced") fixture.add(); }
    };
    await expect(fixture.run()).rejects.toMatchObject(stopped);
    expect(fixture.mutations).toEqual(["fill:10"]);
  });

  it.each(["0.125 in", "6.35 mm", "", "0.250 in extra"])("refuses mismatching or unproved row thickness %s before filling", async (thickness) => {
    const fixture = await setup();
    fixture.upload.mockImplementation(async (file) => { fixture.add(file.name, thickness); });
    await expect(fixture.run()).rejects.toMatchObject({ payload: { reason: "oshcut_row_thickness_mismatch" } });
    expect(fixture.mutations).toEqual([]);
  });

  it.each(["wrong heading", "two panels", "duplicate filter", "replacement panel"])("refuses %s before clicking a filter", async (change) => {
    const fixture = await setup();
    let calls = 0;
    fixture.input.providerKillSwitchCheckpoint = async (stage) => {
      if (stage !== "before_configure" || ++calls !== 4) return;
      const panel = fixture.document.querySelector('.Slideover')!;
      if (change === "wrong heading") panel.querySelector('h2')!.textContent = "Select Material - other.step";
      if (change === "two panels") fixture.document.body.append(panel.cloneNode(true));
      if (change === "replacement panel") panel.replaceWith(panel.cloneNode(true));
      if (change === "duplicate filter") panel.append(panel.querySelectorAll('.filterItem')[1].cloneNode(true));
    };
    await expect(fixture.run()).rejects.toMatchObject(stopped);
    expect(fixture.mutations).toEqual(["fill:10", "click:Select material"]);
  });

  it("refuses a part with unknown thickness before upload", async () => {
    const fixture = await setup();
    fixture.input.requirement.spec_snapshot = { process: "Laser Cutting", geometryFamily: "flat_sheet" };
    expect(await fixture.run()).toMatchObject({ state: "unavailable", reason: "oshcut_thickness_unknown", providerMutationPossible: false });
    expect(fixture.upload).not.toHaveBeenCalled();
    expect(fixture.mutations).toEqual([]);
  });

  it("refuses a material outside 6061-T6 before upload", async () => {
    const fixture = await setup();
    fixture.input.requirement.material = "Aluminum 5052-H32";
    expect(await fixture.run()).toMatchObject({ state: "unsupported", reason: "material_outside_envelope" });
    expect(fixture.upload).not.toHaveBeenCalled();
    expect(fixture.mutations).toEqual([]);
  });

  it.each(["replaced", "reparented"])("reads current owned price cells when the old cells are %s before the atomic read", async (change) => {
    const fixture = await setup();
    let raced = false;
    fixture.onBeforePriceRead(() => {
      if (raced) return;
      raced = true;
      const row = fixture.document.querySelector(".part")!;
      for (const [selector, price] of [[".cartSinglePrice", "$7.00"], [".cartExtendedPrice", "$70.00"]]) {
        const old = row.querySelector(selector)!;
        const replacement = old.cloneNode(true) as Element;
        replacement.textContent = price;
        if (change === "reparented") fixture.document.body.append(old);
        else old.remove();
        row.append(replacement);
      }
    });
    expect(await fixture.run()).toMatchObject({
      state: "offers_extracted", offers: [{ quantity: 10, unitPriceUsd: 7, totalPriceUsd: 70 }],
    });
    expect(raced).toBe(true);
    expect(fixture.mutations).toHaveLength(4);
  });

  it("withholds a quote when price cells leave the adopted row without replacements", async () => {
    const fixture = await setup();
    fixture.onBeforePriceRead(() => {
      const row = fixture.document.querySelector(".part")!;
      fixture.document.body.append(...row.querySelectorAll(".cartSinglePrice, .cartExtendedPrice"));
    });
    expect(await fixture.run()).toMatchObject({ state: "selector_drift", offers: [] });
    expect(fixture.mutations).toHaveLength(4);
  });

  it("reads unit and extended prices from one consistent DOM snapshot", async () => {
    const fixture = await setup();
    let price = 7;
    fixture.onBeforePriceRead(() => {
      const row = fixture.document.querySelector(".part")!;
      row.querySelector(".cartSinglePrice")!.textContent = `$${price}.00`;
      row.querySelector(".cartExtendedPrice")!.textContent = `$${price * 10}.00`;
      price += 2;
    });
    expect(await fixture.run()).toMatchObject({
      state: "offers_extracted", offers: [{ quantity: 10, unitPriceUsd: 7, totalPriceUsd: 70 }],
    });
  });

  it.each(["replaced", "renamed", "competing shadow row"])("withholds prices if ownership is %s after the asynchronous read proof", async (change) => {
    const fixture = await setup();
    let raced = false;
    fixture.onBeforePriceRead(() => {
      if (raced) return;
      raced = true;
      const row = fixture.document.querySelector(".part")!;
      if (change === "replaced") row.replaceWith(row.cloneNode(true));
      if (change === "renamed") row.querySelector(".cartInformationArea")!.firstChild!.textContent = "other.step ";
      if (change === "competing shadow row") {
        const host = fixture.document.createElement("div");
        fixture.document.body.append(host);
        host.attachShadow({ mode: "open" }).append(fixture.add("competing.step"));
      }
    });
    await expect(fixture.run()).rejects.toMatchObject(stopped);
    expect(raced).toBe(true);
    expect(fixture.mutations).toHaveLength(4);
  });

  it("withholds prices if another row appears after the last configuration mutation", async () => {
    const fixture = await setup();
    const original = fixture.page.waitForLoadState;
    fixture.page.waitForLoadState = async (...args) => { await original(...args); fixture.add("late.step"); };
    await expect(fixture.run()).rejects.toMatchObject(stopped);
    expect(fixture.mutations).toHaveLength(4);
  });
});
