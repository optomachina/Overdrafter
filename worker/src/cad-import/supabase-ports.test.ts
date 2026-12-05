// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { createSupabaseCadImportPorts } from "./supabase-ports.js";

/** Just the storage and query calls these ports use. */
function fakeClient(options: {
  stored?: Map<string, Uint8Array>;
  rows?: Array<{ id: string; item_id: string; geometry_signature: string }>;
  /** Storage paths job files reference. */
  linked?: string[];
  removeError?: Error;
  rpcResponse?: { data: unknown; error: unknown };
}) {
  const stored = options.stored ?? new Map<string, Uint8Array>();
  const batches: string[][] = [];
  const removes: string[][] = [];
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      return options.rpcResponse ?? { data: { blockId: "block", resolved: false }, error: null };
    },
    storage: {
      from: () => ({
        upload: async (path: string, bytes: Uint8Array) => {
          if (stored.has(path)) return { error: { message: "The resource already exists", statusCode: "409" } };
          stored.set(path, bytes);
          return { error: null };
        },
        remove: async (paths: string[]) => {
          removes.push(paths);
          if (options.removeError) return { data: null, error: options.removeError };
          for (const path of paths) stored.delete(path);
          return { data: [], error: null };
        },
        list: async (folder: string, page: { offset: number; limit: number }) => {
          const prefix = `${folder}/`;
          const entries = new Map<string, { name: string; id: string | null }>();
          for (const path of stored.keys()) {
            if (!path.startsWith(prefix)) continue;
            const parts = path.slice(prefix.length).split("/");
            const name = parts[0]!;
            entries.set(name, { name, id: parts.length === 1 ? name : null });
          }
          return { data: [...entries.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(page.offset, page.offset + page.limit), error: null };
        },
        download: async (path: string) => {
          const bytes = stored.get(path);
          return bytes ? { data: new Blob([bytes]), error: null } : { data: null, error: new Error("not found") };
        },
      }),
    },
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        in: (_column: string, values: string[]) => {
          batches.push(values);
          return query;
        },
        limit: async () => ({ data: (options.rows ?? []).filter((row) => batches.at(-1)!.includes(row.geometry_signature)), error: null }),
        // The job_files lookup is awaited straight after .in().
        then: (resolve: (value: unknown) => void) =>
          resolve({
            data: (options.linked ?? []).filter((path) => batches.at(-1)!.includes(path)).map((storage_path) => ({ storage_path })),
            error: null,
          }),
      };
      return query;
    },
  };
  return { client: client as unknown as SupabaseClient, stored, batches, removes, rpcCalls };
}

describe("cad import Supabase ports", () => {
  it("records STEP marking hits with the source file and hash, and rejects invalid RPC results", async () => {
    const { client, rpcCalls } = fakeClient({});
    const input = { jobId: "job", jobFileId: "file", patterns: ["itar"], contentSha256: "a".repeat(64) };
    await expect(createSupabaseCadImportPorts(client).recordStepMarkings(input)).resolves.toMatchObject({ resolved: false });
    expect(rpcCalls).toEqual([{ fn: "api_record_export_control_marking_hits", args: {
      p_job_id: "job", p_part_id: null, p_job_file_id: "file", p_source: "step_header", p_patterns: ["itar"], p_content_sha256: input.contentSha256,
    } }]);
    const cleared = fakeClient({ rpcResponse: { data: { blockId: "block", resolved: true }, error: null } });
    await expect(createSupabaseCadImportPorts(cleared.client).recordStepMarkings(input)).resolves.toMatchObject({ resolved: true });
    const invalid = fakeClient({ rpcResponse: { data: null, error: null } });
    await expect(createSupabaseCadImportPorts(invalid.client).recordStepMarkings(input)).rejects.toThrow("marking block could not be recorded");
  });
  it("lists every SHA folder and object across storage pages", async () => {
    const paths = Array.from({ length: 205 }, (_, i) => `job/cad-imports/imp/${String(i).padStart(64, "0")}/a1-part.step`);
    paths.push(...Array.from({ length: 105 }, (_, i) => `job/cad-imports/imp/shared/a2-${String(i).padStart(3, "0")}.step`));
    const { client } = fakeClient({ stored: new Map(paths.map((p) => [p, new Uint8Array([1])])) });
    const found = await createSupabaseCadImportPorts(client).listObjects("job-files", "job/cad-imports/imp/");
    expect(found.sort()).toEqual(paths.sort());
  });
  it("accepts an existing upload only when it holds the same bytes", async () => {
    const { client, stored } = fakeClient({});
    const ports = createSupabaseCadImportPorts(client);
    await ports.upload("job-files", "a/b", new TextEncoder().encode("same"));
    await expect(ports.upload("job-files", "a/b", new TextEncoder().encode("same"))).resolves.toBeUndefined();
    stored.set("a/c", new TextEncoder().encode("other"));
    await expect(ports.upload("job-files", "a/c", new TextEncoder().encode("mine"))).rejects.toThrow("different file");
  });

  it("asks for geometry matches in batches of 100 signatures", async () => {
    const signatures = Array.from({ length: 250 }, (_, i) => i.toString(16).padStart(64, "0"));
    const { client, batches } = fakeClient({ rows: [{ id: "v", item_id: "i", geometry_signature: signatures[240]! }] });
    const matches = await createSupabaseCadImportPorts(client).findGeometryMatches("org", signatures);
    expect(batches.map((batch) => batch.length)).toEqual([100, 100, 50]);
    expect(matches).toEqual([{ signature: signatures[240], itemId: "i", itemVersionId: "v" }]);
  });

  it("discards a superseded attempt's unregistered uploads, keeps any a job file references, in batches", async () => {
    const paths = Array.from({ length: 30 }, (_, i) => `job/cad-imports/imp/${String(i).padStart(64, "0")}/a1-p${i}.step`);
    const stored = new Map(paths.map((path) => [path, new Uint8Array([1])]));
    const { client, batches, removes } = fakeClient({ stored, linked: [paths[3]!, paths[27]!] });
    const result = await createSupabaseCadImportPorts(client).discardUploads("job-files", paths);
    expect(batches.map((batch) => batch.length)).toEqual([25, 5]);
    expect(result.kept).toEqual([paths[3], paths[27]]);
    expect(result.removed).toEqual(paths.filter((_, i) => i !== 3 && i !== 27));
    expect(removes.flat()).toEqual(result.removed);
    expect([...stored.keys()]).toEqual([paths[3], paths[27]]);
  });

  it("throws when the delete fails, so the caller reports the leftovers", async () => {
    const { client } = fakeClient({ removeError: new Error("storage down") });
    await expect(createSupabaseCadImportPorts(client).discardUploads("job-files", ["a/b"])).rejects.toThrow("storage down");
  });
});
