// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { CadImportCleanupError, sweepUnregisteredUploads } from "./package-import.js";
import { createSupabaseCadImportPorts } from "./supabase-ports.js";

/** Just the storage and query calls these ports use. */
function fakeClient(options: {
  stored?: Map<string, Uint8Array>;
  rows?: Array<{ id: string; item_id: string; geometry_signature: string }>;
  /** Storage paths job files reference. */
  linked?: string[];
  removeError?: Error;
  rpcResponse?: { data: unknown; error: unknown };
  /** Runs before each storage list page is served (another worker writing mid-listing). */
  beforeList?: (folder: string, offset: number) => void;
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
          options.beforeList?.(folder, page.offset);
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

  describe("sweep while other workers write under the import prefix", () => {
    const folder = "job/cad-imports/imp/sha";
    const old = Array.from({ length: 150 }, (_, i) => `${folder}/a1-p${String(i).padStart(3, "0")}.step`);
    const record = { jobId: "job", id: "imp", source: { id: "f", bucket: "job-files", path: "src.step", originalName: "src.step", sizeBytes: null } };
    const setup = (beforeList: (stored: Map<string, Uint8Array>, offset: number, folder: string) => void) => {
      const stored = new Map<string, Uint8Array>(old.map((path) => [path, new Uint8Array([1])]));
      stored.set(`${folder}/a2-current.step`, new Uint8Array([2]));
      const fake = fakeClient({ stored, linked: [old[120]!], beforeList: (at, offset) => beforeList(stored, offset, at) });
      return { ...fake, ports: createSupabaseCadImportPorts(fake.client) };
    };
    const leftovers = (stored: Map<string, Uint8Array>) => [...stored.keys()].filter((path) => /\/a1-/.test(path)).sort();

    it("deletes every unregistered old object when an insert lands before the listing offset", async () => {
      let mutations = 0;
      const { stored, ports } = setup((store, offset, at) => {
        // A newer attempt uploads "a2-0..." mid-listing; it sorts first, shifting later entries back a page.
        if (at === folder && offset === 100 && mutations++ === 0) store.set(`${folder}/a2-0-early.step`, new Uint8Array([3]));
      });
      const removed = await sweepUnregisteredUploads(ports, record, 1);
      expect(leftovers(stored)).toEqual([old[120]]);
      expect(new Set(removed)).toEqual(new Set(old.filter((_, i) => i !== 120)));
      expect(stored.has(`${folder}/a2-current.step`) && stored.has(`${folder}/a2-0-early.step`)).toBe(true);
    });

    it("deletes every unregistered old object when another worker deletes before the listing offset", async () => {
      let mutations = 0;
      const { stored, ports } = setup((store, offset, at) => {
        // Another sweep removes two first-page objects mid-listing: the next page starts two entries
        // late, so one listing never sees old[100] and old[101].
        if (at === folder && offset === 100 && mutations++ === 0) {
          store.delete(old[0]!);
          store.delete(old[1]!);
        }
      });
      await sweepUnregisteredUploads(ports, record, 1);
      expect(leftovers(stored)).toEqual([old[120]]);
      expect(stored.has(`${folder}/a2-current.step`)).toBe(true);
    });

    it("re-lists a listing that found nothing to delete when the prefix changed under it", async () => {
      // Every old object but one is registered; another writer deletes a non-member object that sorts first while
      // the first listing runs, so that listing skips the one unregistered object.
      const stored = new Map<string, Uint8Array>(old.map((path) => [path, new Uint8Array([1])]));
      stored.set(`${folder}/000-scratch.bin`, new Uint8Array([2]));
      let mutations = 0;
      const fake = fakeClient({
        stored,
        linked: old.filter((_, i) => i !== 99),
        beforeList: (at, offset) => {
          if (at === folder && offset === 100 && mutations++ === 0) stored.delete(`${folder}/000-scratch.bin`);
        },
      });
      const removed = await sweepUnregisteredUploads(createSupabaseCadImportPorts(fake.client), record, 1);
      expect(removed).toEqual([old[99]]);
      expect(stored.has(old[99]!)).toBe(false);
    });

    it("gives up with the retryable cleanup error when the prefix never settles", async () => {
      // A stalled old attempt keeps re-uploading the object the sweep just deleted.
      let listings = 0;
      const { stored, ports } = setup((store, offset, at) => {
        if (at === folder && offset === 0) {
          listings += 1;
          store.set(old[5]!, new Uint8Array([1]));
        }
      });
      const error = await sweepUnregisteredUploads(ports, record, 1).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CadImportCleanupError);
      expect(String(error)).toContain("up to 1 unregistered");
      expect(listings).toBe(5);
      expect(leftovers(stored)).toEqual([old[5], old[120]]);
    });
  });
});
