// @vitest-environment node
import { chromium } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootstrapVendor } from "../tools/vendorAuth";
import { resolveVendorSessionProfile } from "../tools/vendorSession";
import { runEvaluationBatch, runQuote } from "../tools/vendorWorkflowSmoke";
import type { VendorQuoteAdapterInput, WorkerConfig } from "../types";
import { getExtendedVendorWorkflow } from "./extendedVendorWorkflows";
import { buildAdapterRegistry, buildLiveEvaluationAdapterRegistry } from "./index";
import { buildOshcutEvaluationDefinition } from "./oshcut";
import { OSHCUT_PORTAL_DISABLED_MESSAGE } from "./oshcutPortalDisabled";
import { buildOshcutProductionPortalDefinition } from "./oshcutProductionPortal";
import { PortalQuoteWorkflowAdapter } from "./portalWorkflow";
import { runProviderPortalKernel } from "./providerPortalKernel";

const workflow = getExtendedVendorWorkflow("oshcut")!;
const definitions = [buildOshcutProductionPortalDefinition(), buildOshcutEvaluationDefinition(workflow)];
const input = { executionContext: "live_evaluation", stagedCadFile: { originalName: "part.step" } } as VendorQuoteAdapterInput;
const liveConfig = { workerMode: "live", workerLiveAdapters: ["oshcut"] } as WorkerConfig;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const gatedConfigs = [
  [{ workerMode: "simulate", workerLiveAdapters: ["oshcut"] }, "oshcut_live_worker_required"],
  [{ workerMode: "live", workerLiveAdapters: [] }, "oshcut_live_adapter_required"],
] as const;

describe("OSH Cut quote-path gates (OVD-1055)", () => {
  it.each(["production_dispatch", "live_evaluation"] as const)("blocks both definitions in %s before session access if worker gates are absent", async (executionContext) => {
    const launchBrowser = vi.fn();
    for (const definition of definitions) for (const [partial, reason] of gatedConfigs) {
      const sessionRead = vi.fn(() => { throw new Error("Unexpected session access"); });
      const config = Object.defineProperty({ ...partial }, "vendorStorageStateJson", { get: sessionRead }) as WorkerConfig;
      await expect(runProviderPortalKernel(definition, config, { ...input, executionContext }, { launchBrowser }))
        .rejects.toMatchObject({ payload: { reason, terminalState: "unsupported", providerInteractionAttempted: false, providerMutationPossible: false } });
      expect(sessionRead).not.toHaveBeenCalled();
    }
    expect(launchBrowser).not.toHaveBeenCalled();
  });

  it.each(["production_dispatch", "live_evaluation"] as const)("requires exact %s authorization before session access", async (executionContext) => {
    const launchBrowser = vi.fn();
    const sessionRead = vi.fn(() => { throw new Error("Unexpected session access"); });
    const config = Object.defineProperty({ ...liveConfig }, "vendorStorageStateJson", { get: sessionRead });
    for (const definition of definitions) {
      await expect(runProviderPortalKernel(definition, config, { ...input, executionContext }, { launchBrowser }))
        .rejects.toMatchObject({ payload: { terminalState: "unsupported", providerInteractionAttempted: false } });
    }
    expect(sessionRead).not.toHaveBeenCalled();
    expect(launchBrowser).not.toHaveBeenCalled();
  });

  it("gates registry and direct workflow quote/local evaluation paths", async () => {
    const launch = vi.spyOn(chromium, "launch");
    const evaluation = buildLiveEvaluationAdapterRegistry(liveConfig).oshcut!;
    await expect(evaluation.evaluateLocally!(input)).rejects.toMatchObject({ payload: { reason: "evaluation_export_control_authorization_missing" } });
    await expect(evaluation.quote(input)).rejects.toMatchObject({ payload: { reason: "evaluation_export_control_authorization_missing" } });
    for (const [partial, reason] of gatedConfigs) {
      const config = partial as unknown as WorkerConfig;
      if (partial.workerMode !== "live") await expect(buildAdapterRegistry(config).oshcut!.quote(input))
        .rejects.toMatchObject({ payload: { reason } });
      else expect(buildAdapterRegistry(config).oshcut).toBeUndefined();
      for (const definition of definitions) {
        const adapter = new PortalQuoteWorkflowAdapter("oshcut", config, workflow, definition);
        await expect(adapter.quote(input)).rejects.toMatchObject({ payload: { reason } });
        await expect(adapter.evaluateLocally(input)).rejects.toMatchObject({ payload: { reason } });
      }
    }
    expect(launch).not.toHaveBeenCalled();
  });

  it("refuses a generic OSH Cut definition without the binding", async () => {
    const definition = buildOshcutProductionPortalDefinition();
    delete definition.configurationBinding;
    await expect(runProviderPortalKernel(definition, liveConfig, input)).rejects.toThrow(OSHCUT_PORTAL_DISABLED_MESSAGE);
  });

  it("keeps removal and session bootstrap refused before capability access or launch", async () => {
    const launch = vi.spyOn(chromium, "launch");
    const access = vi.fn(() => { throw new Error("Unexpected capability access"); });
    for (const definition of definitions) await expect(definition.hooks.cleanup!(new Proxy({} as never, { get: access }), input))
      .rejects.toThrow(OSHCUT_PORTAL_DISABLED_MESSAGE);
    await expect(bootstrapVendor("oshcut", null)).rejects.toThrow(OSHCUT_PORTAL_DISABLED_MESSAGE);
    expect(() => resolveVendorSessionProfile("oshcut")).toThrow(OSHCUT_PORTAL_DISABLED_MESSAGE);
    expect(access).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it("gates harness calls without invoking setup or a browser", async () => {
    const buildRegistry = vi.fn();
    await expect(runQuote({ workerMode: "simulate" } as WorkerConfig, {} as never, "oshcut", 1, {} as never, buildRegistry))
      .rejects.toMatchObject({ payload: { reason: "oshcut_live_worker_required" } });
    const stageFiles = vi.fn();
    await expect(runEvaluationBatch({ vendors: ["oshcut"], oshcutPackage: null, quantities: [1] } as never, { stageFiles, buildRegistry }))
      .rejects.toThrow(/OSH Cut/);
    expect(buildRegistry).not.toHaveBeenCalled();
    expect(stageFiles).not.toHaveBeenCalled();
  });
});
