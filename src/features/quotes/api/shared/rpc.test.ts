import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { PostgrestSingleResponse } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

let callRpc: typeof import("./rpc")["callRpc"];
let callUntypedRpc: typeof import("./rpc")["callUntypedRpc"];
let untypedSupabase: typeof import("./rpc")["untypedSupabase"];

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn(), functions: { invoke: vi.fn() } },
}));

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(0);
  ({ callRpc, callUntypedRpc, untypedSupabase } = await import("./rpc"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("RPC timeout handling", () => {
  it("should timeout callUntypedRpc after 30 seconds by default", async () => {
    const slowRpcPromise = new Promise<PostgrestSingleResponse<unknown>>(() => {
      // Never resolves
    });

    vi.spyOn(untypedSupabase, "rpc").mockReturnValue(slowRpcPromise);

    const callPromise = callUntypedRpc("api_slow_function", { arg: "value" });

    // Fast-forward time by 30 seconds
    vi.advanceTimersByTime(30_000);

    await expect(callPromise).rejects.toThrow("RPC call to api_slow_function timed out after 30000ms");
  });

  it("should not timeout if RPC completes before timeout", async () => {
    const successResponse: PostgrestSingleResponse<string> = {
      data: "success",
      error: null,
      count: null,
      status: 200,
      statusText: "OK",
    };

    const fastRpcPromise = Promise.resolve(successResponse);

    vi.spyOn(untypedSupabase, "rpc").mockReturnValue(fastRpcPromise);

    const callPromise = callUntypedRpc("api_fast_function", { arg: "value" });

    // Fast-forward time by only 1 second
    vi.advanceTimersByTime(1_000);

    const result = await callPromise;
    expect(result.data).toBe("success");
    expect(result.error).toBeNull();
  });

  it("should allow RPC errors to propagate normally", async () => {
    const errorResponse: PostgrestSingleResponse<unknown> = {
      data: null,
      error: {
        name: "PostgrestError",
        message: "Database error",
        details: "Table not found",
        hint: null,
        code: "42P01",
      },
      count: null,
      status: 400,
      statusText: "Bad Request",
    };

    const errorRpcPromise = Promise.resolve(errorResponse);

    vi.spyOn(untypedSupabase, "rpc").mockReturnValue(errorRpcPromise);

    const result = await callUntypedRpc("api_error_function");

    expect(result.error).not.toBeNull();
    expect(result.error?.message).toBe("Database error");
  });

  it("should handle multiple concurrent RPC calls with independent timeouts", async () => {
    const slowPromise = new Promise<PostgrestSingleResponse<unknown>>(() => {
      // Never resolves
    });

    const fastPromise = Promise.resolve<PostgrestSingleResponse<string>>({
      data: "fast",
      error: null,
      count: null,
      status: 200,
      statusText: "OK",
    });

    const rpcSpy = vi.spyOn(untypedSupabase, "rpc");
    rpcSpy.mockReturnValueOnce(slowPromise).mockReturnValueOnce(fastPromise);

    const slowCall = callUntypedRpc("api_slow");
    const fastCall = callUntypedRpc("api_fast");

    // Fast call should complete
    vi.advanceTimersByTime(1_000);
    const fastResult = await fastCall;
    expect(fastResult.data).toBe("fast");

    // Slow call should timeout
    vi.advanceTimersByTime(29_000);
    await expect(slowCall).rejects.toThrow("RPC call to api_slow timed out after 30000ms");
  });
});

describe.each(["typed", "untyped"] as const)("%s RPC worker wake", (kind) => {
  const successResponse: PostgrestSingleResponse<number> = {
    data: 1,
    error: null,
    count: null,
    status: 200,
    statusText: "OK",
  };
  const submit = () => kind === "typed"
    ? callRpc("api_request_extraction", { p_job_id: "job-1" })
    : callUntypedRpc("api_request_extraction", { p_job_id: "job-1" });
  const invoke = vi.mocked(supabase.functions.invoke);

  beforeEach(() => {
    vi.stubEnv("VITE_WORKER_WAKE_ON_SUBMIT", "true");
    vi.spyOn(untypedSupabase, "rpc").mockResolvedValue(successResponse);
    invoke.mockResolvedValue({ data: {}, error: null });
  });

  it("wakes once after success and returns the original response", async () => {
    expect(invoke).not.toHaveBeenCalled();
    await expect(submit()).resolves.toBe(successResponse);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("worker-wake", { body: {} });
  });

  it("waits for RPC success before waking", async () => {
    let resolveRpc!: (response: PostgrestSingleResponse<number>) => void;
    vi.mocked(untypedSupabase.rpc).mockReturnValue(new Promise((resolve) => {
      resolveRpc = resolve;
    }));
    const result = submit();
    await Promise.resolve();
    expect(invoke).not.toHaveBeenCalled();
    resolveRpc(successResponse);
    await expect(result).resolves.toBe(successResponse);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("does not wake on an RPC error response", async () => {
    const response: PostgrestSingleResponse<unknown> = {
      data: null,
      error: { name: "PostgrestError", message: "Failed", details: "", hint: "", code: "XX000" },
      count: null,
      status: 400,
      statusText: "Bad Request",
    };
    vi.mocked(untypedSupabase.rpc).mockResolvedValue(response);
    await expect(submit()).resolves.toBe(response);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not wake on an RPC rejection", async () => {
    const error = new Error("RPC failed");
    vi.mocked(untypedSupabase.rpc).mockRejectedValue(error);
    await expect(submit()).rejects.toBe(error);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not wake on timeout, even if the RPC later succeeds", async () => {
    let resolveRpc!: (response: PostgrestSingleResponse<number>) => void;
    vi.mocked(untypedSupabase.rpc).mockReturnValue(new Promise((resolve) => {
      resolveRpc = resolve;
    }));
    const result = submit();
    const assertion = expect(result).rejects.toThrow("timed out after 30000ms");
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    resolveRpc(successResponse);
    await Promise.resolve();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not wake when disabled", async () => {
    vi.stubEnv("VITE_WORKER_WAKE_ON_SUBMIT", "false");
    await expect(submit()).resolves.toBe(successResponse);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("debounces successful submissions across ten seconds", async () => {
    await submit();
    await vi.advanceTimersByTimeAsync(9_999);
    await submit();
    expect(invoke).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await submit();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("returns without waiting for the wake invocation", async () => {
    invoke.mockReturnValue(new Promise(() => undefined));
    await expect(submit()).resolves.toBe(successResponse);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("preserves RPC success when the wake invocation rejects", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    invoke.mockRejectedValue(new Error("Sensitive wake failure payload"));
    await expect(submit()).resolves.toBe(successResponse);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledExactlyOnceWith("worker wake request failed");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Sensitive wake failure payload");
  });

  it("preserves RPC success when the wake invocation throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    invoke.mockImplementation(() => {
      throw new Error("Sensitive wake failure payload");
    });
    await expect(submit()).resolves.toBe(successResponse);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledExactlyOnceWith("worker wake request failed");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Sensitive wake failure payload");
  });

  it.each([
    ["api_request_quotes", { p_job_ids: ["job-1"] as string[] }],
    ["api_enqueue_debug_vendor_quote", {
      p_part_id: "part-1",
      p_quote_run_id: "run-1",
      p_requested_quantity: 1,
      p_vendor: "xometry",
    }],
    ["api_request_manual_quote", { p_job_id: "job-1" }],
    ["api_request_manual_quotes", { p_job_ids: ["job-1"] as string[] }],
  ] as const)("does not wake for removed RPC %s", async (fn, args) => {
    const result = kind === "typed"
      ? callRpc(fn, args)
      : callUntypedRpc(fn, args);
    await expect(result).resolves.toBe(successResponse);
    expect(invoke).not.toHaveBeenCalled();
  });

  if (kind === "untyped") {
    it("wakes after an untyped export marking rescan succeeds", async () => {
      await expect(callUntypedRpc("api_request_export_marking_rescan", { p_job_id: "job-1" }))
        .resolves.toBe(successResponse);
      expect(invoke).toHaveBeenCalledExactlyOnceWith("worker-wake", { body: {} });
    });
  }

  it("does not wake for a non-allowlisted RPC", async () => {
    const read = kind === "typed"
      ? callRpc("api_get_quote_access", { p_job_id: "job-1" })
      : callUntypedRpc("api_get_quote_access", { p_job_id: "job-1" });
    await expect(read).resolves.toBe(successResponse);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("selection RPC outcomes", () => {
  const job = "35000000-0000-4000-8000-000000000011";
  const select = () => callRpc("api_set_job_selected_vendor_quote_offer", {
    p_job_id: job, p_vendor_quote_offer_id: null,
  });
  const published = () => callRpc("api_select_quote_option", {
    p_package_id: "package", p_option_id: "option", p_note: null,
  });

  it.each([["legacy", select], ["published", published]] as const)(
    "waits for a real %s reply beyond 30 seconds", async (_name, submit) => {
      const success = { data: job, error: null, count: null, status: 200, statusText: "OK" };
      const rpc = new Promise<typeof success>((resolve) => {
        setTimeout(() => resolve(success), 35_000);
      });
      vi.spyOn(untypedSupabase, "rpc").mockReturnValueOnce(rpc);
      const done = vi.fn();
      const result = submit().then(done, done);
      await vi.advanceTimersByTimeAsync(30_001);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5_000);
      await result;
      expect(done).toHaveBeenCalledWith(success);
    },
  );

  it.each([0, 408, 502, 503, 504])("holds an ambiguous status %s", async (status) => {
    vi.spyOn(untypedSupabase, "rpc").mockResolvedValue({
      data: null, error: { code: "P0001", message: "No response", details: "", hint: "", name: "Error" },
      count: null, status, statusText: "No response",
    } as PostgrestSingleResponse<unknown>);
    await expect(select()).rejects.toThrow("could not be confirmed");
    await expect(published()).rejects.toThrow("could not be confirmed");
  });

  it.each([[499, "ERROR"], [429, "12345"], [400, "ERROR"], [403, "P0001"]] as const)(
    "does not interpret a gateway %i %s as a terminal rejection", async (status, code) => {
      vi.spyOn(untypedSupabase, "rpc").mockResolvedValue({
        data: null, error: { code, message: "Unknown", details: "", hint: "", name: "Error" },
        count: null, status, statusText: "Unknown",
      } as PostgrestSingleResponse<unknown>);
      await expect(select()).rejects.toThrow("could not be confirmed");
    },
  );

  it("preserves a real SQL rejection and holds wrong jobs and missing responses", async () => {
    const reject = { data: null, error: { code: "P0001", message: "Quote expired", details: "", hint: "", name: "Error" },
      count: null, status: 400, statusText: "Bad Request" } as PostgrestSingleResponse<unknown>;
    vi.spyOn(untypedSupabase, "rpc").mockResolvedValueOnce(reject)
      .mockResolvedValueOnce({ data: "35000000-0000-4000-8000-000000000099", error: null, count: null, status: 200, statusText: "OK" })
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(published()).resolves.toEqual(reject);
    await expect(select()).rejects.toThrow("could not be confirmed");
    await expect(published()).rejects.toThrow("could not be confirmed");
  });
});
