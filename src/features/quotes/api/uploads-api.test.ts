import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  removeUnregisteredManualQuoteEvidence,
  uploadFilesToJob,
  uploadManualQuoteEvidence,
} from "./uploads-api";

const storageMock = vi.hoisted(() => ({
  from: vi.fn(),
  remove: vi.fn(),
  upload: vi.fn(),
}));

const rpcMock = vi.hoisted(() => vi.fn());
const scanStep = vi.hoisted(() => vi.fn());
vi.mock("@/features/quotes/cad-package-import", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/features/quotes/cad-package-import")>(),
  isMultiProductStep: scanStep,
}));
const authMock = vi.hoisted(() => ({
  getSession: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: rpcMock,
    auth: {
      getSession: authMock.getSession,
      getUser: authMock.getUser,
    },
    storage: {
      from: storageMock.from,
    },
  },
}));

function createUploadFile(contents: string, name: string): File {
  const bytes = new TextEncoder().encode(contents);

  return {
    name,
    size: bytes.byteLength,
    type: "model/step",
    lastModified: Date.now(),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
}

const cleanDeclarationResponse = {
  data: { declarationId: "declaration-1", uploadAllowed: true, reasonCode: null },
  error: null,
};

const cleanUploadOptions = { exportControlAnswer: "not_controlled" as const, exportControlAnsweredAs: "user-1" };

const emptyUploadRpcError = {
  code: "P0001",
  details: null,
  hint: null,
  message: "file_upload_empty",
};

describe("job file empty-upload rejection", () => {
  beforeEach(() => {
  authMock.getSession.mockResolvedValue({ data: { session: { user: { id: "user-1" } } } });
  authMock.getUser.mockResolvedValue({ data: { user: { id: "user-1", user_metadata: {} } }, error: null });

    storageMock.from.mockReturnValue({
      remove: storageMock.remove,
      upload: storageMock.upload,
    });
    storageMock.upload.mockResolvedValue({ error: null });
    rpcMock.mockResolvedValueOnce(cleanDeclarationResponse);
  });

  it("shows the existing empty-file message when prepare rejects an empty upload", async () => {
    rpcMock.mockResolvedValueOnce({ data: null, error: emptyUploadRpcError });

    await expect(
      uploadFilesToJob("job-1", [createUploadFile("bracket", "bracket.step")], cleanUploadOptions),
    ).rejects.toThrow(new Error("bracket.step is empty. Choose a file with content."));

    expect(rpcMock).toHaveBeenCalledTimes(2);
    expect(rpcMock).toHaveBeenCalledWith(
      "api_prepare_job_file_upload",
      expect.objectContaining({ p_original_name: "bracket.step" }),
    );
    expect(storageMock.upload).not.toHaveBeenCalled();
  });

  it("shows the existing empty-file message when finalize rejects an empty upload", async () => {
    rpcMock
      .mockResolvedValueOnce({
        data: {
          status: "upload_required",
          storageBucket: "job-files",
          storagePath: "org-sha256/org-1/hash-a/bracket.step",
        },
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: emptyUploadRpcError });

    await expect(
      uploadFilesToJob("job-1", [createUploadFile("bracket", "bracket.step")], cleanUploadOptions),
    ).rejects.toThrow(new Error("bracket.step is empty. Choose a file with content."));

    expect(rpcMock).toHaveBeenNthCalledWith(
      3,
      "api_finalize_job_file_upload",
      expect.objectContaining({ p_original_name: "bracket.step" }),
    );
  });

  it("explains a finalize that found no object under the exact upload grant", async () => {
    rpcMock
      .mockResolvedValueOnce({
        data: {
          status: "upload_required",
          storageBucket: "job-files",
          storagePath: "org-sha256/org-1/hash-a/bracket.step",
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: null,
        error: { code: "P0001", details: null, hint: null, message: "file_upload_grant_missing" },
      });

    await expect(
      uploadFilesToJob("job-1", [createUploadFile("bracket", "bracket.step")], cleanUploadOptions),
    ).rejects.toThrow(new Error("bracket.step could not be verified after upload. Upload it again."));
  });

  it("rethrows other upload RPC errors unchanged", async () => {
    const pathMismatchError = {
      code: "P0001",
      details: null,
      hint: null,
      message: "file_upload_path_mismatch",
    };
    rpcMock
      .mockResolvedValueOnce({
        data: {
          status: "upload_required",
          storageBucket: "job-files",
          storagePath: "org-sha256/org-1/hash-a/bracket.step",
        },
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: pathMismatchError });

    await expect(
      uploadFilesToJob("job-1", [createUploadFile("bracket", "bracket.step")], cleanUploadOptions),
    ).rejects.toBe(pathMismatchError);
  });
});

describe("STEP structure recording", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.getSession.mockResolvedValue({ data: { session: { user: { id: "user-1" } } } });
    authMock.getUser.mockResolvedValue({ data: { user: { id: "user-1", user_metadata: {} } }, error: null });
    storageMock.from.mockReturnValue({ upload: storageMock.upload });
    storageMock.upload.mockResolvedValue({ error: null });
    rpcMock.mockResolvedValueOnce(cleanDeclarationResponse)
      .mockResolvedValueOnce({ data: { status: "upload_required", storageBucket: "job-files", storagePath: "synthetic" }, error: null })
      .mockResolvedValueOnce({ data: "file-1", error: null });
  });

  it.each([true, false])("records the scan result %s and tolerates an RPC error", async (assembly) => {
    scanStep.mockResolvedValueOnce(assembly);
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: "unavailable" } });
    await expect(uploadFilesToJob("job-1", [createUploadFile("synthetic", "part.step")], cleanUploadOptions)).resolves.toMatchObject({ uploadedCount: 1 });
    expect(rpcMock).toHaveBeenCalledWith("api_record_step_structure", { p_job_file_id: "file-1", p_structure: assembly ? "assembly" : "part" });
  });

  it("tolerates a scan failure", async () => {
    scanStep.mockRejectedValueOnce(new Error("scan failed"));
    await expect(uploadFilesToJob("job-1", [createUploadFile("synthetic", "part.step")], cleanUploadOptions)).resolves.toMatchObject({ uploadedCount: 1 });
    expect(rpcMock).not.toHaveBeenCalledWith("api_record_step_structure", expect.anything());
  });

  it("records an earlier file's scan before a later file's upload failure reaches the caller", async () => {
    const storageFailure = new Error("storage unavailable");
    storageMock.upload.mockReset()
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: storageFailure });
    rpcMock.mockReset().mockImplementation(async (name: string, args: { p_original_name?: string }) => {
      if (name === "api_declare_job_export_status") return cleanDeclarationResponse;
      if (name === "api_prepare_job_file_upload") {
        return { data: { status: "upload_required", storageBucket: "job-files", storagePath: args.p_original_name }, error: null };
      }
      if (name === "api_finalize_job_file_upload") return { data: "file-1", error: null };
      return { data: "assembly", error: null };
    });
    let releaseScan: (assembly: boolean) => void = () => {};
    scanStep.mockReturnValueOnce(new Promise<boolean>((resolve) => { releaseScan = resolve; }));
    const settled = vi.fn();

    const upload = uploadFilesToJob(
      "job-1",
      [createUploadFile("first", "first.step"), createUploadFile("second", "second.step")],
      cleanUploadOptions,
    ).then(() => null, (error: unknown) => { settled(); return error; });
    await vi.waitFor(() => expect(storageMock.upload).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).not.toHaveBeenCalled();

    releaseScan(true);
    await expect(upload).resolves.toBe(storageFailure);
    expect(rpcMock).toHaveBeenCalledWith("api_record_step_structure", { p_job_file_id: "file-1", p_structure: "assembly" });
  });
});

describe("manual quote evidence uploads", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-30T12:34:56.000Z"));
    vi.stubGlobal("crypto", {
      randomUUID: vi.fn(() => "11111111-2222-4333-8444-555555555555"),
    });
    storageMock.from.mockReturnValue({
      remove: storageMock.remove,
      upload: storageMock.upload,
    });
    storageMock.remove.mockResolvedValue({ error: null });
    storageMock.upload.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("preserves the legacy manual-quotes path and returns artifact metadata", async () => {
    const file = new File(["quote"], "RFQ #12.PDF", {
      type: "application/pdf",
    });

    await expect(
      uploadManualQuoteEvidence("job-321", [file]),
    ).resolves.toEqual([
      {
        artifactType: "uploaded_evidence",
        storageBucket: "quote-artifacts",
        storagePath:
          "manual-quotes/job-321/1785414896000-11111111-2222-4333-8444-555555555555-rfq-12.pdf",
        metadata: {
          originalName: "RFQ #12.PDF",
          mimeType: "application/pdf",
          sizeBytes: file.size,
          uploadedAt: "2026-07-30T12:34:56.000Z",
        },
      },
    ]);
    expect(storageMock.from).toHaveBeenCalledWith("quote-artifacts");
    expect(storageMock.upload).toHaveBeenCalledWith(
      "manual-quotes/job-321/1785414896000-11111111-2222-4333-8444-555555555555-rfq-12.pdf",
      file,
      {
        upsert: false,
        contentType: "application/pdf",
      },
    );
  });

  it("scopes completion evidence to the exact request, run, and job", async () => {
    const file = new File(["quote"], "Vendor Quote (Final).PDF", {
      type: "application/pdf",
    });

    const artifacts = await uploadManualQuoteEvidence("job-1", [file], {
      quoteRequestId: "request-1",
      quoteRunId: "run-1",
    });

    expect(artifacts).toEqual([
      expect.objectContaining({
        storageBucket: "quote-artifacts",
        storagePath:
          "manual-completions/request-1/run-1/job-1/1785414896000-11111111-2222-4333-8444-555555555555-vendor-quote-final-.pdf",
        metadata: expect.objectContaining({
          originalName: "Vendor Quote (Final).PDF",
          mimeType: "application/pdf",
          sizeBytes: file.size,
          uploadedAt: "2026-07-30T12:34:56.000Z",
        }),
      }),
    ]);
  });

  it("removes only quote-artifacts paths and no-ops when there are none", async () => {
    await removeUnregisteredManualQuoteEvidence([
      {
        artifactType: "uploaded_evidence",
        storageBucket: "quote-artifacts",
        storagePath: "manual-completions/request-1/run-1/job-1/quote.pdf",
        metadata: {},
      },
      {
        artifactType: "uploaded_evidence",
        storageBucket: "another-bucket",
        storagePath: "must-not-be-removed.pdf",
        metadata: {},
      },
    ]);

    expect(storageMock.from).toHaveBeenCalledTimes(1);
    expect(storageMock.from).toHaveBeenCalledWith("quote-artifacts");
    expect(storageMock.remove).toHaveBeenCalledWith([
      "manual-completions/request-1/run-1/job-1/quote.pdf",
    ]);

    vi.clearAllMocks();
    await expect(
      removeUnregisteredManualQuoteEvidence([]),
    ).resolves.toBeUndefined();
    expect(storageMock.from).not.toHaveBeenCalled();
    expect(storageMock.remove).not.toHaveBeenCalled();
  });

  it("cleans up a partial completion upload without masking its failure", async () => {
    const uploadError = new Error("second upload failed");
    const cleanupError = new Error("cleanup failed");
    const firstFile = new File(["first"], "first.pdf", {
      type: "application/pdf",
    });
    const secondFile = new File(["second"], "second.pdf", {
      type: "application/pdf",
    });
    storageMock.upload
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: uploadError });
    storageMock.remove.mockResolvedValueOnce({ error: cleanupError });

    await expect(
      uploadManualQuoteEvidence("job-1", [firstFile, secondFile], {
        quoteRequestId: "request-1",
        quoteRunId: "run-1",
      }),
    ).rejects.toBe(uploadError);

    expect(storageMock.remove).toHaveBeenCalledWith([
      "manual-completions/request-1/run-1/job-1/1785414896000-11111111-2222-4333-8444-555555555555-first.pdf",
    ]);
  });
});
