import { createTrashPurgeHandler } from "../server/trash-purge/handler.js";
import { createTrashPurgeRuntime } from "../server/trash-purge/service-auth.js";

export { createTrashPurgeHandler };

export default { fetch: (request: Request) => createTrashPurgeHandler(createTrashPurgeRuntime(process.env))(request) };
