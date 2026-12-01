import { createHash, timingSafeEqual } from "node:crypto";
import { droppedReferences, exportedConfiguration, record, referencedByMap, referenceName, stepPath, validId, validWorker } from "./contract.js";
import { ResolutionUnavailableError } from "./resolve.js";
import type { NativeConversionRuntime } from "./service-auth.js";

export function createNativeConversionHandler(runtime: NativeConversionRuntime) {
  return async (request: Request): Promise<Response> => {
    const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
    if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
    const action = new URL(request.url).searchParams.get("action");
    if (action !== "claim" && action !== "complete" && action !== "fail" && action !== "resolve") return reply({ error: "invalid_action" }, 400);
    if (!runtime.configured) return reply({ error: "converter_not_configured" }, 503);
    const authorization = request.headers.get("authorization") ?? "";
    const match = /^Bearer (.+)$/.exec(authorization);
    const digest = (value: string) => createHash("sha256").update(value).digest();
    if (!match || !timingSafeEqual(digest(match[1]), digest(runtime.token))) return reply({ error: "unauthorized" }, 401);
    let body: unknown;
    try { body = await request.json(); } catch { return reply({ error: "invalid_body" }, 400); }
    if (!record(body) || !validWorker(body.worker)) return reply({ error: "invalid_body" }, 400);
    if (action !== "claim" && !validId(body.id)) return reply({ error: "invalid_body" }, 400);
    if (action === "complete" && (!validId(body.id) || !stepPath(body.id, body.stepPath) || typeof body.stepSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(body.stepSha256)
      || typeof body.stepBytes !== "number" || !Number.isSafeInteger(body.stepBytes) || body.stepBytes <= 0 || body.stepBytes > 2_000_000_000
      || typeof body.swVersion !== "string" || body.swVersion.length > 500 || !Array.isArray(body.missingReferences) || body.missingReferences.length > 500
      || !body.missingReferences.every(item => typeof item === "string" && item.length <= 500)
      || !exportedConfiguration(body.exportedConfiguration) || !droppedReferences(body.droppedReferences))) return reply({ error: "invalid_body" }, 400);
    if (action === "resolve" && (!Array.isArray(body.names) || body.names.length < 1 || body.names.length > 500
      || !body.names.every(referenceName) || (body.referencedBy !== undefined && !referencedByMap(body.referencedBy, body.names)))) return reply({ error: "invalid_body" }, 400);
    if (action === "fail" && (typeof body.error !== "string" || body.error.length > 2000)) return reply({ error: "invalid_body" }, 400);
    try {
      if (action === "claim") return reply({ conversion: await runtime.claim(body.worker) });
      if (action === "resolve") {
        const result = await runtime.resolve(body.id as string, body.worker, body.names as string[], body.referencedBy as Record<string, string[]> | undefined);
        return result ? reply(result) : reply({ error: "conversion_conflict" }, 409);
      }
      if (action === "fail") return reply({ ok: true, status: await runtime.fail(body.id as string, body.worker, body.error as string) });
      const jobFileId = await runtime.complete(body as Parameters<NativeConversionRuntime["complete"]>[0]);
      return jobFileId ? reply({ ok: true, jobFileId }) : reply({ error: "conversion_conflict" }, 409);
    } catch (error) {
      if (action === "resolve") return reply({ error: error instanceof ResolutionUnavailableError ? "resolution_unavailable" : "conversion_unavailable" }, 503);
      return reply({ error: action === "claim" ? "conversion_unavailable" : "conversion_conflict" }, action === "claim" ? 503 : 409);
    }
  };
}
