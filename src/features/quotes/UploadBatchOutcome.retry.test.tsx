import "@testing-library/jest-dom/vitest";
import { act } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UploadBatchOutcome } from "./UploadBatchOutcome";
import { createJobsFromUploadFiles } from "./api/uploads-api";
import { RpcTimeoutError } from "./api/shared/rpc";
import { registerExportControlDeclarationPrompter } from "./export-control";
import { completeUploadBatch, getUploadBatchSnapshot, resetUploadBatchStoreForTests } from "./upload-batch-store";

// End to end through the real upload, retry and import code; only Supabase is faked.
const fake = vi.hoisted(() => {
  const state = {
    jobFiles: [] as Array<{ id: string }>,
    finalizeTimesOut: true,
    finalizeCommits: false,
    drafts: 0,
  };
  const calls: Array<[string, Record<string, unknown>]> = [];
  const storageUpload = vi.fn(async () => ({ error: null }));
  const rpc = vi.fn(async (name: string, args: Record<string, unknown> = {}) => {
    calls.push([name, args]);
    switch (name) {
      case "api_create_client_draft":
        state.drafts += 1;
        return { data: `job-${state.drafts}`, error: null };
      case "api_declare_job_export_status":
        return { data: { declarationId: "declaration-1", uploadAllowed: true, reasonCode: null }, error: null };
      case "api_prepare_job_file_upload":
        return { data: { status: "upload_required", storageBucket: "job-files", storagePath: "p" }, error: null };
      case "api_finalize_job_file_upload":
        if (state.finalizeCommits) state.jobFiles = [{ id: "committed-file" }];
        if (state.finalizeTimesOut) throw new RpcTimeoutError("api_finalize_job_file_upload", 30_000);
        return { data: "file-2", error: null };
      case "cad_import_request":
        return { data: "import-1", error: null };
      default:
        return { data: null, error: null };
    }
  });
  const from = () => {
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({ data: state.jobFiles[0] ?? null, error: null }),
    };
    return query;
  };
  return { state, calls, storageUpload, rpc, from };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: fake.rpc,
    from: fake.from,
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "user-1" } } } }),
      getUser: async () => ({ data: { user: { id: "user-1", user_metadata: {} } }, error: null }),
    },
    storage: { from: () => ({ upload: fake.storageUpload }) },
    functions: { invoke: vi.fn() },
  },
}));

function zipFile(): File {
  const bytes = new TextEncoder().encode("PK\u0003\u0004synthetic");
  return {
    name: "assembly.zip",
    size: bytes.byteLength,
    type: "application/zip",
    lastModified: 0,
    arrayBuffer: async () => bytes.slice().buffer,
  } as unknown as File;
}

function calls(name: string) {
  return fake.calls.filter(([called]) => called === name).map(([, args]) => args);
}

async function uploadWithTimedOutFinalize() {
  const result = await createJobsFromUploadFiles({
    files: [], cadPackages: [{ file: zipFile(), kind: "packgo_zip" }],
    exportControlAnswer: "not_controlled", exportControlAnsweredAs: "user-1",
  });
  act(() => completeUploadBatch(result));
  fake.state.finalizeTimesOut = false;
  render(<MemoryRouter><UploadBatchOutcome /></MemoryRouter>);
}

describe("UploadBatchOutcome retry after a timed-out finalize", () => {
  let unregister: () => void = () => {};

  beforeEach(() => {
    Object.assign(fake.state, { jobFiles: [], finalizeTimesOut: true, finalizeCommits: false, drafts: 0 });
    fake.calls.length = 0;
    fake.storageUpload.mockClear();
    unregister = registerExportControlDeclarationPrompter(async () => "not_controlled");
  });

  afterEach(() => {
    cleanup();
    unregister();
    resetUploadBatchStoreForTests();
  });

  it("queues the committed file when only the finalize response was lost", async () => {
    fake.state.finalizeCommits = true;
    await uploadWithTimedOutFinalize();
    fireEvent.click(screen.getByRole("button", { name: "Retry import" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry import" })).toBeNull());
    expect(calls("cad_import_request")).toEqual([{ p_job_file_id: "committed-file", p_source_kind: "packgo_zip" }]);
    expect(fake.storageUpload).toHaveBeenCalledTimes(1);
    expect(calls("api_create_client_draft")).toHaveLength(1);
    expect(getUploadBatchSnapshot()?.result.failed).toEqual([]);
  });

  it("says the file was not stored, then uploads it again into the same draft and queues one import", async () => {
    await uploadWithTimedOutFinalize();
    fireEvent.click(screen.getByRole("button", { name: "Retry import" }));
    const again = await screen.findByRole("button", { name: "Upload again" });
    expect(screen.getByRole("status", { name: "Upload result" })).toHaveTextContent(
      "assembly.zip was not stored, so it could not be imported. Upload it again into the same part to finish.",
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls("cad_import_request")).toHaveLength(0);
    expect(fake.storageUpload).toHaveBeenCalledTimes(1);

    fireEvent.click(again);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Upload again" })).toBeNull());
    expect(calls("api_create_client_draft")).toHaveLength(1);
    expect(calls("api_finalize_job_file_upload").map((args) => args.p_job_id)).toEqual(["job-1", "job-1"]);
    expect(fake.storageUpload).toHaveBeenCalledTimes(2);
    expect(calls("cad_import_request")).toEqual([{ p_job_file_id: "file-2", p_source_kind: "packgo_zip" }]);
    expect(getUploadBatchSnapshot()?.result).toMatchObject({ jobIds: ["job-1"], failed: [] });
  });

  it("shows the export-control stop when the re-upload is answered as controlled", async () => {
    unregister();
    unregister = registerExportControlDeclarationPrompter(async () => "controlled");
    await uploadWithTimedOutFinalize();
    fireEvent.click(screen.getByRole("button", { name: "Retry import" }));
    fireEvent.click(await screen.findByRole("button", { name: "Upload again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/upload stopped/i);
    expect(fake.storageUpload).toHaveBeenCalledTimes(1);
    expect(calls("cad_import_request")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Upload again" })).toBeEnabled();
  });
});
