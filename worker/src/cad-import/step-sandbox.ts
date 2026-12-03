/**
 * Runs the STEP reader and splitter in a separate Node process with a hard heap limit and a wall-clock
 * timeout, so a hostile or pathological file can at worst fail its own import: running out of memory,
 * running too long or crashing becomes an `unsupported` result with reason `resource_limit`, and the
 * worker process that runs everything else is never touched.
 *
 * The child gets no environment variables, no stdio and no secrets: only the file bytes and the read
 * limits over IPC, and it answers with the analysis and the extracted part files.
 */

import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  analyzeStepAssembly,
  createStepExtractor,
  resolveStepReadLimits,
  type ExtractedStep,
  type StepReadLimits,
  type StepStructure,
  type StepUnsupportedReason,
} from "./step-assembly.js";
import { StepFormatError } from "./step-part21.js";

export type StepSplitRequest = {
  input: Uint8Array;
  limits?: Partial<StepReadLimits>;
  /** Write each part with geometry as a standalone STEP file. */
  extractParts?: boolean;
  timestamp?: string;
};

export type StepSplitFile = { partKey: string } & ExtractedStep;

export type StepSplitResult =
  | { status: "ok"; structure: StepStructure; files: StepSplitFile[] }
  | { status: "unsupported"; reason: StepUnsupportedReason; message: string };

/** The work the sandbox does, callable in-process (tests, and the child itself). Never throws for bad input. */
export function splitStep(request: StepSplitRequest): StepSplitResult {
  const analysis = analyzeStepAssembly(request.input, { limits: request.limits });
  if (analysis.status !== "ok") return analysis;
  const files: StepSplitFile[] = [];
  if (request.extractParts) {
    try {
      const extractor = createStepExtractor(request.input, { limits: request.limits, timestamp: request.timestamp });
      for (const part of analysis.structure.parts) {
        if (part.bodies.length === 0) continue;
        files.push({ partKey: part.key, ...extractor.partToStep(part) });
      }
    } catch (error) {
      if (error instanceof StepFormatError) {
        const reason: StepUnsupportedReason =
          error.reason === "limits_exceeded" || error.reason === "unsupported_encoding" || error.reason === "not_step" ? error.reason : "corrupt";
        return { status: "unsupported", reason, message: error.message };
      }
      return { status: "unsupported", reason: "corrupt", message: "A part could not be written." };
    }
  }
  return { status: "ok", structure: analysis.structure, files };
}

export type StepSandboxOptions = {
  limits?: Partial<StepReadLimits>;
  extractParts?: boolean;
  timestamp?: string;
  /** Heap limit for the child, in MiB (V8 old space). */
  memoryMb?: number;
  /** Wall-clock limit for the child, in milliseconds, from spawn to answer. */
  timeoutMs?: number;
  /** The child entry; defaults to step-sandbox-child next to this module. Tests pass a bundled copy. */
  entry?: string | URL;
};

export const DEFAULT_STEP_SANDBOX_MEMORY_MB = 1536;
export const DEFAULT_STEP_SANDBOX_TIMEOUT_MS = 180_000;

/** Thrown only when the sandbox cannot be started at all (a deployment fault, not a property of the file). */
export class StepSandboxStartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StepSandboxStartError";
  }
}

const LOADER_FLAGS = new Set(["--import", "--require", "-r", "--loader", "--experimental-loader"]);

/** Module loader flags the parent runs with (tsx in development); nothing else is inherited. */
function inheritedLoaderFlags(): string[] {
  const kept: string[] = [];
  const argv = process.execArgv;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const name = arg.split("=", 1)[0]!;
    if (!LOADER_FLAGS.has(name)) continue;
    kept.push(arg);
    if (!arg.includes("=") && i + 1 < argv.length) kept.push(argv[(i += 1)]!);
  }
  return kept;
}

function defaultEntry(): URL {
  const self = import.meta.url;
  return new URL(self.endsWith(".ts") ? "./step-sandbox-child.ts" : "./step-sandbox-child.js", self);
}

const isResult = (value: unknown): value is StepSplitResult =>
  typeof value === "object" &&
  value !== null &&
  (((value as { status?: unknown }).status === "ok" && Array.isArray((value as { files?: unknown }).files)) ||
    ((value as { status?: unknown }).status === "unsupported" && typeof (value as { reason?: unknown }).reason === "string"));

export function splitStepInSandbox(input: Uint8Array, options: StepSandboxOptions = {}): Promise<StepSplitResult> {
  const limits = resolveStepReadLimits(options.limits);
  if (input.length === 0) return Promise.resolve({ status: "unsupported", reason: "empty", message: "The file is empty." });
  if (input.length > limits.maxChars) {
    return Promise.resolve({ status: "unsupported", reason: "too_large", message: "The file is larger than the reader allows." });
  }
  const memoryMb = Math.max(16, Math.floor(options.memoryMb ?? DEFAULT_STEP_SANDBOX_MEMORY_MB));
  const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? DEFAULT_STEP_SANDBOX_TIMEOUT_MS));
  const entry = options.entry ?? defaultEntry();
  const entryPath = entry instanceof URL ? fileURLToPath(entry) : entry;

  return new Promise<StepSplitResult>((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let answer: StepSplitResult | null = null;
    const child = fork(entryPath, [], {
      execArgv: [...inheritedLoaderFlags(), `--max-old-space-size=${memoryMb}`, "--max-semi-space-size=16", "--disallow-code-generation-from-strings"],
      // No environment at all: the reader needs none, and nothing secret should reach it.
      env: {},
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      serialization: "advanced",
    });
    const finish = (result: StepSplitResult | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", (error) => {
      // Spawn failures surface here; a child that started and then died is handled on exit.
      if (child.pid === undefined) finish(new StepSandboxStartError(`The STEP reader could not be started: ${error.message}`));
    });
    child.on("message", (message: unknown) => {
      answer = isResult(message) ? message : { status: "unsupported", reason: "corrupt", message: "The STEP reader gave an unreadable answer." };
      finish(answer);
    });
    child.on("exit", (code, signal) => {
      if (answer) return;
      if (timedOut) {
        finish({ status: "unsupported", reason: "resource_limit", message: `Reading the STEP file took longer than ${Math.round(timeoutMs / 1000)} s.` });
        return;
      }
      finish({
        status: "unsupported",
        reason: "resource_limit",
        message: `The STEP reader ran out of memory (${memoryMb} MiB) or stopped (${signal ?? `exit ${code}`}).`,
      });
    });
    child.send({ input, limits: options.limits, extractParts: options.extractParts ?? false, timestamp: options.timestamp } satisfies StepSplitRequest, (error) => {
      // The child died before it read the request; its exit decides the result.
      if (error && child.pid === undefined) finish(new StepSandboxStartError(`The STEP reader could not be started: ${error.message}`));
    });
  });
}
