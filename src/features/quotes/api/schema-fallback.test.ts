import { describe, expect, it, vi } from "vitest";
import { isMissingSchemaObjectError, withSchemaFallback } from "./schema-fallback";

describe("schema capability fallback", () => {
  it.each([
    { code: "42703", message: "column job_files.step_structure does not exist" },
    { code: "PGRST204", message: "Could not find the 'step_structure' column of 'job_files' in the schema cache" },
    { code: "PGRST202", message: "Could not find the function public.example in the schema cache" },
    { code: "PGRST205", message: "Could not find the table public.example in the schema cache" },
    { code: "42883", message: "function public.example() does not exist" },
    { code: "42P01", message: "relation public.example does not exist" },
    { message: "column job_files.step_structure does not exist" },
    { message: "Could not find the 'step_structure' column of 'job_files' in the schema cache" },
  ])("uses the fallback for missing schema errors", async (error) => {
    const fallback = vi.fn(async () => "fallback");
    await expect(withSchemaFallback(async () => { throw error; }, fallback)).resolves.toBe("fallback");
    expect(fallback).toHaveBeenCalledOnce();
  });

  it.each([
    { code: "42501", message: "permission denied" },
    { message: "Network request failed" },
    { code: "XX000", message: "column example does not exist" },
  ])("propagates unrelated failures", async (error) => {
    const fallback = vi.fn(async () => "fallback");
    await expect(withSchemaFallback(async () => { throw error; }, fallback)).rejects.toBe(error);
    expect(fallback).not.toHaveBeenCalled();
    expect(isMissingSchemaObjectError(error)).toBe(false);
  });
});
