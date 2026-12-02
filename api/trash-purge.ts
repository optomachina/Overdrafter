import { createClient } from "@supabase/supabase-js";
import { createMobileAuthUpstreamFetch } from "../server/mobile-auth/upstream-fetch.js";
import { constantTimeEqual } from "../server/mobile-auth/crypto.js";

type CleanupRow = { id: number; bucket: string; path: string };

type CleanupClient = {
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
      for (let batch = 0; batch < 40 && now() < deadline; batch++) {
        const result = await client.rpc("purge_expired_trash", { p_limit: 50 });
        if (result.error) throw new Error("purge failed");
        const data = result.data as { deletedJobIds: string[]; deletedProjectIds: string[]; failures: unknown[] };
        if (data.failures.length) throw new Error("purge failed");
        if (data.deletedJobIds.length < 50 && data.deletedProjectIds.length < 50) break;
      }
      const claimed = await client.rpc("claim_storage_cleanup", { p_limit: 100 });
      if (claimed.error) throw new Error("claim failed");
      const done: number[] = [];
      const failed: { id: number; error: string }[] = [];
      for (const row of claimed.data as CleanupRow[]) {
        if (now() >= deadline) {
          failed.push({ id: row.id, error: "Cleanup deadline reached" });
          continue;
        }
        try {
          const result = await client.storage.from(row.bucket).remove([row.path]);
          if (result.error && String(result.error.statusCode ?? result.error.status) !== "404") {
            failed.push({ id: row.id, error: "Storage removal failed" });
          } else done.push(row.id);
        } catch {
          failed.push({ id: row.id, error: "Storage removal failed" });
        }
      }
      const completed = await client.rpc("complete_storage_cleanup", { p_done: done, p_failed: failed });
      if (completed.error) throw new Error("completion failed");
      return Response.json({ removed: done.length, failed: failed.length }, { status: failed.length ? 500 : 200 });
    } catch {
      return new Response("Trash cleanup failed", { status: 500 });
    }
  };
}

export default {
  fetch: (request: Request) => createTrashPurgeHandler({
    secret: process.env.CRON_SECRET,
    client: () => createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
      global: { fetch: createMobileAuthUpstreamFetch() },
    }) as unknown as CleanupClient,
  })(request),
};
