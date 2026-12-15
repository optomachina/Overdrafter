import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RpcTimeoutError } from "./shared/rpc";
import { CadPackageNotStoredError, createJobsFromUploadFiles, retryCadPackageImport } from "./uploads-api";
import { requestCadPackageImport } from "./cad-imports-api";
import { registerExportControlDeclarationPrompter } from "../export-control";
import { classifyComposerFiles } from "../cad-package-import";
import {
  clearUploadBatch,
  getUploadBatchSnapshot,
  resetUploadBatchStoreForTests,
} from "@/features/quotes/upload-batch-store";
import {
  readUploadResume,
  resetUploadResumeStoreForTests,
  unfinishedUploadNames,
} from "@/features/quotes/upload-resume-store";

const { rpcMock, storageUpload, tableRows, tableErrors, fromMock, filters } = vi.hoisted(() => {
  const tableRows: Record<string, unknown[]> = {};
  const tableErrors: Record<string, unknown> = {};
  const filters: Array<[string, string, unknown]> = [];
  // A chainable read that resolves to the rows staged for the table, or to its staged error.
  const fromMock = (table: string) => {
    const rows = () => tableRows[table] ?? [];
    const result = () => (tableErrors[table] ? { data: null, error: tableErrors[table] } : { data: rows(), error: null });
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters.push([table, column, value]); return query; },
      in: (column: string, values: unknown) => { filters.push([table, column, values]); return query; },
      is: (column: string, value: unknown) => { filters.push([table, column, value]); return query; },
      order: () => query,
      limit: () => query,
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve(result()).then(resolve, reject),
    };
    return query;
  };
  return { rpcMock: vi.fn(), storageUpload: vi.fn(), tableRows, tableErrors, fromMock, filters };
});

const authMock = vi.hoisted(() => ({
  getSession: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: rpcMock,
    from: fromMock,
    auth: {
      getSession: authMock.getSession,
      getUser: authMock.getUser,
    },
    storage: { from: () => ({ upload: storageUpload }) },
    functions: { invoke: vi.fn() },
  },
}));

const cleanDeclaration = {
  data: { declarationId: "declaration-1", uploadAllowed: true, reasonCode: null },
  error: null,
};

function stepFile(name: string, content = `solid ${name}`): File {
  const bytes = new TextEncoder().encode(content);
  return {
    name,
    size: bytes.byteLength,
    type: "model/step",
    lastModified: 0,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
}

function rpcCalls(name: string): Array<Record<string, unknown>> {
  return rpcMock.mock.calls
    .filter(([called]) => called === name)
    .map(([, args]) => (args ?? {}) as Record<string, unknown>);
}

describe("createJobsFromUploadFiles batch isolation", () => {
  let failUploadForJobId: string | null = null;
  let failPrepareForFileName: string | null = null;
  let failPrepareOccurrence: number | null = null;
  let prepareCountForFailName = 0;
  let failReconcileForJobId: string | null = null;
  let timeoutFinalizeForJobId: string | null = null;
  let rejectFinalizeForJobId: string | null = null;
  let holdSecondDraft: Promise<void> | null = null;
  let releaseSecondDraft: (() => void) | null = null;
  let failUpdateProject = false;
  let draftCount = 0;

  beforeEach(() => {
  authMock.getSession.mockResolvedValue({ data: { session: { user: { id: "user-1" } } } });
  authMock.getUser.mockResolvedValue({ data: { user: { id: "user-1", user_metadata: {} } }, error: null });

    resetUploadBatchStoreForTests();
    resetUploadResumeStoreForTests();
    filters.length = 0;
    for (const table of Object.keys(tableRows)) {
      delete tableRows[table];
    }
    for (const table of Object.keys(tableErrors)) {
      delete tableErrors[table];
    }
    failUpdateProject = false;
    failUploadForJobId = null;
    failPrepareForFileName = null;
    failPrepareOccurrence = null;
    prepareCountForFailName = 0;
    failReconcileForJobId = null;
    timeoutFinalizeForJobId = null;
    rejectFinalizeForJobId = null;
    holdSecondDraft = null;
    releaseSecondDraft = null;
    draftCount = 0;
    storageUpload.mockResolvedValue({ error: null });
    rpcMock.mockImplementation(async (name: string, args?: Record<string, unknown>) => {
      if (name === "api_update_project" && failUpdateProject) {
        return { data: null, error: { message: "update_rejected", code: "P0001" } };
      }
      if (name === "api_create_project" || name === "api_update_project" || name === "api_archive_job") {
        return { data: name === "api_create_project" ? "project-1" : args?.p_project_id ?? args?.p_job_id ?? "ok", error: null };
      }
      if (name === "api_create_client_draft") {
        draftCount += 1;
        const count = draftCount;
        if (count === 2 && holdSecondDraft) {
          await holdSecondDraft;
        }
        return { data: `job-${count}`, error: null };
      }
      if (name === "api_declare_job_export_status") {
        return cleanDeclaration;
      }
      if (name === "api_prepare_job_file_upload") {
        const nameMatches = args?.p_original_name === failPrepareForFileName;
        if (nameMatches) prepareCountForFailName += 1;
        const failsByName = nameMatches
          && (failPrepareOccurrence === null || prepareCountForFailName === failPrepareOccurrence);
        if (args?.p_job_id === failUploadForJobId || failsByName) {
          return { data: null, error: { message: "synthetic_mid_batch_failure", code: "P0001" } };
        }
        return {
          data: { status: "upload_required", storageBucket: "job-files", storagePath: "p" },
          error: null,
        };
      }
      if (name === "api_finalize_job_file_upload") {
        if (args?.p_job_id === timeoutFinalizeForJobId) {
          throw new RpcTimeoutError("api_finalize_job_file_upload", 30_000);
        }
        if (args?.p_job_id === rejectFinalizeForJobId) {
          return { data: null, error: { message: "finalize_rejected", code: "P0001" } };
        }
        return { data: "file-1", error: null };
      }
      if (name === "cad_import_request") return { data: "import-1", error: null };
      if (name === "api_reconcile_job_parts") {
        if (args?.p_job_id === failReconcileForJobId) {
          return { data: null, error: { message: "reconcile_unavailable", code: "P0001" } };
        }
        return { data: {}, error: null };
      }
      if (name === "api_request_extraction") {
        return { data: 1, error: null };
      }
      return { data: null, error: null };
    });
  });

  afterEach(() => {
    resetUploadBatchStoreForTests();
    resetUploadResumeStoreForTests();
  });

  it("keeps the stored job and retries the import without uploading again", async () => {
    const base = rpcMock.getMockImplementation()!;
    let calls = 0;
    rpcMock.mockImplementation(async (name: string, args?: Record<string, unknown>) => {
      if (name === "cad_import_request" && calls++ === 0) throw new RpcTimeoutError("cad_import_request", 30000);
      return base(name, args);
    });
    const result = await createJobsFromUploadFiles({
      files: [], cadPackages: [{ file: stepFile("assembly.zip"), kind: "packgo_zip" }],
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });
    expect(result.jobIds).toEqual(["job-1"]);
    expect(result.failed[0].retryImport).toEqual({ jobFileId: "file-1", kind: "packgo_zip" });
    await requestCadPackageImport(result.failed[0].retryImport!.jobFileId, result.failed[0].retryImport!.kind);
    expect(rpcCalls("cad_import_request")).toEqual([
      { p_job_file_id: "file-1", p_source_kind: "packgo_zip" },
      { p_job_file_id: "file-1", p_source_kind: "packgo_zip" },
    ]);
    expect(storageUpload).toHaveBeenCalledTimes(1);
  });

  it("recovers a committed finalize with a lost response without re-uploading", async () => {
    timeoutFinalizeForJobId = "job-1";
    const result = await createJobsFromUploadFiles({
      files: [], cadPackages: [{ file: stepFile("assembly.zip"), kind: "packgo_zip" }],
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });
    const retry = result.failed[0].retryImport;
    expect(retry).toMatchObject({ jobFileId: null, jobId: "job-1", fileName: "assembly.zip", kind: "packgo_zip" });
    if (!retry || !("jobId" in retry)) throw new Error("expected unresolved retry");
    expect(retry.contentSha256).toEqual(rpcCalls("api_finalize_job_file_upload")[0].p_content_sha256);
    // The finalize committed on the server; only its response was lost.
    tableRows.job_files = [{ id: "stored-file" }];
    await retryCadPackageImport(retry);
    expect(filters).toEqual(expect.arrayContaining([
      ["job_files", "job_id", "job-1"], ["job_files", "content_sha256", retry.contentSha256],
      ["job_files", "original_name", "assembly.zip"],
    ]));
    expect(rpcCalls("cad_import_request")).toEqual([{ p_job_file_id: "stored-file", p_source_kind: "packgo_zip" }]);
    expect(storageUpload).toHaveBeenCalledTimes(1);
    expect(rpcCalls("api_create_client_draft")).toHaveLength(1);
    expect(rpcCalls("api_archive_job")).toHaveLength(0);
  });

  describe("a timed-out finalize that never stored the package", () => {
    let unregister: (() => void) | null = null;
    afterEach(() => {
      unregister?.();
      unregister = null;
    });

    async function uncommittedRetry() {
      timeoutFinalizeForJobId = "job-1";
      const result = await createJobsFromUploadFiles({
        files: [], cadPackages: [{ file: stepFile("assembly.zip"), kind: "packgo_zip" }],
        exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
      });
      timeoutFinalizeForJobId = null;
      const retry = result.failed[0].retryImport;
      if (!retry || !("jobId" in retry)) throw new Error("expected unresolved retry");
      return retry;
    }

    it("says the file was not stored instead of failing the lookup forever", async () => {
      const retry = await uncommittedRetry();
      await expect(retryCadPackageImport(retry)).rejects.toBeInstanceOf(CadPackageNotStoredError);
      await expect(retryCadPackageImport(retry)).rejects.toThrow(
        "assembly.zip was not stored, so it could not be imported. Upload it again to finish the import.",
      );
      expect(storageUpload).toHaveBeenCalledTimes(1);
      expect(rpcCalls("cad_import_request")).toHaveLength(0);
    });

    it("uploads the retained file into the same draft and queues one import", async () => {
      unregister = registerExportControlDeclarationPrompter(async () => "not_controlled");
      const retry = await uncommittedRetry();
      await retryCadPackageImport(retry, { reupload: true });
      expect(rpcCalls("api_create_client_draft")).toHaveLength(1);
      expect(rpcCalls("api_declare_job_export_status").map((call) => call.p_job_id)).toEqual(["job-1", "job-1"]);
      expect(rpcCalls("api_finalize_job_file_upload").map((call) => [call.p_job_id, call.p_content_sha256]))
        .toEqual([["job-1", retry.contentSha256], ["job-1", retry.contentSha256]]);
      expect(storageUpload).toHaveBeenCalledTimes(2);
      expect(rpcCalls("cad_import_request")).toEqual([{ p_job_file_id: "file-1", p_source_kind: "packgo_zip" }]);
    });

    it("imports the late-committed row when prepare reports the file already attached", async () => {
      unregister = registerExportControlDeclarationPrompter(async () => "not_controlled");
      const retry = await uncommittedRetry();
      const base = rpcMock.getMockImplementation()!;
      rpcMock.mockImplementation(async (name: string, args?: Record<string, unknown>) => {
        if (name === "api_prepare_job_file_upload") {
          // The first finalize committed between the lookup and the re-upload.
          tableRows.job_files = [{ id: "late-file" }];
          return { data: { status: "duplicate_in_job" }, error: null };
        }
        return base(name, args);
      });
      await retryCadPackageImport(retry, { reupload: true });
      expect(storageUpload).toHaveBeenCalledTimes(1);
      expect(rpcCalls("api_create_client_draft")).toHaveLength(1);
      expect(rpcCalls("cad_import_request")).toEqual([{ p_job_file_id: "late-file", p_source_kind: "packgo_zip" }]);
    });

    it("keeps the export-control stop on the re-upload: a controlled answer stores and imports nothing", async () => {
      unregister = registerExportControlDeclarationPrompter(async () => "controlled");
      const retry = await uncommittedRetry();
      await expect(retryCadPackageImport(retry, { reupload: true })).rejects.toMatchObject({
        name: "ExportControlUploadBlockedError",
      });
      expect(rpcCalls("api_declare_job_export_status")).toHaveLength(1);
      expect(storageUpload).toHaveBeenCalledTimes(1);
      expect(rpcCalls("cad_import_request")).toHaveLength(0);
    });
  });

  it.each([
    ["packgo_zip", "assembly.zip"],
    ["step_assembly", "assembly.step"],
  ] as const)("uploads and queues one %s with the existing export declaration", async (kind, name) => {
    const result = await createJobsFromUploadFiles({
      files: [], cadPackages: [{ file: stepFile(name), kind }],
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });
    expect(result).toMatchObject({ jobIds: ["job-1"], failed: [] });
    expect(rpcCalls("api_declare_job_export_status")).toHaveLength(1);
    expect(rpcCalls("api_prepare_job_file_upload")).toMatchObject([{ p_original_name: name, p_file_kind: "cad", p_export_declaration_id: "declaration-1" }]);
    expect(rpcCalls("api_finalize_job_file_upload")).toMatchObject([{ p_export_declaration_id: "declaration-1" }]);
    expect(rpcCalls("cad_import_request")).toEqual([{ p_job_file_id: "file-1", p_source_kind: kind }]);
    expect(rpcCalls("api_request_extraction")).toHaveLength(0);
  });

  it.each(["home composer", "project composer"]) ("routes raw %s files through import and ordinary upload", async (entry) => {
    const raw = (name: string, content: string) => {
      const bytes = new TextEncoder().encode(content);
      return { ...stepFile(name), size: bytes.length, slice: (start: number, end: number) => ({
        text: async () => content.slice(start, end),
        arrayBuffer: async () => bytes.slice(start, end).buffer,
      }) } as unknown as File;
    };
    for (const [name, content, kind] of [
      ["assembly.zip", "PK\u0003\u0004zip", "packgo_zip"],
      ["assembly.step", "DATA;#1=PRODUCT();#2=PRODUCT();#3=NEXT_ASSEMBLY_USAGE_OCCURRENCE();ENDSEC;", "step_assembly"],
      ["part.step", "DATA;#1=PRODUCT();ENDSEC;", null],
    ] as const) {
      rpcMock.mockClear();
      const input = await classifyComposerFiles([raw(name, content)], true);
      await createJobsFromUploadFiles({ ...input, projectId: entry === "project composer" ? "project-1" : null,
        exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1" });
      expect(rpcCalls("cad_import_request")).toHaveLength(kind ? 1 : 0);
      if (kind) expect(rpcCalls("cad_import_request")[0]).toMatchObject({ p_source_kind: kind });
      expect(rpcCalls("api_declare_job_export_status")).toHaveLength(1);
    }
  });

  it("imports two identical package selections once, as when the composer submits before its digest finishes", async () => {
    // Distinct File objects with the same bytes: the composer stages both while its duplicate digest is pending.
    const raw = (name: string, content: string) => {
      const bytes = new TextEncoder().encode(content);
      return { ...stepFile(name), size: bytes.length, slice: (start: number, end: number) => ({
        text: async () => content.slice(start, end),
        arrayBuffer: async () => bytes.slice(start, end).buffer,
      }), arrayBuffer: async () => bytes.slice().buffer } as unknown as File;
    };
    const input = await classifyComposerFiles([raw("assembly.zip", "PK\u0003\u0004same"), raw("assembly.zip", "PK\u0003\u0004same")], true);
    expect(input.cadPackages).toHaveLength(2);
    const result = await createJobsFromUploadFiles({ ...input,
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1" });
    expect(result.jobIds).toEqual(["job-1"]);
    expect(rpcCalls("api_create_client_draft")).toHaveLength(1);
    expect(storageUpload).toHaveBeenCalledTimes(1);
    expect(rpcCalls("cad_import_request")).toEqual([{ p_job_file_id: "file-1", p_source_kind: "packgo_zip" }]);
    expect(result.warnings).toEqual(["assembly.zip has the same contents as assembly.zip and was imported once."]);
  });

  it("keeps two packages with the same name but different bytes", async () => {
    const zip = (content: string) => {
      const bytes = new TextEncoder().encode(content);
      return { ...stepFile("assembly.zip"), size: bytes.length, arrayBuffer: async () => bytes.slice().buffer } as unknown as File;
    };
    const result = await createJobsFromUploadFiles({ files: [],
      cadPackages: [{ file: zip("PK\u0003\u0004a"), kind: "packgo_zip" }, { file: zip("PK\u0003\u0004b"), kind: "packgo_zip" }],
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1" });
    expect(result.jobIds).toEqual(["job-1", "job-2"]);
    expect(rpcCalls("cad_import_request")).toHaveLength(2);
  });

  it("refuses an oversized raw composer package before any upload", async () => {
    const file = { ...stepFile("large.zip"), size: 250 * 1024 * 1024 + 1 };
    await expect(classifyComposerFiles([file], true)).rejects.toThrow("250 MiB");
    expect(rpcMock).not.toHaveBeenCalled();
    expect(storageUpload).not.toHaveBeenCalled();
  });

  it("refuses an oversized multi-product STEP before any upload", async () => {
    const content = "DATA;#1=PRODUCT();#2=PRODUCT();ENDSEC;";
    const file = { ...stepFile("large.step"), size: 250 * 1024 * 1024 + 1,
      slice: (start: number, end: number) => ({ text: async () => content.slice(start, end) }) } as unknown as File;
    await expect(classifyComposerFiles([file], true)).rejects.toThrow("250 MiB");
    expect(rpcMock).not.toHaveBeenCalled();
    expect(storageUpload).not.toHaveBeenCalled();
  });

  it("leaves raw files on the ordinary path when the flag is off", async () => {
    const file = stepFile("part.step");
    expect(await classifyComposerFiles([file], false)).toEqual({ files: [file], cadPackages: [] });
  });

  it("refuses an oversized package before any upload or queue", async () => {
    const file = { ...stepFile("large.zip"), size: 250 * 1024 * 1024 + 1 };
    await expect(createJobsFromUploadFiles({ files: [], cadPackages: [{ file, kind: "packgo_zip" }] })).rejects.toThrow("250 MiB");
    expect(rpcMock).not.toHaveBeenCalled();
    expect(storageUpload).not.toHaveBeenCalled();
  });

  it("blocks a controlled answer before creating or uploading a package", async () => {
    await expect(createJobsFromUploadFiles({
      files: [], cadPackages: [{ file: stepFile("assembly.zip"), kind: "packgo_zip" }],
      exportControlAnswer: "controlled", exportControlAnsweredAs: "user-1",
    })).rejects.toMatchObject({ reasonCode: "export_declaration_not_clean" });
    expect(rpcCalls("api_create_client_draft")).toHaveLength(0);
    expect(rpcCalls("cad_import_request")).toHaveLength(0);
    expect(storageUpload).not.toHaveBeenCalled();
  });

  it("continues after a mid-batch upload failure, archives the empty draft, and renames from the groups that finished", async () => {
    failUploadForJobId = "job-2";

    const result = await createJobsFromUploadFiles({
      files: [stepFile("a.step"), stepFile("b.step"), stepFile("c.step")],
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });

    expect(result).toEqual({
      jobIds: ["job-1", "job-3"],
      projectId: "project-1",
      failed: [{ fileNames: ["b.step"], reason: "synthetic_mid_batch_failure" }],
      warnings: [],
    });
    expect(rpcCalls("api_create_client_draft").map((args) => args.p_title)).toEqual(["a", "b", "c"]);
    expect(rpcCalls("api_archive_job")).toEqual([{ p_job_id: "job-2" }]);
    expect(rpcCalls("api_create_project")[0]?.p_name).toBe("a + 2 parts");
    expect(rpcCalls("api_update_project")).toEqual([
      { p_project_id: "project-1", p_name: "a + 1 parts", p_description: null },
    ]);
    expect(getUploadBatchSnapshot()).toMatchObject({ phase: "complete", result });
    const resume = readUploadResume();
    expect(resume?.projectId).toBe("project-1");
    expect(resume && unfinishedUploadNames(resume)).toEqual(["b.step"]);
  });

  it("keeps a draft whose finalize timed out, and archives one whose finalize was rejected", async () => {
    timeoutFinalizeForJobId = "job-1";
    rejectFinalizeForJobId = "job-2";

    const result = await createJobsFromUploadFiles({
      files: [stepFile("a.step"), stepFile("b.step")],
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });

    expect(result.jobIds).toEqual([]);
    expect(result.failed.map((failure) => failure.fileNames)).toEqual([["a.step"], ["b.step"]]);
    expect(rpcCalls("api_archive_job")).toEqual([{ p_job_id: "job-2" }]);
  });

  it("keeps a part whose files uploaded when reconcile fails, and still uploads the next group", async () => {
    failReconcileForJobId = "job-1";

    const result = await createJobsFromUploadFiles({
      files: [stepFile("a.step"), stepFile("b.step")],
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });

    expect(result.jobIds).toEqual(["job-1", "job-2"]);
    expect(result.failed).toEqual([]);
    expect(readUploadResume()).toBeNull();
    expect(rpcCalls("api_archive_job")).toEqual([]);
    expect(rpcCalls("api_request_extraction").map((args) => args.p_job_id)).toEqual(["job-1", "job-2"]);
  });

  it("holds the running batch in the store before the loop finishes", async () => {
    let release!: () => void;
    holdSecondDraft = new Promise<void>((resolve) => {
      release = resolve;
    });
    releaseSecondDraft = release;

    const pending = createJobsFromUploadFiles({
      files: [stepFile("a.step"), stepFile("b.step")],
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });

    await vi.waitFor(() => {
      expect(getUploadBatchSnapshot()).toMatchObject({
        phase: "running",
        finishedGroups: 1,
        result: { jobIds: ["job-1"], failed: [] },
      });
    });
    expect(readUploadResume()?.doneNames).toEqual(["a.step"]);

    releaseSecondDraft?.();
    await expect(pending).resolves.toMatchObject({ jobIds: ["job-1", "job-2"], failed: [] });
  });

  it("uploads assembly files first and warns when they share a stem with another CAD file", async () => {
    const result = await createJobsFromUploadFiles({
      files: [stepFile("zeta.step"), stepFile("bracket.STEP"), stepFile("bracket.SLDASM")],
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });

    expect(rpcCalls("api_create_client_draft").map((args) => args.p_title)).toEqual(["bracket", "zeta"]);
    expect(rpcCalls("api_prepare_job_file_upload").map((args) => args.p_original_name)).toEqual([
      "bracket.SLDASM",
      "bracket.STEP",
      "zeta.step",
    ]);
    expect(result.warnings).toEqual([
      "bracket.SLDASM and bracket.STEP share a name and were grouped into one part.",
    ]);
    expect(result.jobIds).toEqual(["job-1", "job-2"]);
    expect(rpcCalls("api_create_project")[0]?.p_name).toBe("bracket");
    expect(rpcCalls("api_update_project")[0]?.p_name).toBe("bracket");
  });

  it("falls back to the parts form when the assembly fails and only parts finish", async () => {
    failPrepareForFileName = "frame.SLDASM";

    const result = await createJobsFromUploadFiles({
      files: [stepFile("plate.SLDPRT"), stepFile("frame.SLDASM"), stepFile("bracket.SLDPRT")],
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });

    expect(result.failed.map((failure) => failure.fileNames)).toEqual([["frame.SLDASM"]]);
    expect(rpcCalls("api_create_project")[0]?.p_name).toBe("frame");
    expect(rpcCalls("api_update_project")[0]?.p_name).toBe("bracket + 1 parts");
  });

  it("names the project after a CAD package that finished alongside parts", async () => {
    failUploadForJobId = "job-1";

    await createJobsFromUploadFiles({
      files: [stepFile("bracket.step"), stepFile("plate.step")],
      cadPackages: [{ file: stepFile("frame-assembly.step"), kind: "step_assembly" }],
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });

    expect(rpcCalls("api_create_project")[0]?.p_name).toBe("frame-assembly");
    expect(rpcCalls("api_update_project")[0]?.p_name).toBe("frame-assembly");
  });

  it("records a file that landed in a group the next file did not finish", async () => {
    failPrepareForFileName = "bracket.STEP";

    const result = await createJobsFromUploadFiles({
      files: [stepFile("bracket.SLDASM"), stepFile("bracket.STEP")],
      projectId: "project-existing",
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });

    expect(result.jobIds).toEqual([]);
    expect(result.failed.map((failure) => failure.fileNames)).toEqual([["bracket.SLDASM", "bracket.STEP"]]);
    expect(rpcCalls("api_archive_job")).toEqual([]);
    const resume = readUploadResume();
    expect(resume?.doneNames).toEqual(["bracket.SLDASM"]);
    expect(resume && unfinishedUploadNames(resume)).toEqual(["bracket.STEP"]);
  });

  it("keeps a same-named file unfinished when only its twin landed", async () => {
    failPrepareForFileName = "bracket.STEP";
    failPrepareOccurrence = 2;

    await createJobsFromUploadFiles({
      files: [stepFile("bracket.STEP", "solid first"), stepFile("bracket.STEP", "solid second")],
      projectId: "project-existing",
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });

    const resume = readUploadResume();
    expect(resume?.expectedNames).toEqual(["bracket.STEP", "bracket.STEP"]);
    expect(resume && unfinishedUploadNames(resume)).toEqual(["bracket.STEP"]);
  });

  it("writes no resume record when the session changes before the batch starts", async () => {
    failUploadForJobId = "job-2";

    // Sign-out lands while the export-control answer is being checked: it clears the
    // batch store and bumps its seal before the batch starts.
    authMock.getSession.mockImplementationOnce(async () => {
      clearUploadBatch();
      return { data: { session: { user: { id: "user-1" } } } };
    });

    await createJobsFromUploadFiles({
      files: [stepFile("a.step"), stepFile("b.step")],
      projectId: "project-existing",
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });

    expect(readUploadResume()).toBeNull();
  });

  it("does not rename a project the caller already chose", async () => {
    failUploadForJobId = "job-2";

    const result = await createJobsFromUploadFiles({
      files: [stepFile("a.step"), stepFile("b.step")],
      projectId: "project-existing",
      exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
    });

    expect(result.projectId).toBe("project-existing");
    expect(result.jobIds).toEqual(["job-1"]);
    expect(rpcCalls("api_create_project")).toEqual([]);
    expect(rpcCalls("api_update_project")).toEqual([]);
  });

  describe("adding parts to an existing project", () => {
    function stageProject(name: string, jobTitles: string[]) {
      tableRows.projects = [{ id: "project-existing", name, description: "Rev C build" }];
      tableRows.project_jobs = jobTitles.map((_, index) => ({ project_id: "project-existing", job_id: `job-${index}` }));
      // Staged newest first so the refresh has to order by created_at itself.
      tableRows.jobs = jobTitles
        .map((title, index) => ({ id: `job-${index}`, title, created_at: `2026-12-01T00:00:0${index}Z` }))
        .reverse();
    }

    const addThreeParts = () =>
      createJobsFromUploadFiles({
        files: [stepFile("c.step"), stepFile("d.step"), stepFile("e.step")],
        projectId: "project-existing",
        exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
      });

    it("recounts an auto-generated name and keeps the description", async () => {
      stageProject("a + 2 parts", ["a", "b", "c", "d", "e"]);

      await addThreeParts();

      expect(rpcCalls("api_update_project")).toEqual([
        { p_project_id: "project-existing", p_name: "a + 4 parts", p_description: "Rev C build" },
      ]);
    });

    it("does not rename a project a person named", async () => {
      stageProject("Frame build", ["a", "b", "c", "d", "e"]);

      await addThreeParts();

      expect(rpcCalls("api_update_project")).toEqual([]);
    });

    it("does not rename when the lead is only a later part", async () => {
      stageProject("b + 2 parts", ["a", "b", "c", "d", "e"]);

      await addThreeParts();

      expect(rpcCalls("api_update_project")).toEqual([]);
    });

    function stageFiles(files: Record<string, string>, partJobIds: string[] = []) {
      tableRows.job_files = Object.entries(files).map(([job_id, original_name]) => ({ job_id, original_name }));
      tableRows.parts = partJobIds.map((job_id) => ({ job_id }));
    }

    it("does not recount a package-named project whose package label reads like the auto form", async () => {
      await createJobsFromUploadFiles({
        files: [stepFile("frame.step")],
        cadPackages: [{ file: stepFile("frame + 2 parts.step"), kind: "step_assembly" }],
        exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
      });
      expect(rpcCalls("api_create_project")[0]?.p_name).toBe("frame + 2 parts");

      stageProject("frame + 2 parts", ["frame", "frame + 2 parts", "c", "d", "e"]);
      stageFiles({ "job-0": "frame.step", "job-1": "frame + 2 parts.step" }, ["job-0", "job-1"]);
      tableRows.cad_imports = [{ job_id: "job-1" }];
      rpcMock.mockClear();

      await addThreeParts();

      expect(rpcCalls("api_update_project")).toEqual([]);
    });

    it("does not recount a package STEP name when its import request failed before an import row", async () => {
      stageProject("frame + 2 parts", ["frame", "c", "d", "e", "frame + 2 parts"]);
      stageFiles(
        { "job-0": "frame.step", "job-1": "c.step", "job-4": "frame + 2 parts.step" },
        ["job-0", "job-1", "job-2", "job-3"],
      );

      await addThreeParts();

      expect(rpcCalls("api_update_project")).toEqual([]);
    });

    it("still recounts a genuine auto name when a later part's title reads like the auto form", async () => {
      stageProject("a + 2 parts", ["a", "b", "a + 2 parts", "d", "e"]);
      stageFiles({ "job-0": "a.step", "job-2": "a + 2 parts.step" }, ["job-0", "job-1", "job-2", "job-3", "job-4"]);

      await addThreeParts();

      expect(filters).toEqual(expect.arrayContaining([
        ["job_files", "derived_from_job_file_id", null],
        ["cad_imports", "job_id", ["job-0", "job-2"]],
        ["parts", "job_id", ["job-0", "job-2"]],
      ]));
      expect(rpcCalls("api_update_project")).toEqual([
        { p_project_id: "project-existing", p_name: "a + 4 parts", p_description: "Rev C build" },
      ]);
    });

    it("still recounts a parts-named project that later received an assembly", async () => {
      stageProject("a + 1 parts", ["a", "b", "frame"]);
      stageFiles({ "job-0": "a.step", "job-1": "b.step", "job-2": "frame.SLDASM" }, ["job-0", "job-1", "job-2"]);
      tableRows.cad_imports = [{ job_id: "job-2" }];

      await addThreeParts();

      expect(rpcCalls("api_update_project")).toEqual([
        { p_project_id: "project-existing", p_name: "a + 2 parts", p_description: "Rev C build" },
      ]);
    });

    it("does not recount an old-form name whose lead is a native assembly", async () => {
      stageProject("frame + 2 parts", ["frame", "b", "c", "d", "e"]);
      stageFiles({ "job-0": "frame.SLDASM", "job-1": "b.SLDPRT" }, ["job-0", "job-1"]);

      await addThreeParts();

      expect(rpcCalls("api_update_project")).toEqual([]);
    });

    it("leaves the name alone and keeps the parts when the assembly lookup fails", async () => {
      stageProject("a + 2 parts", ["a", "b", "c", "d", "e"]);
      tableErrors.parts = { message: "permission denied", code: "42501" };

      const result = await addThreeParts();

      expect(rpcCalls("api_update_project")).toEqual([]);
      expect(result).toMatchObject({ jobIds: ["job-1", "job-2", "job-3"], failed: [] });
    });

    it("skips the assembly lookup when the name needs no recount", async () => {
      stageProject("Frame build", ["a", "b", "c", "d", "e"]);

      await addThreeParts();

      expect(filters.some(([table]) => ["job_files", "cad_imports", "parts"].includes(table))).toBe(false);
    });

    it("does not overwrite a rename that lands between the two reads", async () => {
      stageProject("a + 2 parts", ["a", "b", "c", "d", "e"]);
      let projectReads = 0;
      Object.defineProperty(tableRows, "projects", {
        configurable: true,
        enumerable: true,
        get: () => {
          projectReads += 1;
          const name = projectReads === 1 ? "a + 2 parts" : "Frame build";
          return [{ id: "project-existing", name, description: "Rev C build" }];
        },
      });

      await addThreeParts();

      expect(projectReads).toBeGreaterThanOrEqual(2);
      expect(rpcCalls("api_update_project")).toEqual([]);
    });

    it("keeps the uploaded parts when the rename fails", async () => {
      stageProject("a + 2 parts", ["a", "b", "c", "d", "e"]);
      failUpdateProject = true;

      const result = await addThreeParts();

      expect(rpcCalls("api_update_project")).toHaveLength(1);
      expect(result).toMatchObject({ jobIds: ["job-1", "job-2", "job-3"], failed: [] });
    });
  });
});
