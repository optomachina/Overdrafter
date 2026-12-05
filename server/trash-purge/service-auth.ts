import { createClient } from "@supabase/supabase-js";
import { createMobileAuthUpstreamFetch } from "../mobile-auth/upstream-fetch.js";
import type { CleanupClient } from "./handler.js";

type Environment = Record<string, string | undefined>;

// Service-role access for the daily Trash purge cron. Kept under an auth-classified path.
export function createTrashPurgeRuntime(environment: Environment) {
  return {
    secret: environment.CRON_SECRET,
    client: () => createClient(environment.SUPABASE_URL!, environment.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
      global: { fetch: createMobileAuthUpstreamFetch() },
    }) as unknown as CleanupClient,
  };
}
