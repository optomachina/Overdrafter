import { createNativeConversionHandler } from "../server/native-conversion/handler.js";
import { createNativeConversionRuntime } from "../server/native-conversion/service-auth.js";

export default { fetch: (request: Request) => createNativeConversionHandler(createNativeConversionRuntime(process.env))(request) };
