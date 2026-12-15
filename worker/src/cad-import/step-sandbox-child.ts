/**
 * Entry point of the STEP reader child process (see step-sandbox.ts). Reads the read options from its
 * command line and the file bytes from stdin, writes one JSON answer to file descriptor 3, and exits.
 *
 * The lockdown import must stay first: it disables the network, process and worker modules before
 * anything else in the child is evaluated. An error thrown here (including a refused file, network or
 * process access) ends the process with STEP_READER_ERROR_EXIT_CODE, which the parent reports as a
 * reader error (`corrupt`), never as `resource_limit`.
 */

import "./step-sandbox-lockdown.js";
import fs from "node:fs";
import { parseStepSandboxChildOptions, splitStep, STEP_READER_ERROR_EXIT_CODE, type StepSplitResult } from "./step-sandbox.js";

process.on("uncaughtException", () => process.exit(STEP_READER_ERROR_EXIT_CODE));

const ANSWER_FD = 3;
const options = parseStepSandboxChildOptions(process.argv[2]);

/** Writes the whole answer to fd 3. The pipe is blocking on the child's side; EAGAIN is waited out. */
function answer(result: StepSplitResult): never {
  const bytes = Buffer.from(JSON.stringify(result), "utf8");
  const pause = new Int32Array(new SharedArrayBuffer(4));
  let offset = 0;
  try {
    while (offset < bytes.length) {
      try {
        offset += fs.writeSync(ANSWER_FD, bytes, offset, bytes.length - offset);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
        Atomics.wait(pause, 0, 0, 5);
      }
    }
    fs.closeSync(ANSWER_FD);
  } catch {
    process.exit(STEP_READER_ERROR_EXIT_CODE);
  }
  process.exit(0);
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
  }
  chunks.push(chunk);
});
process.stdin.on("end", () => {
  if (tooLarge) return;
  const input = Buffer.concat(chunks, received);
  chunks.length = 0;
  answer(splitStep({ input, limits: options.limits, extractParts: options.extractParts, timestamp: options.timestamp }));
});
process.stdin.on("error", () => process.exit(STEP_READER_ERROR_EXIT_CODE));
