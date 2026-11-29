import { createAdminOperationsHandler } from "../server/admin-operations/handler.js";
import { createAdminOperationsRuntime } from "../server/admin-operations/runtime.js";

/** Read-only platform-admin boundary; provider policy is absent until independently supplied. */
export default { fetch: (request: Request) => createAdminOperationsHandler(createAdminOperationsRuntime(process.env))(request) };
