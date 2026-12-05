// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import { FictivAdapter } from "./fictiv";
import { ProtolabsAdapter } from "./protolabs";
import { SendCutSendAdapter } from "./sendcutsend";
import { buildAdapterRegistry } from "./index";
import { EXTENDED_VENDOR_WORKFLOWS } from "./extendedVendorWorkflows";
import type { VendorQuoteAdapterInput, WorkerConfig } from "../types";
import { fictivDispatchAuthorization, fictivDispatchEnvelope } from "../../test-support/fictivDispatchFixture";

function sortAlphabetically(values: string[]) {
  return [...values].sort((left, right) => left.localeCompare(right));
}

function makeConfig(overrides: Partial<WorkerConfig> = {}): WorkerConfig {
  return {
    supabaseUrl: "https://example.supabase.co",
    supabaseServiceRoleKey: "service-role-key",
    workerMode: "simulate",
    workerLiveAdapters: ["xometry"],
    workerName: "worker-1",
    pollIntervalMs: 5000,
    pricingModelEnabled: false,
    pricingModelMinConfidence: 0.7,
    httpHost: "127.0.0.1",
    httpPort: 8080,
    workerTempDir: path.resolve(".tmp/overdrafter-worker"),
    artifactBucket: "quote-artifacts",
    playwrightHeadless: true,
    playwrightCaptureTrace: false,
    browserTimeoutMs: 30000,
    playwrightDisableSandbox: false,
    playwrightDisableDevShmUsage: true,
    xometryStorageStatePath: null,
    xometryStorageStateJson: null,
    xometryUserDataDir: null,
    xometryBrowserChannel: null,
    xometryProfileLockWaitMs: 0,
    openAiApiKey: null,
    anthropicApiKey: null,
    openRouterApiKey: null,
    workerBuildVersion: "dev-local",
    drawingExtractionModel: "gpt-5.4",
    titleBlockApprovalEnabled: false,
    drawingExtractionEnableModelFallback: false,
    drawingExtractionDebugAllowedModels: ["gpt-5.4"],
    ...overrides,
  };
}

function makeInput(overrides: Partial<VendorQuoteAdapterInput> = {}): VendorQuoteAdapterInput {
  return {
    organizationId: "org-1",
    quoteRunId: "run-1",
    requestedQuantity: 10,
    part: {
      id: "part-1",
      job_id: "job-1",
      organization_id: "org-1",
      name: "Bracket",
      normalized_key: "bracket",
      cad_file_id: null,
      drawing_file_id: null,
      quantity: 10,
    },
    cadFile: null,
    drawingFile: null,
    stagedCadFile: null,
    stagedDrawingFile: null,
    requirement: {
      id: "req-1",
      part_id: "part-1",
      description: "Bracket",
      part_number: "1093-00001",
      revision: "A",
      material: "6061",
      finish: null,
      tightest_tolerance_inch: 0.005,
      quantity: 10,
      quote_quantities: [10],
      requested_by_date: null,
      applicable_vendors: ["xometry"],
    },
    ...overrides,
  };
}

describe("live-mode adapter guards", () => {
  it("throws login_required for Fictiv in live mode when session state is missing", async () => {
    const adapter = new FictivAdapter("fictiv", makeConfig({ workerMode: "live" }));
    const stagedCadFile = {
      originalName: "part.step",
      localPath: path.resolve(".tmp/part.step"),
      storageBucket: "job-files",
      storagePath: "cad/part.step",
      trustedContentSha256: "e".repeat(64),
    };
    const input = makeInput({ stagedCadFile });

    // OVD-673: the production dispatch authorization is checked first.
    await expect(adapter.quote(input)).rejects.toMatchObject({
      name: "VendorAutomationError",
      payload: { reason: "dispatch_authorization_missing" },
    });

    await expect(
      adapter.quote({
        ...input,
        providerDispatchAuthorization: fictivDispatchAuthorization(fictivDispatchEnvelope({
          cadSha256: stagedCadFile.trustedContentSha256,
          requestedQuantity: input.requestedQuantity,
        })),
      }),
    ).rejects.toMatchObject({
      name: "VendorAutomationError",
      code: "login_required",
    });
  });

  it("throws not_implemented for Protolabs in live mode", async () => {
    const adapter = new ProtolabsAdapter("protolabs", makeConfig({ workerMode: "live" }));

    await expect(adapter.quote(makeInput())).rejects.toMatchObject({
      name: "VendorAutomationError",
      code: "not_implemented",
    });
  });

  it("stops SendCutSend production dispatch before provider interaction", async () => {
    const adapter = new SendCutSendAdapter("sendcutsend", makeConfig({ workerMode: "live" }));

    await expect(adapter.quote(makeInput())).resolves.toMatchObject({
      status: "manual_vendor_followup",
      offers: [],
      rawPayload: {
        executionContext: "production_dispatch",
        detectedFlow: "provider_neutral_authorization_unavailable",
        providerInteractionAttempted: false,
        disclosureAttempted: false,
        orderAttempted: false,
      },
    });
  });

  it("throws login_required for every hidden live vendor candidate when session state is missing", async () => {
    const hiddenVendors = EXTENDED_VENDOR_WORKFLOWS.map((workflow) => workflow.vendor);
    const registry = buildAdapterRegistry(
      makeConfig({
        workerMode: "live",
        workerLiveAdapters: hiddenVendors,
      }),
    );

    for (const vendor of hiddenVendors.filter((candidate) => candidate !== "fabworks")) {
      const adapter = registry[vendor];
      expect(adapter).toBeDefined();
      if (!adapter) {
        throw new Error(`${vendor} adapter was not registered`);
      }

      if (vendor === "oshcut") {
        // An eligible package still requires dispatch authorization before session access.
        await expect(adapter.quote(makeInput({
          stagedCadFile: {
            originalName: "part.step", localPath: path.resolve(".tmp/part.step"),
            storageBucket: "job-files", storagePath: "cad/part.step",
          },
          requirement: {
            ...makeInput().requirement, material: "Aluminum 6061-T6",
            spec_snapshot: { process: "Laser Cutting", geometryFamily: "flat_sheet", sheetThicknessInch: 0.25 },
          },
        }))).rejects.toMatchObject({ payload: {
          reason: "dispatch_authorization_missing", terminalState: "unsupported",
          providerInteractionAttempted: false, providerMutationPossible: false,
        } });
        continue;
      }

      if (vendor === "quickparts" || vendor === "weerg") {
        // OVD-674/OVD-675: the production branch refuses before any session read
        // or launch when no generic provider-dispatch authorization was handed over.
        await expect(
          adapter.quote(
            makeInput({
              stagedCadFile: {
                originalName: "part.step",
                localPath: path.resolve(".tmp/part.step"),
                storageBucket: "job-files",
                storagePath: "cad/part.step",
              },
            }),
          ),
        ).rejects.toMatchObject({
          name: "VendorAutomationError",
          payload: {
            reason: "dispatch_authorization_missing",
            terminalState: "unsupported",
            providerInteractionAttempted: false,
          },
        });
        continue;
      }

      await expect(
        adapter.quote(
          makeInput({
            stagedCadFile: {
              originalName: "part.step",
              localPath: path.resolve(".tmp/part.step"),
              storageBucket: "job-files",
              storagePath: "cad/part.step",
            },
          }),
        ),
      ).rejects.toMatchObject({
        name: "VendorAutomationError",
        code: "login_required",
      });
    }

    const fabworksResult = await registry.fabworks?.quote(makeInput());
    expect(fabworksResult).toMatchObject({
      status: "manual_vendor_followup",
      rawPayload: {
        fabworksState: "unavailable",
      },
    });
  });
});

describe("buildAdapterRegistry", () => {
  it("filters registry in live mode based on WORKER_LIVE_ADAPTERS", () => {
    const registry = buildAdapterRegistry(
      makeConfig({
        workerMode: "live",
        workerLiveAdapters: ["xometry", "fictiv"],
      }),
    );

    expect(sortAlphabetically(Object.keys(registry))).toEqual(["fictiv", "xometry"]);
  });

  it("allows an empty live rollout set (no enabled live adapters)", () => {
    const registry = buildAdapterRegistry(
      makeConfig({
        workerMode: "live",
        workerLiveAdapters: [],
      }),
    );

    expect(Object.keys(registry)).toEqual([]);
  });

  it("keeps all adapters available in simulate mode", () => {
    const registry = buildAdapterRegistry(
      makeConfig({
        workerMode: "simulate",
        workerLiveAdapters: [],
      }),
    );

    expect(sortAlphabetically(Object.keys(registry))).toEqual([
      "fabworks",
      "fictiv",
      "geomiq",
      "oshcut",
      "ponoko",
      "protolabs",
      "protolabsnetwork",
      "quickparts",
      "rapiddirect",
      "rmfg",
      "sendcutsend",
      "weerg",
      "xometry",
    ]);
    expect(registry.emachineshop).toBeUndefined();
  });
});
