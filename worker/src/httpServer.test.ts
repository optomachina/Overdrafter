// @vitest-environment node

import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWorkerRuntimeState, recordRuntimeEvent, startHealthServer, supabaseProjectRef } from "./httpServer";
import type { WorkerConfig } from "./types";

const workerConfig: WorkerConfig = {
  supabaseUrl: "https://example.supabase.co",
  supabaseServiceRoleKey: "service-role-key",
  workerMode: "simulate",
  workerLiveAdapters: [],
  vendorStorageStateDir: null,
  vendorStorageStatePaths: {},
  vendorStorageStateJson: {},
  workerName: "worker-debug-test",
  pollIntervalMs: 1000,
  pricingModelEnabled: false,
  pricingModelMinConfidence: 0.7,
  httpHost: "127.0.0.1",
  httpPort: 0,
  workerTempDir: "/tmp/overdrafter-worker-test",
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
  xometryBrowserEngine: "patchright",
  xometryProfileLockWaitMs: 0,
  xometrySessionFreshnessWarnDays: 7,
  fictivStorageStatePath: null,
  fictivStorageStateJson: null,
  openAiApiKey: null,
  anthropicApiKey: null,
  openRouterApiKey: null,
  workerBuildVersion: "build-test",
  drawingExtractionModel: "gpt-5.4",
  titleBlockApprovalEnabled: false,
  drawingExtractionEnableModelFallback: false,
  drawingExtractionDebugAllowedModels: ["gpt-5.4", "gpt-5.4-mini"],
};

const servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe("supabaseProjectRef", () => {
  it("derives only the hosted project ref from the Supabase URL", () => {
    expect(supabaseProjectRef("https://ldmambwtksfvqdufhaam.supabase.co")).toBe("ldmambwtksfvqdufhaam");
    expect(supabaseProjectRef("https://example.supabase.co")).toBeNull();
    expect(supabaseProjectRef("not a url")).toBeNull();
  });
});

describe("startHealthServer", () => {
  it("reports the staging Supabase project ref on /health", async () => {
    const server = await startHealthServer(
      { ...workerConfig, supabaseUrl: "https://ldmambwtksfvqdufhaam.supabase.co" },
      createWorkerRuntimeState(),
    );
    servers.push(server);

    const payload = await (await fetch(`${server.url}/health`)).json();

    expect(payload.supabaseProjectRef).toBe("ldmambwtksfvqdufhaam");
    expect(JSON.stringify(payload)).not.toContain(workerConfig.supabaseServiceRoleKey);
  });

  it("sanitizes raw reaper-style errors before exposing health events", async () => {
    const runtimeState = createWorkerRuntimeState();
    const rawError = {
      name: "PostgrestError",
      message: "Dead-task reaper failed.",
      details: "storage-secret",
      hint: "session-secret",
      stack: "database-stack-secret",
    };

    recordRuntimeEvent(runtimeState, {
      level: "error",
      source: "worker.reaper",
      message: "Dead-task reaper failed.",
      error: rawError,
    });

    const server = await startHealthServer(workerConfig, runtimeState);
    servers.push(server);

    const response = await fetch(`${server.url}/healthz`);
    const payload = await response.json();
    const serializedPayload = JSON.stringify(payload);

    expect(response.status).toBe(200);
    expect(payload.recentEvents).toEqual([
      expect.objectContaining({
        error: {
          name: "PostgrestError",
          message: "Dead-task reaper failed.",
          stack: null,
          code: null,
          details: null,
          hint: null,
        },
      }),
    ]);
    expect(serializedPayload).not.toContain("storage-secret");
    expect(serializedPayload).not.toContain("session-secret");
    expect(serializedPayload).not.toContain("database-stack-secret");
    expect(serializedPayload).not.toContain("[object Object]");
  });

  it("exposes recent runtime events for troubleshooting", async () => {
    const runtimeState = createWorkerRuntimeState();
    runtimeState.status = "running";
    runtimeState.lastLoopAt = new Date("2026-03-06T12:00:00.000Z").toISOString();

    recordRuntimeEvent(runtimeState, {
      level: "info",
      source: "worker.task.start",
      message: "Starting run_vendor_quote task-1.",
      context: {
        taskId: "task-1",
        taskType: "run_vendor_quote",
      },
    });
    recordRuntimeEvent(runtimeState, {
      level: "error",
      source: "worker.task.failure",
      message: "Failed run_vendor_quote task-1: boom",
      context: {
        taskId: "task-1",
      },
      error: new Error("boom"),
    });

    const server = await startHealthServer(workerConfig, runtimeState);
    servers.push(server);

    const healthResponse = await fetch(`${server.url}/healthz`);
    const healthPayload = await healthResponse.json();
    expect(healthResponse.status).toBe(200);
    expect(healthPayload).toMatchObject({
      workerName: "worker-debug-test",
      workerBuildVersion: "build-test",
      drawingExtractionModel: "gpt-5.4",
      drawingExtractionDebugAllowedModels: ["gpt-5.4", "gpt-5.4-mini"],
      status: "running",
      ready: true,
      readinessIssues: [],
      eventCounts: {
        info: 1,
        warn: 0,
        error: 1,
      },
    });
    expect(healthPayload.recentEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "worker.task.failure",
          message: "Failed run_vendor_quote task-1: boom",
        }),
      ]),
    );

    const cloudRunHealthResponse = await fetch(`${server.url}/health`);
    const cloudRunHealthPayload = await cloudRunHealthResponse.json();
    expect(cloudRunHealthResponse.status).toBe(200);
    expect(cloudRunHealthPayload).toEqual(healthPayload);

    const debugResponse = await fetch(`${server.url}/debug/events`);
    const debugPayload = await debugResponse.json();
    expect(debugResponse.status).toBe(200);
    expect(debugPayload).toMatchObject({
      workerName: "worker-debug-test",
      eventCounts: {
        info: 1,
        warn: 0,
        error: 1,
      },
      events: [
        {
          source: "worker.task.failure",
          error: {
            message: "boom",
            name: "Error",
          },
        },
        {
          source: "worker.task.start",
          context: {
            taskId: "task-1",
          },
        },
      ],
    });
  });

  it("denies debug routes when the worker is running in live mode", async () => {
    const runtimeState = createWorkerRuntimeState();
    runtimeState.status = "running";

    const server = await startHealthServer(
      {
        ...workerConfig,
        workerMode: "live",
      },
      runtimeState,
      {
        previewExtraction: async () => ({
          accepted: true,
        }),
      },
    );
    servers.push(server);

    const previewResponse = await fetch(`${server.url}/debug/extraction/preview`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        partId: "part-1",
        modelId: "gpt-5.4",
      }),
    });
    const previewPayload = await previewResponse.json();

    expect(previewResponse.status).toBe(403);
    expect(previewPayload).toEqual({
      error: "debug_route_disabled",
      message: "Worker debug endpoints are disabled when WORKER_MODE=live.",
    });
  });

  it("allows debug extraction preview from a loopback client in non-live mode", async () => {
    const runtimeState = createWorkerRuntimeState();
    runtimeState.status = "running";

    const previewExtraction = vi.fn(async () => ({
      accepted: true,
      partId: "part-1",
      modelId: "gpt-5.4-mini",
    }));

    const server = await startHealthServer(workerConfig, runtimeState, {
      previewExtraction,
    });
    servers.push(server);

    const previewResponse = await fetch(`${server.url}/debug/extraction/preview`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        partId: "part-1",
        modelId: "gpt-5.4-mini",
      }),
    });
    const previewPayload = await previewResponse.json();

    expect(previewResponse.status).toBe(200);
    expect(previewPayload).toEqual({
      accepted: true,
      partId: "part-1",
      modelId: "gpt-5.4-mini",
    });
    expect(previewExtraction).toHaveBeenCalledWith({
      partId: "part-1",
      modelId: "gpt-5.4-mini",
    });
  });

  describe("POST /drain", () => {
    it("returns the drain result, and 503 when the worker is not ready", async () => {
      const results = [
        { mode: "drain" as const, outcome: "idle" as const, processed: 2 },
        { mode: "drain" as const, outcome: "not_ready" as const, processed: 0 },
      ];
      let calls = 0;
      const server = await startHealthServer(workerConfig, createWorkerRuntimeState(), {
        drain: async () => results[calls++]!,
      });
      servers.push(server);

      const drained = await fetch(`${server.url}/drain`, { method: "POST" });
      expect(drained.status).toBe(200);
      expect(await drained.json()).toEqual({ mode: "drain", outcome: "idle", processed: 2 });

      const notReady = await fetch(`${server.url}/drain`, { method: "POST" });
      expect(notReady.status).toBe(503);
      expect(calls).toBe(2);
    });

    it("rejects GET and reports a missing drain handler as not found", async () => {
      let calls = 0;
      const withHandler = await startHealthServer(workerConfig, createWorkerRuntimeState(), {
        drain: async () => {
          calls += 1;
          return { mode: "loop", outcome: "loop", processed: 0 };
        },
      });
      servers.push(withHandler);
      expect((await fetch(`${withHandler.url}/drain`)).status).toBe(404);
      expect(calls).toBe(0);

      const withoutHandler = await startHealthServer(workerConfig, createWorkerRuntimeState());
      servers.push(withoutHandler);
      expect((await fetch(`${withoutHandler.url}/drain`, { method: "POST" })).status).toBe(404);
    });

    it("reports a failed drain as 500 without crashing the server", async () => {
      const server = await startHealthServer(workerConfig, createWorkerRuntimeState(), {
        drain: async () => {
          throw new Error("claim rpc failed");
        },
      });
      servers.push(server);

      const response = await fetch(`${server.url}/drain`, { method: "POST" });
      expect(response.status).toBe(500);
      expect((await response.json()).error).toBe("drain_failed");
      expect((await fetch(`${server.url}/health`)).status).toBe(200);
    });
  });

  it("reports the same readiness failures on /ready and /readyz", async () => {
    const runtimeState = createWorkerRuntimeState();
    runtimeState.status = "running";
    runtimeState.readinessIssues = [
      "Xometry storage state file was not found at /tmp/missing.json.",
    ];

    const server = await startHealthServer(workerConfig, runtimeState);
    servers.push(server);

    const cloudRunReadyResponse = await fetch(`${server.url}/ready`);
    const cloudRunReadyPayload = await cloudRunReadyResponse.json();
    const legacyReadyResponse = await fetch(`${server.url}/readyz`);
    const legacyReadyPayload = await legacyReadyResponse.json();

    expect(cloudRunReadyResponse.status).toBe(503);
    expect(legacyReadyResponse.status).toBe(503);
    expect(cloudRunReadyPayload).toEqual(legacyReadyPayload);
    expect(cloudRunReadyPayload).toMatchObject({
      ready: false,
      readinessIssues: [
        "Xometry storage state file was not found at /tmp/missing.json.",
      ],
      status: "running",
    });
  });

  describe("xometry session freshness", () => {
    const tempDirs: string[] = [];

    afterEach(async () => {
      await Promise.all(
        tempDirs.splice(0).map((dir) =>
          fs.rm(dir, { recursive: true, force: true }),
        ),
      );
    });

    async function makeTempDir(prefix: string) {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
      tempDirs.push(dir);
      return dir;
    }

    it("returns null session ages when neither storage state nor user data dir is configured", async () => {
      const runtimeState = createWorkerRuntimeState();
      runtimeState.status = "running";

      const server = await startHealthServer(workerConfig, runtimeState);
      servers.push(server);

      const response = await fetch(`${server.url}/health`);
      const payload = await response.json();

      expect(response.status).toBe(200);
      expect(payload).toMatchObject({
        xometry_session_age_days: null,
        fictiv_session_age_days: null,
      });
    });

    it("computes session age from a known mtime when XOMETRY_STORAGE_STATE_PATH is set", async () => {
      const dir = await makeTempDir("ovd-195-storage-");
      const storagePath = path.join(dir, "xometry-storage-state.json");
      await fs.writeFile(storagePath, "{}", "utf8");

      const fourDaysAgo = Date.now() - 4 * 24 * 60 * 60 * 1000;
      await fs.utimes(storagePath, fourDaysAgo / 1000, fourDaysAgo / 1000);

      const runtimeState = createWorkerRuntimeState();
      runtimeState.status = "running";

      const server = await startHealthServer(
        { ...workerConfig, xometryStorageStatePath: storagePath },
        runtimeState,
      );
      servers.push(server);

      const response = await fetch(`${server.url}/health`);
      const payload = (await response.json()) as { xometry_session_age_days: number };

      expect(response.status).toBe(200);
      expect(payload.xometry_session_age_days).toBeGreaterThanOrEqual(3.99);
      expect(payload.xometry_session_age_days).toBeLessThan(4.01);
    });

    it("returns null without crashing when the configured storage state path is missing", async () => {
      const dir = await makeTempDir("ovd-195-missing-");
      const missingPath = path.join(dir, "does-not-exist.json");

      const runtimeState = createWorkerRuntimeState();
      runtimeState.status = "running";

      const server = await startHealthServer(
        { ...workerConfig, xometryStorageStatePath: missingPath },
        runtimeState,
      );
      servers.push(server);

      const response = await fetch(`${server.url}/health`);
      const payload = await response.json();

      expect(response.status).toBe(200);
      expect(payload).toMatchObject({
        xometry_session_age_days: null,
        fictiv_session_age_days: null,
      });
    });

    it("falls back to the persistent profile cookies file when XOMETRY_USER_DATA_DIR is set", async () => {
      const dir = await makeTempDir("ovd-195-profile-");
      const cookiesPath = path.join(dir, "Default", "Cookies");
      await fs.mkdir(path.dirname(cookiesPath), { recursive: true });
      await fs.writeFile(cookiesPath, "", "utf8");

      const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60 * 1000;
      await fs.utimes(cookiesPath, twoDaysAgo / 1000, twoDaysAgo / 1000);

      const runtimeState = createWorkerRuntimeState();
      runtimeState.status = "running";

      const server = await startHealthServer(
        { ...workerConfig, xometryUserDataDir: dir },
        runtimeState,
      );
      servers.push(server);

      const response = await fetch(`${server.url}/health`);
      const payload = (await response.json()) as { xometry_session_age_days: number };

      expect(response.status).toBe(200);
      expect(payload.xometry_session_age_days).toBeGreaterThanOrEqual(1.99);
      expect(payload.xometry_session_age_days).toBeLessThan(2.01);
    });
  });
});
