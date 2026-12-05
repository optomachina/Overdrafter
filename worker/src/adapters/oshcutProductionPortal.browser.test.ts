// @vitest-environment node
import fs from "node:fs/promises";
import { chromium } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VendorQuoteAdapterInput, WorkerConfig } from "../types";
import { getExtendedVendorWorkflow } from "./extendedVendorWorkflows";
import { buildOshcutEvaluationDefinition } from "./oshcut";
import { buildOshcutProductionPortalDefinition } from "./oshcutProductionPortal";
import { runProviderPortalKernel } from "./providerPortalKernel";
import { createLocalPortalBrowserSession, PRODUCTION_PORTAL_BROWSER_TIMEOUT_MS } from "../../test-support/localPortalBrowserFixture";
import { oshcutDispatchAuthorization, oshcutDispatchEnvelope } from "../../test-support/oshcutDispatchFixture";

afterEach(() => vi.restoreAllMocks());

describe("OSH Cut worker gates before browser launch", () => {
  it.each(["production_dispatch", "live_evaluation"] as const)("refuses %s without live mode or session access", async (executionContext) => {
    const launch = vi.spyOn(chromium, "launch");
    const launchBrowser = vi.fn();
    const access = vi.fn(() => { throw new Error("Unexpected session access"); });
    const config = { workerMode: "simulate", get vendorStorageStateJson() { return access(); } } as unknown as WorkerConfig;
    const definitions = [buildOshcutProductionPortalDefinition(), buildOshcutEvaluationDefinition(getExtendedVendorWorkflow("oshcut")!)];
    for (const definition of definitions) {
      await expect(runProviderPortalKernel(definition, config, { executionContext } as VendorQuoteAdapterInput, { launchBrowser }))
        .rejects.toMatchObject({ payload: { reason: "oshcut_live_worker_required" } });
    }
    expect(access).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(launchBrowser).not.toHaveBeenCalled();
  });
});

describe("OSH Cut row-bound configuration in an offline browser fixture (OVD-1055)", () => {
  const session = createLocalPortalBrowserSession({
    vendor: "oshcut", host: "app.oshcut.com", pagePath: "/cart", cookieDomain: "app.oshcut.com",
    cadBytes: "synthetic 24 x 24 x 0.250 in plate with round holes; no geometry disclosed",
    tempPrefix: "oshcut-row-browser-",
    buildDefinition: () => buildOshcutProductionPortalDefinition({ controlWaitMs: 100, priceWaitMs: 100 }),
    bindAuthorization: (binding) => {
      const envelope = oshcutDispatchEnvelope(binding);
      return { envelope, authorization: oshcutDispatchAuthorization(envelope) };
    },
    extraInput: { requirement: { material: "Aluminum 6061-T6", spec_snapshot: {
      process: "Laser Cutting", geometryFamily: "flat_sheet", sheetThicknessInch: 0.25,
    } } as VendorQuoteAdapterInput["requirement"] },
  });
  const fixture = () => fs.readFile(new URL("../../test-support/fixtures/oshcut-row-bound-cart.html", import.meta.url), "utf8");

  it.each([1, 10, 100])("quotes quantity %s using the adopted row, ignoring page-wide price decoys", async (quantity) => {
    const { output, error, observed } = await session.quoteAgainst(await fixture(), quantity);
    expect(error).toBeNull();
    expect(output).toMatchObject({ unitPriceUsd: 5, totalPriceUsd: 5 * quantity });
    session.expectOnlyProviderHost(observed);
  }, PRODUCTION_PORTAL_BROWSER_TIMEOUT_MS);

  it.each(["before upload", "after upload", "partial filename"])("stops on %s without an offer", async (condition) => {
    let html = await fixture();
    if (condition === "before upload") html += '<script>addPart("unrelated.step")</script>';
    if (condition === "after upload") html += '<script>document.querySelector("#cad").addEventListener("change", () => addPart("unrelated.step"))</script>';
    if (condition === "partial filename") html = html.replace('addPart(event.target.files[0].name)', 'addPart(event.target.files[0].name + ".bak")');
    const { output, error } = await session.quoteAgainst(html, 10);
    expect(output).toBeNull();
    expect(error).toMatchObject({ payload: { terminalState: condition === "before upload" ? "manual_review" : "selector_drift" } });
  }, PRODUCTION_PORTAL_BROWSER_TIMEOUT_MS);
});
