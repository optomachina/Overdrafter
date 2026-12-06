import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PromptComposer } from "./PromptComposer";

const mockToastError = vi.hoisted(() => vi.fn());
const mockAccess = vi.hoisted(() => ({
  status: "not_enrolled" as "not_enrolled" | "eligible",
  canUpload: false,
  refetch: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: mockToastError } }));
vi.mock("@/features/quotes/use-founding-beta-access", () => ({
  useFoundingBetaAccess: () => mockAccess,
}));

function renderComposer(onSubmit = vi.fn()) {
  render(
    <TooltipProvider>
      <PromptComposer
        isSignedIn
        isVerifiedAuth
        organizationId="org-1"
        userId="user-1"
        onSubmit={onSubmit}
      />
    </TooltipProvider>,
  );
  return onSubmit;
}

describe("PromptComposer Founding Beta guard", () => {
  beforeEach(() => {
    mockToastError.mockReset();
    mockAccess.status = "not_enrolled";
    mockAccess.canUpload = false;
    mockAccess.refetch.mockReset().mockImplementation(async () => ({
      data: { state: mockAccess.status },
      isError: false,
    }));
  });

  it("blocks text-only creation while leaving the draft in place", async () => {
    const onSubmit = renderComposer();
    const textarea = screen.getByPlaceholderText("Ask anything");
    fireEvent.change(textarea, { target: { value: "Need ten brackets" } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining("An invitation is required")));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("Need ten brackets");
  });

  it("submits the same draft after access becomes eligible", async () => {
    mockAccess.status = "eligible";
    mockAccess.canUpload = true;
    const onSubmit = renderComposer();
    const textarea = screen.getByPlaceholderText("Ask anything");
    fireEvent.change(textarea, { target: { value: "Need ten brackets" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      prompt: "Need ten brackets",
      files: [],
    })));
  });

  it("refreshes and explains a revocation that races the server write", async () => {
    mockAccess.status = "eligible";
    mockAccess.canUpload = true;
    mockAccess.refetch
      .mockResolvedValueOnce({ data: { state: "eligible" }, isError: false })
      .mockResolvedValue({ data: { state: "revoked" }, isError: false });
    const onSubmit = vi.fn().mockRejectedValue(
      new Error("Founding Beta access and current notice acceptance are required."),
    );
    renderComposer(onSubmit);
    const textarea = screen.getByPlaceholderText("Ask anything");
    fireEvent.change(textarea, { target: { value: "Need ten brackets" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(
      expect.stringContaining("New drafts and uploads are paused"),
    ));
    expect(mockAccess.refetch).toHaveBeenCalledTimes(2);
  });

  it("keeps cached eligible drafts blocked when the access refetch fails", async () => {
    mockAccess.status = "eligible";
    mockAccess.canUpload = true;
    mockAccess.refetch.mockResolvedValue({ data: { state: "eligible" }, isError: true });
    const onSubmit = renderComposer();
    const textarea = screen.getByPlaceholderText("Ask anything");
    fireEvent.change(textarea, { target: { value: "Need ten brackets" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(
      expect.stringContaining("could not be verified"),
    ));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("Need ten brackets");
  });
});

type HeldRefetchResult = { data: { state: string }; isError: boolean };

/** Holds every access refetch open until the test releases it, reproducing a slow network check. */
function holdAccessRefetch() {
  const pending: Array<(result: HeldRefetchResult) => void> = [];
  mockAccess.refetch.mockImplementation(
    () => new Promise<HeldRefetchResult>((resolve) => {
      pending.push(resolve);
    }),
  );

  return {
    get pendingCount() {
      return pending.length;
    },
    release: async (state: string) => {
      await act(async () => {
        pending.splice(0).forEach((resolve) => resolve({ data: { state }, isError: false }));
      });
      await settle();
    },
  };
}

/** Lets every queued microtask (refetch continuation, onSubmit, finally) run before asserting. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function renderComposerWith({
  isSignedIn = true,
  isVerifiedAuth = true,
  onSubmit = vi.fn(),
}: {
  isSignedIn?: boolean;
  isVerifiedAuth?: boolean;
  onSubmit?: ReturnType<typeof vi.fn>;
} = {}) {
  const onRequireAuth = vi.fn();
  const { container } = render(
    <TooltipProvider>
      <PromptComposer
        isSignedIn={isSignedIn}
        isVerifiedAuth={isVerifiedAuth}
        organizationId="org-1"
        userId="user-1"
        onRequireAuth={onRequireAuth}
        onSubmit={onSubmit}
      />
    </TooltipProvider>,
  );
  const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!fileInput) {
    throw new Error("PromptComposer did not render its file input.");
  }

  return {
    onSubmit,
    onRequireAuth,
    fileInput,
    textarea: screen.getByPlaceholderText("Ask anything"),
  };
}

/**
 * jsdom 26 has no Blob#arrayBuffer, so test files carry their own; the bytes are created in the
 * test realm, the same way a browser hands them to SubtleCrypto.
 */
function withReadableBytes(file: File, contents: string): File {
  Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode(contents).buffer });
  return file;
}

function makeStepFile(name = "bracket.step", lastModified = 1_700_000_000_000) {
  return withReadableBytes(new File(["solid bracket"], name, { type: "model/step", lastModified }), "solid bracket");
}

function stagedChips(fileName: string) {
  return screen.queryAllByRole("button", { name: `Remove ${fileName}` });
}

describe("PromptComposer reentrancy guards", () => {
  beforeEach(() => {
    mockToastError.mockReset();
    mockAccess.status = "eligible";
    mockAccess.canUpload = true;
    mockAccess.refetch.mockReset().mockImplementation(async () => ({
      data: { state: mockAccess.status },
      isError: false,
    }));
  });

  it("stages a Pack and Go zip when package imports are enabled", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    const { fileInput } = renderComposerWith();
    const file = new File(["PK\u0003\u0004zip"], "assembly.zip");
    const bytes = new TextEncoder().encode("PK\u0003\u0004zip");
    Object.defineProperty(file, "slice", { value: (start: number, end: number) => ({ arrayBuffer: async () => bytes.slice(start, end).buffer }) });
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => expect(stagedChips("assembly.zip")).toHaveLength(1));
    vi.unstubAllEnvs();
  });

  it("blocks submission while an assembly STEP is classified, then includes it", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
    try {
      let resolveScan: (value: string) => void = () => { throw new Error("Scan not started"); };
      const scan = vi.fn(() => new Promise<string>((resolve) => { resolveScan = resolve; }));
      const file = new File(["synthetic assembly"], "assembly.step", { type: "model/step" });
      Object.defineProperty(file, "slice", { value: () => ({ text: scan }) });
      const { fileInput, textarea, onSubmit } = renderComposerWith();
      fireEvent.change(textarea, { target: { value: "Quote this assembly" } });
      fireEvent.change(fileInput, { target: { files: [file] } });
      await waitFor(() => expect(scan).toHaveBeenCalledOnce());

      expect(screen.getByText("Checking file...")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Submit" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "Submit" }));
      fireEvent.keyDown(textarea, { key: "Enter" });
      expect(onSubmit).not.toHaveBeenCalled();

      await act(async () => resolveScan("DATA;#1=PRODUCT('a');#2=PRODUCT('b');#3=NEXT_ASSEMBLY_USAGE_OCCURRENCE();ENDSEC;"));
      await waitFor(() => expect(stagedChips("assembly.step")).toHaveLength(1));
      expect(screen.queryByText("Checking file...")).not.toBeInTheDocument();
      fireEvent.keyDown(textarea, { key: "Enter" });
      await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ files: [file] }));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("creates one draft when Enter is pressed twice during the access refetch", async () => {
    const refetch = holdAccessRefetch();
    const { onSubmit, textarea } = renderComposerWith();
    fireEvent.change(textarea, { target: { value: "Need ten brackets" } });

    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await refetch.release("eligible");

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ prompt: "Need ten brackets", files: [] }));
  });

  it("creates one draft when Enter is followed by a Submit click during the access refetch", async () => {
    const refetch = holdAccessRefetch();
    const { onSubmit, textarea } = renderComposerWith();
    fireEvent.change(textarea, { target: { value: "Need ten brackets" } });

    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await refetch.release("eligible");

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("accepts a new submit after an eligible submit completes", async () => {
    const refetch = holdAccessRefetch();
    const { onSubmit, textarea } = renderComposerWith();
    fireEvent.change(textarea, { target: { value: "Need ten brackets" } });

    fireEvent.keyDown(textarea, { key: "Enter" });
    await refetch.release("eligible");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(textarea).not.toBeDisabled();

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(refetch.pendingCount).toBe(1);
    await refetch.release("eligible");

    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("accepts a later submit after the refetch reports the organization is not enrolled", async () => {
    const refetch = holdAccessRefetch();
    const { onSubmit, textarea } = renderComposerWith();
    fireEvent.change(textarea, { target: { value: "Need ten brackets" } });

    fireEvent.keyDown(textarea, { key: "Enter" });
    await refetch.release("not_enrolled");
    expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining("An invitation is required"));
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(refetch.pendingCount).toBe(1);
    await refetch.release("eligible");

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(textarea).toHaveValue("Need ten brackets");
  });

  it("accepts a later submit after the previous submit rejects", async () => {
    const onSubmit = vi.fn()
      .mockRejectedValueOnce(new Error("Unable to submit this part right now."))
      .mockResolvedValue(undefined);
    const { textarea } = renderComposerWith({ onSubmit });
    fireEvent.change(textarea, { target: { value: "Need ten brackets" } });

    fireEvent.keyDown(textarea, { key: "Enter" });
    await settle();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(mockToastError).toHaveBeenCalledWith("Unable to submit this part right now.");

    fireEvent.keyDown(textarea, { key: "Enter" });
    await settle();
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("shows bounded copy when a submit failure carries a stack trace or SQL detail", async () => {
    const leaks = [
      "TypeError: boom\n    at fn (https://x.invalid/a.js:1:2)",
      'relation "private_provider_accounts" does not exist',
      "connect ECONNREFUSED worker-api.prod.svc.cluster.local",
    ];
    for (const leak of leaks) {
      mockToastError.mockClear();
      const onSubmit = vi.fn().mockRejectedValueOnce(new Error(leak));
      const { textarea } = renderComposerWith({ onSubmit });
      fireEvent.change(textarea, { target: { value: "Need ten brackets" } });
      fireEvent.keyDown(textarea, { key: "Enter" });
      await settle();
      expect(mockToastError).toHaveBeenCalledWith("Unable to submit this part right now.");
      cleanup();
    }
  });

  it("does not hold the guard after the empty-prompt early return", async () => {
    const { onSubmit, textarea } = renderComposerWith();

    fireEvent.keyDown(textarea, { key: "Enter" });
    await settle();
    expect(mockToastError).toHaveBeenCalledWith("Please enter details or upload files.");

    fireEvent.change(textarea, { target: { value: "Need ten brackets" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await settle();

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("releases the guard after the unverified-email early return", async () => {
    const { onSubmit, textarea } = renderComposerWith({ isVerifiedAuth: false });
    fireEvent.change(textarea, { target: { value: "Need ten brackets" } });

    fireEvent.keyDown(textarea, { key: "Enter" });
    await settle();
    fireEvent.keyDown(textarea, { key: "Enter" });
    await settle();

    expect(mockToastError).toHaveBeenCalledTimes(2);
    expect(mockToastError).toHaveBeenNthCalledWith(2, "Please verify your email before creating a part.");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("releases the guard after the signed-out early return", async () => {
    const { onSubmit, onRequireAuth, textarea } = renderComposerWith({ isSignedIn: false });
    fireEvent.change(textarea, { target: { value: "Need ten brackets" } });

    fireEvent.keyDown(textarea, { key: "Enter" });
    await settle();
    fireEvent.keyDown(textarea, { key: "Enter" });
    await settle();

    expect(onRequireAuth).toHaveBeenCalledTimes(2);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("stages one chip when the same file is selected twice during the access refetch", async () => {
    const refetch = holdAccessRefetch();
    const { fileInput } = renderComposerWith();
    const file = makeStepFile();

    fireEvent.change(fileInput, { target: { files: [file] } });
    fireEvent.change(fileInput, { target: { files: [file] } });
    await refetch.release("eligible");

    expect(stagedChips("bracket.step")).toHaveLength(1);
  });

  it("stages both files when two different files are selected during the access refetch", async () => {
    const refetch = holdAccessRefetch();
    const { fileInput } = renderComposerWith();

    fireEvent.change(fileInput, { target: { files: [makeStepFile("bracket.step")] } });
    fireEvent.change(fileInput, { target: { files: [makeStepFile("housing.step")] } });
    await refetch.release("eligible");

    expect(stagedChips("bracket.step")).toHaveLength(1);
    expect(stagedChips("housing.step")).toHaveLength(1);
  });

  it("stages one chip when one batch repeats the same file", async () => {
    const { fileInput } = renderComposerWith();
    const file = makeStepFile();
    const sameNameSizeAndDate = makeStepFile();

    fireEvent.change(fileInput, { target: { files: [file, file, sameNameSizeAndDate] } });
    // A distinct File object with the same bytes may show until its digest proves it a copy.
    await waitFor(() => expect(stagedChips("bracket.step")).toHaveLength(1));

    expect(stagedChips("bracket.step")).toHaveLength(1);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("opens the file picker once when Upload is clicked twice during the access refetch", async () => {
    const refetch = holdAccessRefetch();
    const { fileInput } = renderComposerWith();
    const openPicker = vi.spyOn(fileInput, "click").mockImplementation(() => undefined);
    const uploadButton = screen.getByRole("button", { name: "Upload files" });

    fireEvent.click(uploadButton);
    fireEvent.click(uploadButton);
    await refetch.release("eligible");

    expect(openPicker).toHaveBeenCalledTimes(1);

    fireEvent.click(uploadButton);
    await refetch.release("eligible");

    expect(openPicker).toHaveBeenCalledTimes(2);
  });
});

const SHARED_LAST_MODIFIED = 1_700_000_000_000;

/** Same name, byte length and mtime; only the bytes differ, as with two files from different folders. */
function makeSameMetadataFile(contents: string) {
  return withReadableBytes(
    new File([contents], "bracket.step", { type: "model/step", lastModified: SHARED_LAST_MODIFIED }),
    contents,
  );
}

type CallRecorder = { mock: { results: Array<{ value: unknown }> } };

/**
 * Waits until each mock has been called the expected number of times, then lets every returned
 * promise settle and flushes the microtasks and state updates that follow, so the assertion runs
 * after the composer has finished checking digests.
 */
async function settleDigests(expected: Array<[CallRecorder, number]>) {
  for (const [recorder, calls] of expected) {
    await waitFor(() => expect(recorder.mock.results.length).toBeGreaterThanOrEqual(calls));
  }
  await act(async () => {
    await Promise.allSettled(expected.flatMap(([recorder]) => recorder.mock.results.map((result) => result.value)));
  });
  await settle();
  await settle();
}

/** Holds every SHA-256 digest open until the test releases it, reproducing a slow read of a large file. */
function holdDigests() {
  const pending: Array<(hash: ArrayBuffer) => void> = [];
  const digest = vi.spyOn(crypto.subtle, "digest").mockImplementation(
    () => new Promise<ArrayBuffer>((resolve) => {
      pending.push(resolve);
    }),
  );

  return {
    digest,
    release: async () => {
      await act(async () => {
        pending.splice(0).forEach((resolve) => resolve(new Uint8Array([1, 2, 3]).buffer));
      });
      await settle();
      await settle();
    },
  };
}

describe("PromptComposer staged-file content dedupe", () => {
  beforeEach(() => {
    mockToastError.mockReset();
    mockAccess.status = "eligible";
    mockAccess.canUpload = true;
    mockAccess.refetch.mockReset().mockImplementation(async () => ({
      data: { state: mockAccess.status },
      isError: false,
    }));
  });

  it("keeps both files when a second selection matches name, size and mtime but has different bytes", async () => {
    const { fileInput } = renderComposerWith();
    const first = makeSameMetadataFile("solid bracket A");
    const second = makeSameMetadataFile("solid bracket B");
    expect(second.size).toBe(first.size);

    const digest = vi.spyOn(crypto.subtle, "digest");

    fireEvent.change(fileInput, { target: { files: [first] } });
    await settle();
    fireEvent.change(fileInput, { target: { files: [second] } });
    await settleDigests([[digest, 2]]);

    expect(stagedChips("bracket.step")).toHaveLength(2);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("keeps both files when one batch holds two same-metadata files with different bytes", async () => {
    const digest = vi.spyOn(crypto.subtle, "digest");
    const { fileInput } = renderComposerWith();

    fireEvent.change(fileInput, {
      target: { files: [makeSameMetadataFile("solid bracket A"), makeSameMetadataFile("solid bracket B")] },
    });
    await settleDigests([[digest, 2]]);

    expect(stagedChips("bracket.step")).toHaveLength(2);
  });

  it("stages one chip when one batch holds two same-metadata File objects with the same bytes", async () => {
    const digest = vi.spyOn(crypto.subtle, "digest");
    const { fileInput } = renderComposerWith();

    fireEvent.change(fileInput, {
      target: { files: [makeSameMetadataFile("solid bracket A"), makeSameMetadataFile("solid bracket A")] },
    });
    await settleDigests([[digest, 2]]);

    expect(stagedChips("bracket.step")).toHaveLength(1);
  });

  it("submits both same-metadata files with different bytes", async () => {
    const { fileInput, onSubmit } = renderComposerWith();
    const first = makeSameMetadataFile("solid bracket A");
    const second = makeSameMetadataFile("solid bracket B");

    const digest = vi.spyOn(crypto.subtle, "digest");

    fireEvent.change(fileInput, { target: { files: [first, second] } });
    await settleDigests([[digest, 2]]);
    expect(stagedChips("bracket.step")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0].files).toEqual([first, second]);
  });

  it("still stages one chip when a separate selection has the same metadata and the same bytes", async () => {
    const digest = vi.spyOn(crypto.subtle, "digest");
    const { fileInput } = renderComposerWith();

    fireEvent.change(fileInput, { target: { files: [makeSameMetadataFile("solid bracket A")] } });
    await settle();
    fireEvent.change(fileInput, { target: { files: [makeSameMetadataFile("solid bracket A")] } });
    await settleDigests([[digest, 2]]);

    expect(stagedChips("bracket.step")).toHaveLength(1);
  });

  it("does not read file contents when the metadata differs", async () => {
    const digest = vi.spyOn(crypto.subtle, "digest");
    const { fileInput } = renderComposerWith();

    fireEvent.change(fileInput, {
      target: { files: [makeStepFile("bracket.step"), makeStepFile("bracket.step", SHARED_LAST_MODIFIED + 1)] },
    });
    fireEvent.change(fileInput, { target: { files: [makeStepFile("housing.step")] } });
    await settle();

    expect(stagedChips("bracket.step")).toHaveLength(2);
    expect(stagedChips("housing.step")).toHaveLength(1);
    expect(digest).not.toHaveBeenCalled();
  });

  it("keeps a same-metadata file when its contents cannot be digested", async () => {
    const digest = vi.spyOn(crypto.subtle, "digest").mockRejectedValue(new Error("NotReadableError"));
    const { fileInput } = renderComposerWith();

    fireEvent.change(fileInput, { target: { files: [makeSameMetadataFile("solid bracket A")] } });
    await settle();
    // Same bytes, but without a digest the composer cannot prove it, so it must keep the file.
    fireEvent.change(fileInput, { target: { files: [makeSameMetadataFile("solid bracket A")] } });
    await settleDigests([[digest, 2]]);

    expect(stagedChips("bracket.step")).toHaveLength(2);
  });

  it("keeps a same-metadata file when reading its bytes fails", async () => {
    const digest = vi.spyOn(crypto.subtle, "digest");
    const { fileInput } = renderComposerWith();
    const unreadable = new File(["solid bracket A"], "bracket.step", {
      type: "model/step",
      lastModified: SHARED_LAST_MODIFIED,
    });
    const readBytes = vi.fn().mockRejectedValue(new Error("NotReadableError"));
    Object.defineProperty(unreadable, "arrayBuffer", { value: readBytes });

    fireEvent.change(fileInput, { target: { files: [makeSameMetadataFile("solid bracket A")] } });
    await settle();
    fireEvent.change(fileInput, { target: { files: [unreadable] } });
    // Only the readable staged file reaches SubtleCrypto; the unreadable one fails before it.
    await settleDigests([[readBytes, 1], [digest, 1]]);

    expect(stagedChips("bracket.step")).toHaveLength(2);
  });

  it("shows and submits a colliding file while its digest runs, and does not restage it after clear", async () => {
    const digests = holdDigests();
    const onSubmit = vi.fn(async ({ clear }: { prompt: string; files: File[]; clear: () => void }) => {
      clear();
    });
    const { fileInput } = renderComposerWith({ onSubmit });
    const first = makeSameMetadataFile("solid bracket A");
    const second = makeSameMetadataFile("solid bracket A");

    fireEvent.change(fileInput, { target: { files: [first] } });
    await settle();
    fireEvent.change(fileInput, { target: { files: [second] } });
    // Digests run one at a time, so only the first is in flight while it is held open.
    await waitFor(() => expect(digests.digest).toHaveBeenCalledTimes(1));

    // Both chips are visible while the digest is held open.
    expect(stagedChips("bracket.step")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0].files).toEqual([first, second]);
    await waitFor(() => expect(stagedChips("bracket.step")).toHaveLength(0));

    await digests.release();
    await waitFor(() => expect(digests.digest).toHaveBeenCalledTimes(2));
    await digests.release();

    expect(stagedChips("bracket.step")).toHaveLength(0);
  });

  it("reads the bytes of colliding files one file at a time", async () => {
    const reads: Array<{ file: File; resolve: () => void }> = [];
    // Each read stays pending until the test resolves it, like a slow read of a large file.
    const makeHeldReadFile = (contents: string) => {
      const file = new File([contents], "bracket.step", { type: "model/step", lastModified: SHARED_LAST_MODIFIED });
      const readBytes = vi.fn(
        () => new Promise<ArrayBuffer>((resolve) => {
          reads.push({ file, resolve: () => resolve(new TextEncoder().encode(contents).buffer) });
        }),
      );
      Object.defineProperty(file, "arrayBuffer", { value: readBytes });
      return { file, readBytes };
    };
    const { file: first, readBytes: readFirst } = makeHeldReadFile("solid bracket A");
    const { file: second, readBytes: readSecond } = makeHeldReadFile("solid bracket B");
    const { fileInput } = renderComposerWith();

    fireEvent.change(fileInput, { target: { files: [first, second] } });
    await waitFor(() => expect(reads).toHaveLength(1));
    await settle();
    await settle();

    // While one whole-file read is pending, the other file's bytes are not requested.
    expect(readFirst.mock.calls.length + readSecond.mock.calls.length).toBe(1);
    expect(reads).toHaveLength(1);
    const [pendingRead] = reads;

    await act(async () => {
      pendingRead.resolve();
    });
    await waitFor(() => expect(reads).toHaveLength(2));
    expect(reads[1].file).not.toBe(pendingRead.file);
    expect(readFirst).toHaveBeenCalledTimes(1);
    expect(readSecond).toHaveBeenCalledTimes(1);

    await act(async () => {
      reads[1].resolve();
    });
    await settle();
    await settle();

    // Different bytes, so both files stay staged once the serialized digests finish.
    expect(stagedChips("bracket.step")).toHaveLength(2);
  });
});

describe("PromptComposer drawing pairing notice", () => {
  beforeEach(() => {
    mockToastError.mockReset();
    mockAccess.status = "eligible";
    mockAccess.canUpload = true;
    mockAccess.refetch.mockReset().mockImplementation(async () => ({
      data: { state: mockAccess.status },
      isError: false,
    }));
  });

  function pdf(name: string) {
    return withReadableBytes(new File(["%PDF"], name, { type: "application/pdf" }), "%PDF");
  }

  it("shows the notice for a staged drawing with no matching part and still submits", async () => {
    const { fileInput, onSubmit } = renderComposerWith();

    fireEvent.change(fileInput, { target: { files: [makeStepFile("PN.step"), pdf("PN Rev 02.pdf")] } });
    await settle();

    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("PN Rev 02.pdf");
    expect(notice).toHaveTextContent("PN.step");

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await settle();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0].files).toHaveLength(2);
  });

  it("hides the notice when the staged part and drawing names match ignoring punctuation", async () => {
    const { fileInput } = renderComposerWith();

    fireEvent.change(fileInput, { target: { files: [makeStepFile("My Part_01.step"), pdf("my-part-01.pdf")] } });
    await settle();

    expect(stagedChips("My Part_01.step")).toHaveLength(1);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("clears the notice when the unpaired drawing is removed", async () => {
    const { fileInput } = renderComposerWith();

    fireEvent.change(fileInput, { target: { files: [makeStepFile("PN.step"), pdf("PN Rev 02.pdf")] } });
    await settle();
    expect(screen.getByRole("status")).not.toBeEmptyDOMElement();

    fireEvent.click(screen.getByRole("button", { name: "Remove PN Rev 02.pdf" }));

    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("keeps one status container while the notice appears and clears", async () => {
    const { fileInput } = renderComposerWith();
    const container = screen.getByRole("status");
    expect(container).toBeEmptyDOMElement();

    fireEvent.change(fileInput, { target: { files: [makeStepFile("PN.step"), pdf("PN Rev 02.pdf")] } });
    await settle();

    expect(screen.getByRole("status")).toBe(container);
    expect(container).toHaveTextContent("PN Rev 02.pdf");
  });
});
