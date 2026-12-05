// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { CAD_IMPORT_MAX_SOURCE_BYTES, CadImportSourceTooLargeError } from "./limits.js";
import { createSupabaseCadImportPorts, fetchCapped } from "./supabase-ports.js";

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
        download: () => { throw new Error("whole-object download must not be used"); },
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
  it("streams an existing upload in chunks and accepts it only when its hash matches", async () => {
    const { client, stored } = fakeClient({});
    const size = 1024 * 1024;
    const bytes = new Uint8Array(size).fill(42);
    const chunkSize = 16 * 1024;
    const chunkSizes: number[] = [];
    let pulls = 0;
    const fetchImpl = (async (url: string) => {
      const path = new URL(url).pathname.replace("/object/sign/", "");
      const existing = stored.get(path)!;
      let offset = 0;
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset === existing.length) return controller.close();
          const chunk = existing.subarray(offset, offset + chunkSize);
          offset += chunk.length;
          pulls += 1;
          chunkSizes.push(chunk.byteLength);
          controller.enqueue(chunk);
        },
      }, { highWaterMark: 0 }), { headers: { "content-length": String(existing.length) } });
    }) as typeof fetch;
    const ports = createSupabaseCadImportPorts(client, {
      fetch: fetchImpl,
      allocateDownloadBuffer: () => { throw new Error("conflict verification must not allocate a download buffer"); },
    });
    await ports.upload("job-files", "a/b", bytes);
    await expect(ports.upload("job-files", "a/b", bytes)).resolves.toBeUndefined();
    expect(pulls).toBe(size / chunkSize);
    expect(Math.max(...chunkSizes)).toBe(chunkSize);
    stored.set("a/c", new Uint8Array(size).fill(43));
    await expect(ports.upload("job-files", "a/c", bytes)).rejects.toThrow("A different file already exists at a/c.");
    stored.set("a/d", new Uint8Array(size + 1));
    await expect(ports.upload("job-files", "a/d", bytes)).rejects.toThrow("A different file already exists at a/d.");
  });

  it("aborts conflict verification when an unknown-length object exceeds the member size", async () => {
    const { client, stored } = fakeClient({ stored: new Map([["a/b", new Uint8Array(8)]]) });
    let cancelled = false;
    const fetchImpl = (async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(4)); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 }))) as typeof fetch;
    const ports = createSupabaseCadImportPorts(client, { fetch: fetchImpl });
    await expect(ports.upload("job-files", "a/b", new Uint8Array(8))).rejects.toThrow("A different file already exists at a/b.");
    expect(cancelled).toBe(true);
  });

  it("logs the sizes when an existing object is larger than the new bytes, then refuses it", async () => {
    const { client, stored } = fakeClient({ stored: new Map([["a/b", new Uint8Array(12)]]) });
    const fetchImpl = (async () => new Response(stored.get("a/b")!, { headers: { "content-length": "12" } })) as typeof fetch;
    const ports = createSupabaseCadImportPorts(client, { fetch: fetchImpl });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(ports.upload("job-files", "a/b", new Uint8Array(8))).rejects.toThrow("A different file already exists at a/b.");
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]![0]);
      expect(JSON.parse(line)).toEqual({
        service: "overdrafter-cad-worker",
        source: "cad_import.upload_existing_size_differs",
        existingBytesAtLeast: 12,
        newBytes: 8,
      });
      expect(line).not.toContain("storage.test");
      expect(line).not.toContain("token");
    } finally {
      warn.mockRestore();
    }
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
    function streamingFetch(options: { total?: number; contentLength?: number; status?: number; chunkSize?: number } = {}) {
      const chunk = options.chunkSize ?? chunkSize;
      const seen = { urls: [] as string[], pulled: 0, pulledBytes: 0, aborted: false, cancelled: false };
      const fetchImpl = (async (url: string, init?: RequestInit) => {
        seen.urls.push(url);
        init?.signal?.addEventListener("abort", () => {
          seen.aborted = true;
        });
        const body = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              const left = options.total === undefined ? chunk : Math.min(chunk, options.total - seen.pulledBytes);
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

    it("aborts a stream as soon as it passes the cap", async () => {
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

    it("aborts a body longer than its declared Content-Length", async () => {
      const { fetchImpl, seen } = streamingFetch({ total: 4 * chunkSize, contentLength: 2 * chunkSize });
      const error = await portsWith(fetchImpl)
        .download("job-files", "a/b.zip")
        .catch((e: unknown) => e as Error);
      expect(error.message).toBe(`The package download was longer than its declared ${2 * chunkSize} bytes.`);
      expect(seen.aborted).toBe(true);
      expect(seen.pulled).toBe(3);
    });

    it("refuses a body shorter than its declared Content-Length", async () => {
      const { fetchImpl } = streamingFetch({ total: chunkSize, contentLength: 2 * chunkSize });
      const error = await portsWith(fetchImpl)
        .download("job-files", "a/b.zip")
        .catch((e: unknown) => e as Error);
      expect(error.message).toBe(`The package download ended after ${chunkSize} of its declared ${2 * chunkSize} bytes.`);
    });

    it("asks for an uncompressed transfer so Content-Length is the body's length", async () => {
      let sent: Headers | null = null;
      const { fetchImpl } = streamingFetch({ total: chunkSize, contentLength: chunkSize });
      const spy = (async (url: string, init?: RequestInit) => {
        sent = new Headers(init?.headers);
        return fetchImpl(url, init);
      }) as typeof fetch;
      await portsWith(spy).download("job-files", "a/b.zip");
      expect(sent!.get("accept-encoding")).toBe("identity");
    });

    it("grows to fit a body of unknown length and returns only the received bytes", async () => {
      const total = 3 * cap + chunkSize;
      const { fetchImpl } = streamingFetch({ total });
      const ports = createSupabaseCadImportPorts(fakeClient({}).client, { maxSourceBytes: 8 * cap, fetch: fetchImpl });
      const bytes = await ports.download("job-files", "a/b.zip");
      expect(bytes.byteLength).toBe(total);
      for (let chunk = 0; chunk < total / chunkSize; chunk += 1) {
        expect(bytes[chunk * chunkSize]).toBe(chunk + 1);
        expect(bytes[chunk * chunkSize + chunkSize - 1]).toBe(chunk + 1);
      }
      // The buffer doubled to 4 MiB; the result is a view of the filled part, not a copy.
      expect(bytes.buffer.byteLength).toBe(4 * cap);
    });

    it("uses the size hint for a body without a Content-Length", async () => {
      const total = 3 * chunkSize;
      const { fetchImpl } = streamingFetch({ total });
      const bytes = await portsWith(fetchImpl).download("job-files", "a/b.zip", total);
      expect(bytes.byteLength).toBe(total);
      expect(bytes.buffer.byteLength).toBe(total);
      expect(bytes[total - 1]).toBe(3);
    });

    it("allocates one Content-Length buffer and copies each chunk before reading the next", async () => {
      const body = 15 * 1024 * KiB;
      const chunk = 256 * KiB;
      const allocations: Uint8Array[] = [];
      let pulled = 0;
      const fetchImpl = (async () => new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          expect(allocations.map((buffer) => buffer.byteLength)).toEqual([body]);
          if (pulled > 0) {
            // The previous chunk is already in the destination before another is requested.
            expect(allocations[0][(pulled - 1) * chunk]).toBe(pulled);
            expect(allocations[0][pulled * chunk - 1]).toBe(pulled);
          }
          if (pulled === body / chunk) return controller.close();
          pulled += 1;
          controller.enqueue(new Uint8Array(chunk).fill(pulled));
        },
      }, { highWaterMark: 0 }), { headers: { "content-length": String(body) } })) as typeof fetch;
      const bytes = await fetchCapped(fetchImpl, "https://storage.test/object", body, null, (size) => {
        const buffer = new Uint8Array(size);
        allocations.push(buffer);
        return buffer;
      });
      expect(allocations.map((buffer) => buffer.byteLength)).toEqual([body]);
      expect(bytes).toBe(allocations[0]);
      expect(pulled).toBe(body / chunk);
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
