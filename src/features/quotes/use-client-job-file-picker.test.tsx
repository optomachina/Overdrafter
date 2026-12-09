import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOUNDING_BETA_SUPPORT_EMAIL } from "./founding-beta-access";
import { useClientJobFilePicker } from "./use-client-job-file-picker";

const mockToastError = vi.hoisted(() => vi.fn());
const mockAccess = vi.hoisted(() => ({
  status: "not_enrolled" as "not_enrolled" | "eligible" | "revoked",
  canUpload: false,
  refetch: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: mockToastError } }));
vi.mock("@/features/quotes/use-founding-beta-access", () => ({
  useFoundingBetaAccess: () => mockAccess,
}));

describe("useClientJobFilePicker Founding Beta guard", () => {
  beforeEach(() => {
    mockToastError.mockReset();
    mockAccess.status = "not_enrolled";
    mockAccess.canUpload = false;
    mockAccess.refetch.mockReset().mockImplementation(async () => ({
      data: { state: mockAccess.status },
      isError: false,
    }));
  });

  it("does not open or hand off files while access is blocked", async () => {
    const onFilesSelected = vi.fn();
    const { result } = renderHook(() => useClientJobFilePicker({
      isSignedIn: true,
      isVerifiedAuth: true,
      organizationId: "org-target",
      userId: "user-1",
      onFilesSelected,
    }));
    const click = vi.fn();
    Object.defineProperty(result.current.inputRef, "current", {
      configurable: true,
      value: { click, value: "" },
    });

    await act(async () => result.current.openFilePicker());
    expect(click).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.handleFileInputChange({
        target: { files: [new File(["part"], "part.step") ] },
      } as never);
    });
    expect(onFilesSelected).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining("An invitation is required"));
  });

  it("rechecks access after selection and catches a revocation", async () => {
    const onFilesSelected = vi.fn();
    mockAccess.status = "eligible";
    mockAccess.canUpload = true;
    const { result, rerender } = renderHook(() => useClientJobFilePicker({
      isSignedIn: true,
      isVerifiedAuth: true,
      organizationId: "org-target",
      userId: "user-1",
      onFilesSelected,
    }));
    const click = vi.fn();
    Object.defineProperty(result.current.inputRef, "current", {
      configurable: true,
      value: { click, value: "" },
    });
    await act(async () => result.current.openFilePicker());
    expect(click).toHaveBeenCalledOnce();

    mockAccess.status = "revoked";
    mockAccess.canUpload = false;
    rerender();
    await act(async () => {
      await result.current.handleFileInputChange({
        target: { files: [new File(["part"], "part.step")] },
      } as never);
    });
    expect(onFilesSelected).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining("uploads are paused"));
  });

  it("does not trust cached eligible data when the access refetch fails", async () => {
    const onFilesSelected = vi.fn();
    mockAccess.status = "eligible";
    mockAccess.canUpload = true;
    mockAccess.refetch.mockResolvedValue({ data: { state: "eligible" }, isError: true });
    const { result } = renderHook(() => useClientJobFilePicker({
      isSignedIn: true,
      isVerifiedAuth: true,
      organizationId: "org-target",
      userId: "user-1",
      onFilesSelected,
    }));
    const click = vi.fn();
    Object.defineProperty(result.current.inputRef, "current", {
      configurable: true,
      value: { click, value: "" },
    });

    await act(async () => result.current.openFilePicker());

    expect(click).not.toHaveBeenCalled();
    expect(onFilesSelected).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining("could not be verified"));
  });

  it("keeps the support email in the not-enrolled upload toast", async () => {
    const { result } = renderHook(() => useClientJobFilePicker({
      isSignedIn: true,
      isVerifiedAuth: true,
      onFilesSelected: vi.fn(),
    }));

    await act(async () => {
      await result.current.handleFileInputChange({
        target: { files: [new File(["part"], "part.step")] },
      } as never);
    });

    expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining(FOUNDING_BETA_SUPPORT_EMAIL));
  });
});

describe("upload interruption and repeated selection", () => {
  const event = (files: File[]) => ({ target: { files } }) as never;
  const options = (onFilesSelected: (files: File[]) => Promise<void>) => ({
    isSignedIn: true, isVerifiedAuth: true, onFilesSelected,
  });

  beforeEach(() => {
    mockToastError.mockReset();
    mockAccess.refetch.mockReset().mockResolvedValue({data: {state: "eligible"}, isError: false});
  });

  it("admits only one pending selection and allows retry after interruption", async () => {
    let rejectUpload!: (error: Error) => void;
    const onFilesSelected = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectUpload = reject; }))
      .mockResolvedValue(undefined);
    const { result } = renderHook(() => useClientJobFilePicker(options(onFilesSelected)));
    const file = new File(["synthetic"], "qa.step");
    let first!: Promise<void>;
    await act(async () => {
      first = result.current.handleFileInputChange(event([file]));
      await result.current.handleFileInputChange(event([file]));
    });
    expect(onFilesSelected).toHaveBeenCalledTimes(1);
    expect(mockAccess.refetch).toHaveBeenCalledTimes(1);
    expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining("already in progress"));
    await act(async () => {
      rejectUpload(new Error("Synthetic interrupted connection"));
      await first;
      await result.current.handleFileInputChange(event([file]));
    });
    expect(onFilesSelected).toHaveBeenCalledTimes(2);
  });

  it("ignores cancellation and empty files but accepts a later valid selection", async () => {
    const onFilesSelected = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useClientJobFilePicker(options(onFilesSelected)));
    await act(async () => {
      await result.current.handleFileInputChange(event([]));
      await result.current.handleFileInputChange(event([new File([], "empty.step")]));
    });
    expect(onFilesSelected).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalledWith("empty.step is empty. Choose a file with content.");
    const valid = new File(["synthetic"], "valid.step");
    await act(async () => result.current.handleFileInputChange(event([valid])));
    expect(onFilesSelected).toHaveBeenCalledWith([valid], []);
  });

  it("toasts the fallback instead of an upload error carrying a token or stack frame", async () => {
    const jwtShaped = ["eyJhbGciOiJub25lIn0", "eyJzdWIiOiJzeW50aGV0aWMifQ", "c3ludGhldGlj"].join(".");
    const onFilesSelected = vi.fn().mockRejectedValue(
      new Error(`Upload rejected for service_role ${jwtShaped}\n    at upload (https://x.invalid/a.js:1:2)`),
    );
    const { result } = renderHook(() => useClientJobFilePicker(options(onFilesSelected)));

    await act(async () => result.current.handleFileInputChange(event([new File(["synthetic"], "leak.step")])));

    expect(onFilesSelected).toHaveBeenCalledOnce();
    expect(mockToastError).toHaveBeenCalledWith("Unable to create a new job right now.");
    const toasted = JSON.stringify(mockToastError.mock.calls);
    for (const sentinel of ["service_role", jwtShaped, "x.invalid/a.js"]) expect(toasted).not.toContain(sentinel);
  });

  it("still toasts a clean upload error verbatim", async () => {
    const onFilesSelected = vi.fn().mockRejectedValue(new Error("Synthetic interrupted connection"));
    const { result } = renderHook(() => useClientJobFilePicker(options(onFilesSelected)));

    await act(async () => result.current.handleFileInputChange(event([new File(["synthetic"], "clean.step")])));

    expect(mockToastError).toHaveBeenCalledWith("Synthetic interrupted connection");
  });
});

describe("existing-part attachment package guard", () => {
  beforeEach(() => {
    mockToastError.mockReset();
    mockAccess.refetch.mockResolvedValue({ data: { state: "eligible" }, isError: false });
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "1");
  });
  afterEach(() => vi.unstubAllEnvs());

  function rawFile(name: string, content: string, large = false) {
    const file = new File([content], name);
    const bytes = new TextEncoder().encode(content);
    Object.defineProperty(file, "slice", { value: (start: number, end: number) => ({ text: async () => content.slice(start, end), arrayBuffer: async () => bytes.slice(start, end).buffer }) });
    if (large) Object.defineProperty(file, "size", { value: 250 * 1024 * 1024 + 1 });
    return file;
  }

  it.each([
    ["part.zip", "PK\u0003\u0004", false, "new-part or composer"],
    ["part.step", "DATA;#1=PRODUCT();#2=PRODUCT();#3=NEXT_ASSEMBLY_USAGE_OCCURRENCE();ENDSEC;", false, "new-part or composer"],
    ["large.zip", "x", true, "250 MiB"],
  ])("refuses %s before attachment upload", async (name, content, large, message) => {
    const upload = vi.fn();
    const { result } = renderHook(() => useClientJobFilePicker({ isSignedIn: true, isVerifiedAuth: true, rejectCadPackages: true, onFilesSelected: upload }));
    await act(async () => result.current.handleFileInputChange({ target: { files: [rawFile(name, content, large)] } } as never));
    expect(upload).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining(message));
  });

  it.each(["1", "0"])("passes a single-part STEP through with flag %s", async (flag) => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", flag);
    const upload = vi.fn();
    const file = rawFile("part.step", "DATA;#1=PRODUCT();ENDSEC;");
    const { result } = renderHook(() => useClientJobFilePicker({ isSignedIn: true, isVerifiedAuth: true, rejectCadPackages: true, onFilesSelected: upload }));
    await act(async () => result.current.handleFileInputChange({ target: { files: [file] } } as never));
    expect(upload).toHaveBeenCalledWith([file], []);
  });

  it("leaves assembly STEP on the old attachment path when disabled", async () => {
    vi.stubEnv("VITE_ENABLE_CAD_PACKAGE_IMPORT", "0");
    const upload = vi.fn();
    const file = rawFile("part.step", "DATA;#1=PRODUCT();#2=PRODUCT();#3=NEXT_ASSEMBLY_USAGE_OCCURRENCE();ENDSEC;");
    const { result } = renderHook(() => useClientJobFilePicker({ isSignedIn: true, isVerifiedAuth: true, rejectCadPackages: true, onFilesSelected: upload }));
    await act(async () => result.current.handleFileInputChange({ target: { files: [file] } } as never));
    expect(upload).toHaveBeenCalledWith([file], []);
  });
});
