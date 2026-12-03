/**
 * Entry point of the STEP reader child process (see step-sandbox.ts). Reads one request over IPC,
 * answers once and exits. Anything thrown here ends the process, which the parent reports as
 * `resource_limit`.
 */

import { splitStep, type StepSplitRequest } from "./step-sandbox.js";

process.once("message", (request: StepSplitRequest) => {
  const input = request.input instanceof Uint8Array ? request.input : new Uint8Array();
  const result = splitStep({ ...request, input });
  process.send!(result, () => process.exit(0));
});
