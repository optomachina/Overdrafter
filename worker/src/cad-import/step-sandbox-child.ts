/**
 * Entry point of the STEP reader child process (see step-sandbox.ts). Reads the read options from its
 * command line and the file bytes from stdin, writes one JSON answer to file descriptor 3, and exits.
 * Anything thrown here ends the process with a non-zero code, which the parent reports as
 * `resource_limit`.
 */

import net from "node:net";
import { parseStepSandboxChildOptions, splitStep, type StepSplitResult } from "./step-sandbox.js";

const options = parseStepSandboxChildOptions(process.argv[2]);

function answer(result: StepSplitResult): void {
  const out = new net.Socket({ fd: 3, readable: false, writable: true });
  out.on("error", () => process.exit(2));
  out.end(JSON.stringify(result), () => process.exit(0));
}

const chunks: Buffer[] = [];
let received = 0;
let tooLarge = false;
process.stdin.on("data", (chunk: Buffer) => {
  if (tooLarge) return;
  received += chunk.length;
  if (received > options.limits.maxChars) {
    tooLarge = true;
    chunks.length = 0;
    process.stdin.destroy();
    answer({ status: "unsupported", reason: "too_large", message: "The file is larger than the reader allows." });
    return;
  }
  chunks.push(chunk);
});
process.stdin.on("end", () => {
  if (tooLarge) return;
  const input = Buffer.concat(chunks, received);
  chunks.length = 0;
  answer(splitStep({ input, limits: options.limits, extractParts: options.extractParts, timestamp: options.timestamp }));
});
process.stdin.on("error", () => process.exit(2));
