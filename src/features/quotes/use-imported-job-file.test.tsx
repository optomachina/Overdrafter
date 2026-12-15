import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobFileRecord } from "./types";
import { fetchImportedJobFile } from "./api/imported-job-file-api";
import { useImportedJobFile } from "./use-imported-job-file";

const db = vi.hoisted(() => ({ from: vi.fn(), select: vi.fn(), eq: vi.fn(), read: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: db.from } }));
function setup(files: JobFileRecord[] = [], enabled = true) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useImportedJobFile("synthetic-file", files, enabled), { wrapper });
}
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const file = { id: "synthetic-file", original_name: "bracket.sldprt" } as JobFileRecord;
function reply(data: JobFileRecord | null, error: Error | null = null) {
  db.from.mockReturnValue({ select: db.select });
  db.select.mockReturnValue({ eq: db.eq });
  db.eq.mockReturnValue({ maybeSingle: db.read });
  db.read.mockResolvedValue({ data, error });
}

describe("imported preview source lookup", () => {
  it("prefers a file already in the current job without a read", () => {
    const { result } = setup([file]);
    expect(result.current).toBe(file);
    expect(db.from).not.toHaveBeenCalled();
  });
  it("reads reused files by id through the session client", async () => {
    reply(file);
    const { result } = setup();
    await waitFor(() => expect(result.current).toEqual(file));
    expect(db.from).toHaveBeenCalledWith("job_files");
    expect(db.select).toHaveBeenCalledWith("*");
    expect(db.eq).toHaveBeenCalledWith("id", file.id);
    expect(db.read).toHaveBeenCalledTimes(1);
  });
  it.each(["missing", "error"])("returns no preview file when the access-checked lookup is %s", async (kind) => {
    reply(null, kind === "error" ? new Error("Read unavailable") : null);
    const { result } = setup();
    await waitFor(() => expect(db.read).toHaveBeenCalledTimes(1));
    expect(result.current).toBeNull();
    if (kind === "error") await expect(fetchImportedJobFile(file.id)).rejects.toThrow("Read unavailable");
  });
  it("does not read when the feature is disabled", () => {
    const { result } = setup([], false);
    expect(result.current).toBeNull();
    expect(db.from).not.toHaveBeenCalled();
  });
});
