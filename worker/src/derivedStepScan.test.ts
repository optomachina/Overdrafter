// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it, vi } from "vitest";
import { MAX_SETTLED_KEYS, sweepDerivedStepScans } from "./derivedStepScan.js";
import type { JobFileRecord, StagedFile } from "./types.js";

const tempDir = mkdtempSync(path.join(tmpdir(), "derived-step-scan-"));
afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

const HASH = "d".repeat(64);
const JOB = "00000000-0000-4000-8000-0000000000a1";
const FILE = "00000000-0000-4000-8000-0000000000b1";
const PART = "00000000-0000-4000-8000-0000000000c1";
const PART_2 = "00000000-0000-4000-8000-0000000000c2";

const CLEAN_HEADER = [
  "ISO-10303-21;",
  "HEADER;",
  "FILE_DESCRIPTION(('SolidWorks Model'),'2;1');",
  "FILE_NAME('bracket.step','2026-12-01T00:00:00',(''),(''),'SW','SolidWorks','');",
  "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
  "ENDSEC;",
  "DATA;",
].join("\n");
const MARKED_HEADER = CLEAN_HEADER.replace("SolidWorks Model", "ITAR CONTROLLED - USML CATEGORY IV");

type Rpc = (name: string, args: Record<string, unknown>) => { data: unknown; error: unknown };

function fixture(options: {
  pending?: Array<{ job_file_id: string; job_id: string; part_id: string }>;
  listError?: unknown;
  rpc?: Rpc;
  fileName?: string;
}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const file = {
    id: FILE,
    job_id: JOB,
    storage_bucket: "job-files",
    storage_path: "derived/x/bracket.step",
    original_name: options.fileName ?? "bracket.step",
    content_sha256: HASH,
    trusted_content_sha256: null,
    file_kind: "cad",
  };
  const supabase = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (name === "native_conversion_pending_step_scans") {
        return options.listError
          ? { data: null, error: options.listError }
          : { data: options.pending ?? [{ job_file_id: FILE, job_id: JOB, part_id: PART }], error: null };
      }
      if (name === "api_record_export_control_clean_scan") return { data: "scan-id", error: null };
      if (name === "api_record_export_control_marking_hits") {
        return { data: { blockId: "block-id", resolved: false }, error: null };
      }
      return options.rpc?.(name, args) ?? { data: null, error: null };
    }),
    from: vi.fn(() => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: file, error: null }) }) }),
    })),
  } as unknown as SupabaseClient;
  return { supabase, calls, file };
}

const staged = (hash = HASH): StagedFile => ({
  originalName: "bracket.step",
  localPath: path.join(tempDir, "bracket.step"),
  storageBucket: "job-files",
  storagePath: "derived/x/bracket.step",
  trustedContentSha256: hash,
});

const names = (calls: Array<{ name: string }>) => calls.map((call) => call.name);

describe("sweepDerivedStepScans", () => {
  const config = { workerTempDir: tempDir };

  it("scans a derived STEP header and records a clean scan through the existing recorder", async () => {
    const { supabase, calls } = fixture({});
    const stage = vi.fn(async (_s: SupabaseClient, _f: JobFileRecord | null) => staged());
    const summary = await sweepDerivedStepScans(supabase, config, {
      stage,
      readPrefix: async () => new TextEncoder().encode(CLEAN_HEADER),
      settled: new Set(),
      failures: new Map(),
    });
    expect(summary).toMatchObject({ listed: 1, clean: 1, blocked: 0, incomplete: 0, failed: 0 });
    expect(stage).toHaveBeenCalledOnce();
    const recorded = calls.find((call) => call.name === "api_record_export_control_clean_scan");
    expect(recorded?.args).toEqual({
      p_job_id: JOB,
      p_part_id: PART,
      p_job_file_id: FILE,
      p_source: "step_header",
      p_content_sha256: HASH,
    });
  });

  it("scans each file once even when several parts quote through it", async () => {
    const { supabase, calls } = fixture({
      pending: [
        { job_file_id: FILE, job_id: JOB, part_id: PART },
        { job_file_id: FILE, job_id: JOB, part_id: PART_2 },
      ],
    });
    const stage = vi.fn(async () => staged());
    const summary = await sweepDerivedStepScans(supabase, config, {
      stage,
      readPrefix: async () => new TextEncoder().encode(CLEAN_HEADER),
      settled: new Set(),
      failures: new Map(),
    });
    expect(summary.clean).toBe(1);
    expect(stage).toHaveBeenCalledOnce();
    expect(names(calls).filter((name) => name === "api_record_export_control_clean_scan")).toHaveLength(1);
  });

  it("records a block, never a clean scan, when the header carries a marking, and does not rescan the same bytes", async () => {
    const { supabase, calls } = fixture({});
    const settled = new Set<string>();
    const deps = {
      stage: vi.fn(async () => staged()),
      readPrefix: async () => new TextEncoder().encode(MARKED_HEADER),
      settled,
      failures: new Map(),
    };
    const first = await sweepDerivedStepScans(supabase, config, deps);
    expect(first).toMatchObject({ blocked: 1, clean: 0, failed: 0 });
    expect(names(calls)).toContain("api_record_export_control_marking_hits");
    expect(names(calls)).not.toContain("api_record_export_control_clean_scan");

    const second = await sweepDerivedStepScans(supabase, config, deps);
    expect(second).toMatchObject({ skipped: 1, blocked: 0 });
    expect(deps.stage).toHaveBeenCalledOnce();
  });

  it("records nothing clean when the header is not fully inside the scanned prefix", async () => {
    const { supabase, calls } = fixture({});
    const summary = await sweepDerivedStepScans(supabase, config, {
      stage: async () => staged(),
      readPrefix: async () => new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('x'"),
      settled: new Set(),
      failures: new Map(),
    });
    expect(summary).toMatchObject({ incomplete: 1, clean: 0 });
    expect(names(calls)).not.toContain("api_record_export_control_clean_scan");
  });

  it("fails closed and settles a hash conflict so it cannot starve the queue", async () => {
    const { supabase, calls } = fixture({});
    const onError = vi.fn();
    const settled = new Set<string>();
    const summary = await sweepDerivedStepScans(supabase, config, {
      stage: async () => {
        throw new Error("Trusted file hash conflicts with previously verified content.");
      },
      readPrefix: async () => new TextEncoder().encode(CLEAN_HEADER),
      onError,
      settled,
      failures: new Map(),
    });
    expect(summary).toMatchObject({ failed: 1, clean: 0 });
    expect(onError).toHaveBeenCalledOnce();
    expect(names(calls)).not.toContain("api_record_export_control_clean_scan");
    expect(settled.has(`${FILE}:${HASH}`)).toBe(true);
  });

  it("backs off a transient failure instead of retrying every sweep", async () => {
    const { supabase } = fixture({});
    const failures = new Map<string, { attempts: number; retryAt: number }>();
    const stage = vi.fn(async () => {
      throw new Error("storage unavailable");
    });
    const run = (at: number) =>
      sweepDerivedStepScans(supabase, config, { stage, settled: new Set(), failures, now: () => at, onError: vi.fn() });
    expect(await run(0)).toMatchObject({ failed: 1 });
    expect(await run(30_000)).toMatchObject({ failed: 0, skipped: 1 });
    expect(stage).toHaveBeenCalledTimes(1);
    expect(await run(60_000)).toMatchObject({ failed: 1 });
    expect(stage).toHaveBeenCalledTimes(2);
    expect(failures.get(`${FILE}:${HASH}`)?.retryAt).toBe(60_000 + 120_000);
  });

  it("fails closed and retries next sweep when the clean scan cannot be recorded", async () => {
    const { supabase } = fixture({});
    (supabase.rpc as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (name: string) => {
      if (name === "native_conversion_pending_step_scans") {
        return { data: [{ job_file_id: FILE, job_id: JOB, part_id: PART }], error: null };
      }
      return { data: null, error: { message: "export_content_hash_mismatch" } };
    });
    const settled = new Set<string>();
    const summary = await sweepDerivedStepScans(supabase, config, {
      stage: async () => staged("e".repeat(64)),
      readPrefix: async () => new TextEncoder().encode(CLEAN_HEADER),
      onError: vi.fn(),
      settled,
      failures: new Map(),
    });
    expect(summary).toMatchObject({ failed: 1, clean: 0 });
    expect(settled.size).toBe(0);
  });

  it("sends settled keys to the listing and keeps the settled set bounded", async () => {
    const { supabase, calls } = fixture({});
    const settled = new Set<string>(Array.from({ length: MAX_SETTLED_KEYS }, (_, index) => `old-${index}:${HASH}`));
    await sweepDerivedStepScans(supabase, config, {
      stage: async () => staged(),
      readPrefix: async () => new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('x'"),
      settled,
      failures: new Map(),
    });
    const listed = calls.find((call) => call.name === "native_conversion_pending_step_scans");
    expect(listed?.args.p_settled).toHaveLength(MAX_SETTLED_KEYS);
    expect(settled.size).toBe(MAX_SETTLED_KEYS);
    expect(settled.has(`${FILE}:${HASH}`)).toBe(true);
    expect(settled.has(`old-0:${HASH}`)).toBe(false);
  });

  it("does nothing when no derived STEP is waiting", async () => {
    const { supabase } = fixture({ pending: [] });
    const stage = vi.fn();
    const summary = await sweepDerivedStepScans(supabase, config, { stage, settled: new Set() });
    expect(summary.listed).toBe(0);
    expect(stage).not.toHaveBeenCalled();
  });

  it("throws when the pending list cannot be read, so the caller logs the sweep failure", async () => {
    const { supabase } = fixture({ listError: new Error("rpc down") });
    await expect(sweepDerivedStepScans(supabase, config, { settled: new Set() })).rejects.toThrow("rpc down");
  });

  it("never scans a file that is not named .step or .stp", async () => {
    const { supabase, calls } = fixture({ fileName: "bracket.sldprt" });
    const summary = await sweepDerivedStepScans(supabase, config, {
      stage: async () => staged(),
      readPrefix: async () => new TextEncoder().encode(CLEAN_HEADER),
      settled: new Set(),
      failures: new Map(),
    });
    expect(summary.clean).toBe(0);
    expect(names(calls)).not.toContain("api_record_export_control_clean_scan");
  });
});
