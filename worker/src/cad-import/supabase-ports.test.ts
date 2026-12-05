// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { CAD_IMPORT_MAX_SOURCE_BYTES, CadImportSourceTooLargeError } from "./limits.js";
import { createSupabaseCadImportPorts } from "./supabase-ports.js";

/** Just the storage and query calls these ports use. */
function fakeClient(options: {
  stored?: Map<string, Uint8Array>;
  rows?: Array<{ id: string; item_id: string; geometry_signature: string }>;
  /** What every download answers with, instead of the stored bytes. */
  downloaded?: { size: number; arrayBuffer: () => Promise<ArrayBuffer> };
}) {
  const stored = options.stored ?? new Map<string, Uint8Array>();
  const batches: string[][] = [];
  const client = {
    storage: {
      from: () => ({
        upload: async (path: string, bytes: Uint8Array) => {
          if (stored.has(path)) return { error: { message: "The resource already exists", statusCode: "409" } };
          stored.set(path, bytes);
          return { error: null };
        },
        download: async (path: string) => {
          if (options.downloaded) return { data: options.downloaded, error: null };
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
      };
      return query;
    },
  };
  return { client: client as unknown as SupabaseClient, stored, batches };
}

describe("cad import Supabase ports", () => {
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

  it("refuses a download over the 250 MiB cap without buffering it", async () => {
    let buffered = 0;
    const arrayBuffer = async () => {
      buffered += 1;
      return new ArrayBuffer(0);
    };
    const over = fakeClient({ downloaded: { size: CAD_IMPORT_MAX_SOURCE_BYTES + 1, arrayBuffer } }).client;
    const error = await createSupabaseCadImportPorts(over).download("job-files", "a/b.zip").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CadImportSourceTooLargeError);
    expect(error).toMatchObject({ sizeBytes: CAD_IMPORT_MAX_SOURCE_BYTES + 1, maxBytes: CAD_IMPORT_MAX_SOURCE_BYTES });
    expect(buffered).toBe(0);

    const atCap = fakeClient({ downloaded: { size: CAD_IMPORT_MAX_SOURCE_BYTES, arrayBuffer } }).client;
    await expect(createSupabaseCadImportPorts(atCap).download("job-files", "a/b.zip")).resolves.toBeInstanceOf(Uint8Array);
    expect(buffered).toBe(1);
  });
});
