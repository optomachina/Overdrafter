/**
 * Runs the STEP reader and splitter in a separate Node process with a hard heap limit and a wall-clock
 * timeout, so a hostile or pathological file can at worst fail its own import: running out of memory
 * or time becomes an `unsupported` result with reason `resource_limit`, a reader that fails on the
 * file becomes `corrupt`, and the worker process that runs everything else is never touched.
 *
 * The child runs under Node's permission model (`--permission`, `--experimental-permission` before
 * Node 22.13): it may read only the directory that holds its own entry (the compiled reader), and it
 * may not write files, start processes or workers, load addons or use WASI. Node governs the network
 * under that model only from v25, so the child also imports step-sandbox-lockdown.ts first, which
 * disables the network, process and worker modules, the connecting methods of their classes and the
 * network globals on every version (a JavaScript-level guard, see that file). A Node without the
 * permission model, or a TypeScript entry (which would need a loader the sandbox cannot allow), is
 * refused with StepSandboxStartError instead of running the reader unconfined. Run from source
 * (`npm run dev`, `npm start` through tsx), the default child is bundled to plain JavaScript first.
 *
 * The child gets no environment variables, no IPC channel and no inherited Node flags. The file bytes
 * stream to it over stdin (no serialized copy in the parent), the read options go on its command line,
 * and it writes one JSON answer to file descriptor 3. The parent reads that answer in chunks and stops
 * at `maxResultBytes`, so the size of what comes back is bounded too; it settles only after the child
 * has exited and every pipe has closed, so a large answer is never cut short. Everything the child
 * sends is validated field by field before the caller sees it.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  analyzeStepAssembly,
  createStepExtractor,
  DEFAULT_STEP_READ_LIMITS,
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
  /** The most bytes of answer the parent reads from the child; more fails the file with `resource_limit`. */
  maxResultBytes?: number;
  /**
   * The child entry, plain JavaScript. Defaults to the isolated production bundle or, run from
   * source, to that child bundled once per process (stepSandboxSourceEntry).
   */
  entry?: string | URL;
};

export const DEFAULT_STEP_SANDBOX_MEMORY_MB = 1536;
export const DEFAULT_STEP_SANDBOX_TIMEOUT_MS = 180_000;
/** 256 MiB of JSON: far more than the extracted parts of any file the worker accepts today. */
export const DEFAULT_STEP_SANDBOX_MAX_RESULT_BYTES = 256 * 1024 * 1024;

/** Thrown only when the sandbox cannot be started at all (a deployment fault, not a property of the file). */
export class StepSandboxStartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StepSandboxStartError";
  }
}

/** The child's exit code when it fails on its own (an uncaught error): a reader error, not a resource limit. */
export const STEP_READER_ERROR_EXIT_CODE = 70;

/**
 * The permission flags for a child whose code lives in `entryDir`, or null when this Node has no
 * permission model. Nothing is granted but reading `entryDir`: no writes, network (Node 25+), child
 * processes, workers, addons, WASI or inspector.
 */
export function stepSandboxPermissionFlags(entryDir: string, available: ReadonlySet<string> = process.allowedNodeEnvironmentFlags): string[] | null {
  const flag = available.has("--permission") ? "--permission" : available.has("--experimental-permission") ? "--experimental-permission" : null;
  if (!flag || !available.has("--allow-fs-read")) return null;
  return [flag, `--allow-fs-read=${entryDir}`, "--no-addons", ...["--disable-sigusr1", "--no-experimental-sqlite"].filter((option) => available.has(option))];
}

let sourceEntry: Promise<string> | null = null;
/** The source bundle's directory and file once built; the file is checked before each reuse. */
let sourceEntryDir: string | null = null;
let sourceEntryFile: string | null = null;
let removeOnExit = false;

/**
 * Removes the source bundle's temporary directory and forgets it; the next call builds a new one.
 * Runs on process exit. Best effort: a failure to remove leaves only a stray temporary directory.
 */
export function removeStepSandboxSourceEntry(): void {
  const dir = sourceEntryDir;
  sourceEntry = null;
  sourceEntryDir = null;
  sourceEntryFile = null;
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Nothing to do: the operating system's temporary-file cleanup will get it.
  }
}

/**
 * The child run from source, as plain JavaScript: step-sandbox-child.ts and everything it imports,
 * bundled with esbuild (the compiler tsx itself runs on) into one file alone in a new private
 * temporary directory, which is all the child may read. Built once per process and shared by
 * concurrent callers while building; rebuilt if the built file has gone (temporary-file cleanup) or
 * the build failed. The directory is removed when the process exits.
 */
export function stepSandboxSourceEntry(): Promise<string> {
  if (sourceEntryFile !== null && !fs.existsSync(sourceEntryFile)) removeStepSandboxSourceEntry();
  if (!removeOnExit) {
    removeOnExit = true;
    process.once("exit", removeStepSandboxSourceEntry);
  }
  sourceEntry ??= (async () => {
    const { build } = await import("esbuild");
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "overdrafter-step-reader-"));
    sourceEntryDir = outDir;
    const outfile = path.join(outDir, "step-sandbox-child.mjs");
    await build({
      entryPoints: [fileURLToPath(new URL("./step-sandbox-child.ts", import.meta.url))],
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
      target: `node${process.versions.node.split(".")[0]}`,
      logLevel: "silent",
    });
    sourceEntryFile = outfile;
    return outfile;
  })().catch((error: unknown) => {
    removeStepSandboxSourceEntry();
    throw new StepSandboxStartError(`The STEP reader could not be built from source: ${(error as Error).message}`);
  });
  return sourceEntry;
}

/** The isolated production bundle, or the temporary bundle when run from source. */
async function defaultEntry(): Promise<string> {
  const self = import.meta.url;
  if (TYPESCRIPT_ENTRY.test(self)) return stepSandboxSourceEntry();
  return fileURLToPath(new URL("../step-sandbox-child/step-sandbox-child.mjs", self));
}

// ---------------------------------------------------------------------------------------------
// The child's command line

/** What the child receives on its command line: everything but the bytes, which come over stdin. */
export type StepSandboxChildOptions = {
  limits: StepReadLimits;
  extractParts: boolean;
  timestamp?: string;
};

/** Parses the child's command-line options; anything malformed falls back to the defaults (never looser). */
export function parseStepSandboxChildOptions(raw: string | undefined): StepSandboxChildOptions {
  let value: unknown = null;
  try {
    value = raw ? JSON.parse(raw) : null;
  } catch {
    value = null;
  }
  const record = isRecord(value) ? value : {};
  const limitsIn = isRecord(record.limits) ? record.limits : {};
  const limits: Partial<StepReadLimits> = {};
  for (const key of Object.keys(DEFAULT_STEP_READ_LIMITS) as Array<keyof StepReadLimits>) {
    const candidate = limitsIn[key];
    if (typeof candidate === "number") limits[key] = candidate;
  }
  return {
    limits: resolveStepReadLimits(limits),
    extractParts: record.extractParts === true,
    timestamp: typeof record.timestamp === "string" && record.timestamp.length <= 64 ? record.timestamp : undefined,
  };
}

// ---------------------------------------------------------------------------------------------
// Validating the child's answer

const UNSUPPORTED_REASONS: ReadonlySet<string> = new Set<StepUnsupportedReason>([
  "empty",
  "not_step",
  "too_large",
  "no_product_structure",
  "unsupported_encoding",
  "assembly_cycle",
  "limits_exceeded",
  "corrupt",
  "resource_limit",
]);
const STRUCTURE_KINDS: ReadonlySet<string> = new Set(["assembly", "single_part", "multi_body_part", "part_set"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const isString = (value: unknown): value is string => typeof value === "string";
const isNullableString = (value: unknown): value is string | null => value === null || typeof value === "string";
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isQuantity = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
const isArrayOf = <T>(value: unknown, item: (entry: unknown) => entry is T): value is T[] => Array.isArray(value) && value.every(item);

function isBody(value: unknown): boolean {
  return (
    isRecord(value) &&
    isCount(value.entityId) &&
    isCount(value.representationId) &&
    isString(value.name) &&
    (value.kind === "solid" || value.kind === "surface") &&
    isString(value.representationType) &&
    isString(value.signature)
  );
}

function isPart(value: unknown): boolean {
  return (
    isRecord(value) &&
    isString(value.key) &&
    isString(value.name) &&
    isNullableString(value.partNumber) &&
    Array.isArray(value.bodies) &&
    value.bodies.every(isBody) &&
    isNullableString(value.geometrySignature) &&
    isArrayOf(value.productDefinitionIds, isCount) &&
    isCount(value.quantity) &&
    typeof value.splittable === "boolean"
  );
}

function isChildLink(value: unknown): boolean {
  return isRecord(value) && isString(value.key) && (value.kind === "part" || value.kind === "assembly") && isQuantity(value.quantity);
}

function isAssembly(value: unknown): boolean {
  return (
    isRecord(value) &&
    isString(value.key) &&
    isString(value.name) &&
    isNullableString(value.partNumber) &&
    Array.isArray(value.children) &&
    value.children.every(isChildLink) &&
    isArrayOf(value.productDefinitionIds, isCount) &&
    isCount(value.quantity)
  );
}

function isBomLine(value: unknown): boolean {
  return (
    isRecord(value) &&
    isString(value.key) &&
    isString(value.name) &&
    isNullableString(value.partNumber) &&
    isCount(value.quantity) &&
    isCount(value.bodyCount) &&
    isNullableString(value.geometrySignature)
  );
}

function isStructure(value: unknown): value is StepStructure {
  if (!isRecord(value)) return false;
  const stats = value.stats;
  if (
    !isNullableString(value.schema) ||
    !isString(value.kind) ||
    !STRUCTURE_KINDS.has(value.kind) ||
    !isArrayOf(value.rootKeys, isString) ||
    !Array.isArray(value.assemblies) ||
    !value.assemblies.every(isAssembly) ||
    !Array.isArray(value.parts) ||
    !value.parts.every(isPart) ||
    !Array.isArray(value.bom) ||
    !value.bom.every(isBomLine) ||
    !Array.isArray(value.similarGeometry) ||
    !value.similarGeometry.every((entry) => isRecord(entry) && isString(entry.geometrySignature) && isArrayOf(entry.partKeys, isString)) ||
    !isArrayOf(value.warnings, isString) ||
    !isRecord(stats) ||
    !["entities", "productDefinitions", "occurrences", "bodies", "mergedDuplicates"].every((key) => isCount(stats[key]))
  ) {
    return false;
  }
  // Every key the structure refers to must name a node in it.
  const partKeys = new Set((value.parts as Array<{ key: string }>).map((part) => part.key));
  const assemblyKeys = new Set((value.assemblies as Array<{ key: string }>).map((assembly) => assembly.key));
  if (partKeys.size !== value.parts.length || assemblyKeys.size !== value.assemblies.length) return false;
  const known = (key: string) => partKeys.has(key) || assemblyKeys.has(key);
  if (!(value.rootKeys as string[]).every(known)) return false;
  for (const assembly of value.assemblies as Array<{ children: Array<{ key: string; kind: string }> }>) {
    for (const child of assembly.children) {
      if (!(child.kind === "part" ? partKeys : assemblyKeys).has(child.key)) return false;
    }
  }
  // The assembly graph must be acyclic (a shared subassembly is fine): a consumer walks it.
  const childrenOf = new Map(
    (value.assemblies as Array<{ key: string; children: Array<{ key: string; kind: string }> }>).map((assembly) => [
      assembly.key,
      assembly.children.filter((child) => child.kind === "assembly").map((child) => child.key),
    ]),
  );
  const state = new Map<string, 1 | 2>();
  for (const start of childrenOf.keys()) {
    if (state.has(start)) continue;
    const stack: Array<{ key: string; next: number }> = [{ key: start, next: 0 }];
    state.set(start, 1);
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const children = childrenOf.get(top.key)!;
      if (top.next >= children.length) {
        state.set(top.key, 2);
        stack.pop();
        continue;
      }
      const child = children[top.next++]!;
      const seen = state.get(child);
      if (seen === 1) return false;
      if (seen === undefined) {
        state.set(child, 1);
        stack.push({ key: child, next: 0 });
      }
    }
  }
  // Each BOM line repeats its part's totals; any disagreement means the answer is not the reader's.
  const partByKey = new Map(
    (value.parts as Array<{ key: string; quantity: number; bodies: unknown[]; geometrySignature: string | null; name: string; partNumber: string | null }>).map(
      (part) => [part.key, part],
    ),
  );
  // The reader lists every part exactly once, so a missing or repeated line is not its answer.
  const bomKeys = new Set<string>();
  for (const line of value.bom as Array<{ key: string; name: string; partNumber: string | null; quantity: number; bodyCount: number; geometrySignature: string | null }>) {
    const part = partByKey.get(line.key);
    if (bomKeys.has(line.key)) return false;
    bomKeys.add(line.key);
    if (
      !part ||
      line.quantity !== part.quantity ||
      line.bodyCount !== part.bodies.length ||
      line.geometrySignature !== part.geometrySignature ||
      line.name !== part.name ||
      line.partNumber !== part.partNumber
    ) {
      return false;
    }
  }
  if (bomKeys.size !== partByKey.size) return false;
  return (value.similarGeometry as Array<{ partKeys: string[] }>).every((entry) => entry.partKeys.every((key) => partKeys.has(key)));
}

/**
 * Checks everything the child answered, field by field: a malformed or inconsistent answer is never
 * passed on. Returns null for anything that is not a well-formed result.
 */
export function validateStepSplitResult(value: unknown, extractParts: boolean): StepSplitResult | null {
  if (!isRecord(value)) return null;
  if (value.status === "unsupported") {
    if (!isString(value.reason) || !UNSUPPORTED_REASONS.has(value.reason) || !isString(value.message)) return null;
    return { status: "unsupported", reason: value.reason as StepUnsupportedReason, message: value.message.slice(0, 2000) };
  }
  if (value.status !== "ok" || !isStructure(value.structure) || !Array.isArray(value.files)) return null;
  const structure = value.structure;
  const parts = new Map(structure.parts.map((part) => [part.key, part]));
  const seen = new Set<string>();
  for (const file of value.files as unknown[]) {
    if (!isRecord(file) || !isString(file.partKey) || !isString(file.name) || !isString(file.step) || !isQuantity(file.bodyCount)) return null;
    const part = parts.get(file.partKey);
    if (!part || part.bodies.length === 0 || file.bodyCount !== part.bodies.length || seen.has(file.partKey)) return null;
    seen.add(file.partKey);
  }
  // Every part with geometry has its file when parts were asked for, and none when they were not.
  const withGeometry = structure.parts.filter((part) => part.bodies.length > 0).length;
  if (seen.size !== (extractParts ? withGeometry : 0)) return null;
  return { status: "ok", structure, files: value.files as StepSplitFile[] };
}

// ---------------------------------------------------------------------------------------------
// Running the child

const MAX_TIMER_MS = 2 ** 31 - 1;
const finiteOr = (value: number | undefined, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);

const unreadable: StepSplitResult = { status: "unsupported", reason: "corrupt", message: "The STEP reader gave an unreadable answer." };

/** How the child ended. Only `answer` means its answer is read; every other outcome fails the file. */
export type StepSandboxOutcome = "answer" | "answer_too_large" | "timeout" | "killed" | "reader_error";

/**
 * Sorts the child's end into a resource limit or a reader error. The parent's own kills (timeout,
 * oversized answer) and SIGKILL are resource limits. An abort is a resource limit only when V8
 * reports heap exhaustion. Other signals and non-zero
 * exit, or a clean exit without an answer, is the reader failing on its own: an uncaught error, a
 * refused file, network or process access, or a parser bug.
 */
export function classifyStepSandboxExit(exit: {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  overflow: boolean;
  received: number;
  heapOutOfMemory?: boolean;
}): StepSandboxOutcome {
  if (exit.overflow) return "answer_too_large";
  if (exit.timedOut) return "timeout";
  if (exit.signal === "SIGKILL" || ((exit.signal === "SIGABRT" || exit.code === 134) && exit.heapOutOfMemory)) return "killed";
  if (exit.signal !== null) return "reader_error";
  if (exit.code !== 0 || exit.received === 0) return "reader_error";
  return "answer";
}

function logChildEnd(outcome: StepSandboxOutcome, code: number | null, signal: NodeJS.Signals | null): void {
  console.warn(JSON.stringify({ service: "overdrafter-cad-worker", source: "cad_import.step_sandbox_exit", outcome, exitCode: code, signal }));
}

/** Rejects TypeScript sources: running them needs a loader (tsx) that writes caches and spawns esbuild. */
const TYPESCRIPT_ENTRY = /\.[cm]?ts$/i;

export async function splitStepInSandbox(input: Uint8Array, options: StepSandboxOptions = {}): Promise<StepSplitResult> {
  const limits = resolveStepReadLimits(options.limits);
  if (input.length === 0) return { status: "unsupported", reason: "empty", message: "The file is empty." };
  if (input.length > limits.maxChars) return { status: "unsupported", reason: "too_large", message: "The file is larger than the reader allows." };
  const memoryMb = Math.max(16, Math.floor(options.memoryMb ?? DEFAULT_STEP_SANDBOX_MEMORY_MB));
  // Node's timers hold at most 2^31 - 1 ms; a longer delay would fire after 1 ms.
  const timeoutMs = Math.min(MAX_TIMER_MS, Math.max(1, Math.floor(finiteOr(options.timeoutMs, DEFAULT_STEP_SANDBOX_TIMEOUT_MS))));
  const maxResultBytes = Math.max(1, Math.floor(finiteOr(options.maxResultBytes, DEFAULT_STEP_SANDBOX_MAX_RESULT_BYTES)));
  const extractParts = options.extractParts ?? false;
  const entry = options.entry ?? (await defaultEntry());
  const entryPath = entry instanceof URL ? fileURLToPath(entry) : entry;
  // A missing entry is a deployment fault, not the file's: say so instead of failing the file.
  if (!fs.existsSync(entryPath)) throw new StepSandboxStartError(`The STEP reader is missing: ${entryPath}`);
  if (TYPESCRIPT_ENTRY.test(entryPath)) {
    throw new StepSandboxStartError(`The STEP reader runs only as plain JavaScript, not from ${path.basename(entryPath)}.`);
  }
  // The permission model checks resolved paths (on macOS /tmp is /private/tmp), so grant the real one.
  let realEntry: string;
  try {
    realEntry = fs.realpathSync(entryPath);
  } catch (error) {
    throw new StepSandboxStartError(`The STEP reader could not be resolved: ${(error as Error).message}`);
  }
  const permissionFlags = stepSandboxPermissionFlags(path.dirname(realEntry));
  if (!permissionFlags) throw new StepSandboxStartError(`Node ${process.version} has no permission model; the STEP reader is not run unconfined.`);
  const childOptions: StepSandboxChildOptions = { limits, extractParts, timestamp: options.timestamp };

  return new Promise<StepSplitResult>((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let overflow = false;
    let started = false;
    let received = 0;
    const chunks: Buffer[] = [];
    const child = spawn(
      process.execPath,
      [
        ...permissionFlags,
        `--max-old-space-size=${memoryMb}`,
        "--max-semi-space-size=16",
        "--disallow-code-generation-from-strings",
        realEntry,
        JSON.stringify(childOptions),
      ],
      {
        // No environment at all: the reader needs none, and nothing secret should reach it.
        env: {},
        // stderr is drained solely to recognize V8 heap exhaustion; it is never logged. The child
        // writes that text itself, so a hostile child can mislabel its own failure (corrupt versus
        // resource_limit); it cannot affect the result, since the file stays whole either way.
        stdio: ["pipe", "ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    const finish = (result: StepSplitResult | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chunks.length = 0;
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("spawn", () => {
      started = true;
    });
    child.on("error", (error) => {
      // Spawn failures surface here; a child that started and then died is handled on close.
      if (!started) finish(new StepSandboxStartError(`The STEP reader could not be started: ${error.message}`));
    });

    let stderrTail = "";
    let heapOutOfMemory = false;
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = stderrTail + chunk.toString("utf8");
      if (/heap out of memory/i.test(text)) heapOutOfMemory = true;
      stderrTail = text.slice(-64);
    });
    const answer = child.stdio[3] as NodeJS.ReadableStream | null;
    answer?.on("data", (chunk: Buffer) => {
      if (overflow) return;
      received += chunk.length;
      if (received > maxResultBytes) {
        // Stop holding the answer at once; the child is killed and the file fails closed.
        overflow = true;
        chunks.length = 0;
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    });
    answer?.on("error", () => {
      // A broken pipe means the child died; its exit status decides the result on close.
    });

    // "close" fires only after the child has exited and every pipe has been drained, so an answer is
    // never judged before all of it has been read.
    child.on("close", (code, signal) => {
      if (!started) return;
      const outcome = classifyStepSandboxExit({ code, signal, timedOut, overflow, received, heapOutOfMemory });
      if (outcome !== "answer") logChildEnd(outcome, code, signal);
      const stopped = `exit code ${code ?? "none"}, signal ${signal ?? "none"}`;
      switch (outcome) {
        case "answer_too_large":
          finish({
            status: "unsupported",
            reason: "resource_limit",
            message: `The STEP reader's answer was larger than ${Math.round(maxResultBytes / (1024 * 1024))} MiB.`,
          });
          return;
        case "timeout":
          finish({ status: "unsupported", reason: "resource_limit", message: `Reading the STEP file took longer than ${Math.round(timeoutMs / 1000)} s.` });
          return;
        case "killed":
          finish({ status: "unsupported", reason: "resource_limit", message: `The STEP reader ran out of memory (${memoryMb} MiB) or was killed (${stopped}).` });
          return;
        case "reader_error":
          // An answer from a child that then failed is not trusted either.
          finish({ status: "unsupported", reason: "corrupt", message: `The STEP reader failed on this file (${stopped}).` });
          return;
        case "answer":
          break;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.concat(chunks, received).toString("utf8"));
      } catch {
        finish(unreadable);
        return;
      }
      finish(validateStepSplitResult(parsed, extractParts) ?? unreadable);
    });

    // Stream the file in: no serialized copy of it is made in this process.
    const stdin = child.stdin;
    if (stdin) {
      stdin.on("error", () => {
        // The child died before it read everything; its exit status decides the result.
      });
      stdin.end(Buffer.from(input.buffer, input.byteOffset, input.byteLength));
    }
  });
}
