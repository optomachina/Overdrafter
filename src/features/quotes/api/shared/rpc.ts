import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import type { PostgrestSingleResponse } from "@supabase/supabase-js";
import { UncertainQuoteSave } from "./selection-outcome";
import { requestWorkerWake } from "./worker-wake";

type RpcName = keyof Database["public"]["Functions"];

export const untypedSupabase = supabase as typeof supabase & {
  from: (relation: string) => unknown;
  rpc: (fn: string, args?: Record<string, unknown>) => Promise<PostgrestSingleResponse<unknown>>;
};

const DEFAULT_RPC_TIMEOUT_MS = 30_000;

export class RpcTimeoutError extends Error {
  constructor(
    functionName: string,
    timeoutMs: number,
  ) {
    super(`RPC call to ${functionName} timed out after ${timeoutMs}ms`);
    this.name = "RpcTimeoutError";
  }
}

function withRpcTimeout<T>(
  promise: Promise<T>,
  functionName: string,
  timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      setTimeout(() => {
        reject(new RpcTimeoutError(functionName, timeoutMs));
      }, timeoutMs);
    }),
  ]);
}

export function callRpc<Name extends RpcName>(
  fn: Name,
  ...args: Database["public"]["Functions"][Name]["Args"] extends never
    ? []
    : [args: Database["public"]["Functions"][Name]["Args"]]
): Promise<PostgrestSingleResponse<Database["public"]["Functions"][Name]["Returns"]>> {
  const rpcArgs = args.length > 0 ? args[0] : undefined;
  const rpcPromise = untypedSupabase.rpc(fn, rpcArgs) as unknown as Promise<
    PostgrestSingleResponse<Database["public"]["Functions"][Name]["Returns"]>
  >;
  if (fn === "api_set_job_selected_vendor_quote_offer" || fn === "api_select_quote_option") {
    // A local timeout cannot stop the write on the server. Do not release
    // the next queued choice while the original request is still pending.
    return Promise.resolve(rpcPromise).then((reply) => {
      if (!reply) throw new UncertainQuoteSave();
      const { status, data, error } = reply;
      // Accept the documented SQL rejection shapes only. A gateway can
      // provide its own 4xx JSON body without knowing the transaction result.
      if (data === null && error && typeof error.message === "string" && error.message.trim() &&
          ((status === 400 && error.code === "P0001") || (status === 403 && error.code === "42501"))) {
        return reply;
      }
      if (error || status !== 200 || typeof data !== "string" ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(data)) {
        throw new UncertainQuoteSave();
      }
      if (fn === "api_set_job_selected_vendor_quote_offer" &&
          data !== (rpcArgs as { p_job_id: string }).p_job_id) throw new UncertainQuoteSave();
      return reply;
    }, () => { throw new UncertainQuoteSave(); });
  }
  return withRpcTimeout(rpcPromise, fn as string).then((response) => {
    if (!response.error) {
      requestWorkerWake(fn);
    }
    return response;
  });
}

export function callUntypedRpc(
  fn: string,
  args?: Record<string, unknown>,
): Promise<PostgrestSingleResponse<unknown>> {
  return withRpcTimeout(untypedSupabase.rpc(fn, args), fn).then((response) => {
    if (!response.error) {
      requestWorkerWake(fn);
    }
    return response;
  });
}

export function upsertUntyped(
  relation: string,
  values: Record<string, unknown>,
  options?: { onConflict?: string; ignoreDuplicates?: boolean },
): Promise<{ error: unknown }> {
  return (
    untypedSupabase.from(relation) as unknown as {
      upsert: (
        nextValues: Record<string, unknown>,
        nextOptions?: { onConflict?: string; ignoreDuplicates?: boolean },
      ) => Promise<{ error: unknown }>;
    }
  ).upsert(values, options);
}

export function insertUntyped(
  relation: string,
  values: Record<string, unknown>,
): {
  select: (columns: string) => {
    single: () => Promise<PostgrestSingleResponse<unknown>>;
  };
} {
  return (
    untypedSupabase.from(relation) as unknown as {
      insert: (nextValues: Record<string, unknown>) => {
        select: (columns: string) => {
          single: () => Promise<PostgrestSingleResponse<unknown>>;
        };
      };
    }
  ).insert(values);
}
