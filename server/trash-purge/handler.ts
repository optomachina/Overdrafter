import { constantTimeEqual } from "../mobile-auth/crypto.js";

const CLEANUP_BATCH = 20;

type CleanupRow = { id: number; bucket: string; path: string };

export type CleanupClient = {
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
  storage: { from: (bucket: string) => { remove: (paths: string[]) => PromiseLike<{ error: { message?: string; statusCode?: string | number; status?: number } | null }> } };
};

export function createTrashPurgeHandler(config: { secret?: string; client: () => CleanupClient; now?: () => number }) {
  return async (request: Request): Promise<Response> => {
    if (!config.secret || !constantTimeEqual(`Bearer ${config.secret}`, request.headers.get("authorization") ?? "")) {
      return new Response("Unauthorized", { status: 401 });
    }
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
    try {
      const client = config.client();
      const now = config.now ?? Date.now;
      const deadline = now() + 20_000;
      let purgeFailed = false;
      for (let batch = 0; batch < 40 && now() < deadline; batch++) {
        let result: Awaited<ReturnType<CleanupClient["rpc"]>>;
        try {
          result = await client.rpc("purge_expired_trash", { p_limit: 50 });
        } catch {
          purgeFailed = true;
          break;
        }
        if (result.error) { purgeFailed = true; break; }
        const data = result.data as { deletedJobIds: string[]; deletedProjectIds: string[]; failures: unknown[] };
        if (data.failures.length) purgeFailed = true;
        if (data.deletedJobIds.length < 50 && data.deletedProjectIds.length < 50) break;
      }
      // Claim small batches only while time remains, and attempt every claimed row, so
      // claim attempts are never spent on rows the run did not try to remove.
      let removed = 0;
      let failedCount = 0;
      for (let batch = 0; batch < 10 && now() < deadline; batch++) {
        const claimed = await client.rpc("claim_storage_cleanup", { p_limit: CLEANUP_BATCH });
        if (claimed.error) throw new Error("claim failed");
        const rows = (claimed.data ?? []) as CleanupRow[];
        if (rows.length === 0) break;
        const done: number[] = [];
        const failed: { id: number; error: string }[] = [];
        const referenced: number[] = [];
        for (const row of rows) {
          try {
            const check = await client.rpc("storage_path_is_referenced", { p_bucket: row.bucket, p_path: row.path });
            if (check.error || typeof check.data !== "boolean") {
              failed.push({ id: row.id, error: "Reference check failed" });
              continue;
            }
            if (check.data) { referenced.push(row.id); continue; }
            const result = await client.storage.from(row.bucket).remove([row.path]);
            if (result.error && String(result.error.statusCode ?? result.error.status) !== "404") {
              failed.push({ id: row.id, error: "Storage removal failed" });
            } else done.push(row.id);
          } catch {
            failed.push({ id: row.id, error: "Storage removal failed" });
          }
        }
        const completed = await client.rpc("complete_storage_cleanup", { p_done: done, p_failed: failed, p_referenced: referenced });
        if (completed.error) throw new Error("completion failed");
        removed += done.length;
        failedCount += failed.length;
        if (rows.length < CLEANUP_BATCH) break;
      }
      return Response.json({ removed, failed: failedCount, purgeFailed }, { status: failedCount || purgeFailed ? 500 : 200 });
    } catch {
      return new Response("Trash cleanup failed", { status: 500 });
    }
  };
}
