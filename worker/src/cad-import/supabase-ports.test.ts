// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { CAD_IMPORT_MAX_SOURCE_BYTES, CadImportSourceTooLargeError } from "./limits.js";
import { createSupabaseCadImportPorts } from "./supabase-ports.js";

/** Just the storage and query calls these ports use. */
function fakeClient(options: {
  stored?: Map<string, Uint8Array>;
  rows?: Array<{ id: string; item_id: string; geometry_signature: string }>;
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
        createSignedUrl: async (path: string, expiresIn: number) => ({
          data: { signedUrl: `https://storage.test/object/sign/${path}?token=secret-token&expires=${expiresIn}` },
          error: null,
        }),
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

  describe("download", () => {
    const KiB = 1024;
    const cap = 1024 * KiB;
    const chunkSize = 64 * KiB;

    /**
     * A fake fetch whose body streams `total` bytes (endless when omitted) in 64 KiB chunks, one per
     * pull, and records how many chunks it handed out and whether the request was aborted.
     */
    function streamingFetch(options: { total?: number; contentLength?: number; status?: number } = {}) {
      const seen = { urls: [] as string[], pulled: 0, pulledBytes: 0, aborted: false, cancelled: false };
      const fetchImpl = (async (url: string, init?: RequestInit) => {
        seen.urls.push(url);
        init?.signal?.addEventListener("abort", () => {
          seen.aborted = true;
        });
        const body = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              const left = options.total === undefined ? chunkSize : Math.min(chunkSize, options.total - seen.pulledBytes);
              if (left <= 0) return controller.close();
              seen.pulled += 1;
              seen.pulledBytes += left;
              controller.enqueue(new Uint8Array(left).fill(seen.pulled));
            },
            cancel() {
              seen.cancelled = true;
            },
          },
          { highWaterMark: 0 },
        );
        const headers = options.contentLength === undefined ? undefined : { "content-length": String(options.contentLength) };
        return new Response(body, { status: options.status ?? 200, headers });
      }) as typeof fetch;
      return { fetchImpl, seen };
    }

    const portsWith = (fetchImpl: typeof fetch) =>
      createSupabaseCadImportPorts(fakeClient({}).client, { maxSourceBytes: cap, fetch: fetchImpl });

    it("defaults to the 250 MiB cap", async () => {
      const { fetchImpl } = streamingFetch({ total: 0, contentLength: CAD_IMPORT_MAX_SOURCE_BYTES + 1 });
      const error = await createSupabaseCadImportPorts(fakeClient({}).client, { fetch: fetchImpl })
        .download("job-files", "a/b.zip")
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ sizeBytes: CAD_IMPORT_MAX_SOURCE_BYTES + 1, maxBytes: CAD_IMPORT_MAX_SOURCE_BYTES });
    });

    it("aborts a stream as soon as it passes the cap, holding at most the cap plus one chunk", async () => {
      // No Content-Length and an endless body: job_files.size_bytes was missing or understated.
      const { fetchImpl, seen } = streamingFetch();
      const error = await portsWith(fetchImpl)
        .download("job-files", "a/b.zip")
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CadImportSourceTooLargeError);
      expect(error).toMatchObject({ sizeBytes: cap + chunkSize, maxBytes: cap });
      expect(seen.aborted).toBe(true);
      expect(seen.cancelled).toBe(true);
      expect(seen.pulledBytes).toBeLessThanOrEqual(cap + chunkSize);
      expect(seen.pulled).toBe(cap / chunkSize + 1);
      expect(seen.urls).toHaveLength(1);
      expect(String((error as Error).message)).not.toContain("secret-token");
    });

    it("refuses a declared Content-Length over the cap before reading the body", async () => {
      const { fetchImpl, seen } = streamingFetch({ contentLength: cap + 1 });
      const error = await portsWith(fetchImpl)
        .download("job-files", "a/b.zip")
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CadImportSourceTooLargeError);
      expect(error).toMatchObject({ sizeBytes: cap + 1, maxBytes: cap });
      expect(seen.aborted).toBe(true);
      expect(seen.pulled).toBe(0);
    });

    it("returns a body of exactly the cap whole", async () => {
      const { fetchImpl, seen } = streamingFetch({ total: cap, contentLength: cap });
      const bytes = await portsWith(fetchImpl).download("job-files", "a/b.zip");
      expect(bytes.byteLength).toBe(cap);
      expect(bytes[0]).toBe(1);
      expect(bytes[cap - 1]).toBe(cap / chunkSize);
      expect(seen.aborted).toBe(false);
      expect(seen.urls[0]).toMatch(/^https:\/\/storage\.test\/object\/sign\/a\/b\.zip\?/);
    });

    it("never puts the signed URL in a download error", async () => {
      const { fetchImpl } = streamingFetch({ status: 403, total: 0 });
      const httpError = await portsWith(fetchImpl)
        .download("job-files", "a/b.zip")
        .catch((e: unknown) => e as Error);
      expect(httpError.message).toBe("The package could not be downloaded (HTTP 403).");

      const failing = (async (url: string) => {
        throw new TypeError(`fetch failed for ${url}`);
      }) as typeof fetch;
      const networkError = await portsWith(failing)
        .download("job-files", "a/b.zip")
        .catch((e: unknown) => e as Error);
      expect(networkError.message).toBe("The package could not be downloaded (TypeError).");
      expect(networkError.message).not.toContain("secret-token");
    });
  });
});
