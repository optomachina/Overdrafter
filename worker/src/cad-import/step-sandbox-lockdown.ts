/**
 * Imported first by the STEP reader child (step-sandbox-child.ts), before the reader is evaluated.
 *
 * The parent starts the child under Node's permission model, which denies file writes, reads outside
 * the child's own directory, child processes and workers. Node only governs the network under that
 * model from v25 (`--allow-net`); on 20 to 24 a socket can still be opened. As defence in depth on
 * every version, this module replaces the functions of every module that can reach the network,
 * start a process or a worker, or attach a debugger with one that throws, and removes the network
 * globals. The child reads its input from the stdin pipe and writes its answer with fs.writeSync on
 * fd 3, so it needs none of them.
 */

import { createRequire, syncBuiltinESMExports } from "node:module";

const require = createRequire(import.meta.url);

/** Builtins the reader never needs. Every function they export is replaced. */
const DENIED_MODULES = [
  "net",
  "dgram",
  "dns",
  "dns/promises",
  "http",
  "https",
  "http2",
  "tls",
  "child_process",
  "cluster",
  "worker_threads",
  "inspector",
] as const;

const DENIED_GLOBALS = ["fetch", "WebSocket", "EventSource"] as const;

function denied(): never {
  throw Object.assign(new Error("Network, process and worker access is disabled in the STEP reader."), {
    code: "ERR_STEP_READER_DENIED",
  });
}

function denyFunctions(target: Record<string, unknown>): void {
  for (const key of Object.getOwnPropertyNames(target)) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "function") continue;
    if (descriptor.configurable) Object.defineProperty(target, key, { ...descriptor, value: denied });
    else if (descriptor.writable) target[key] = denied;
  }
}

// The stdio streams are built lazily on first use, some of them on top of net.Socket: build them now.
void process.stdin;
void process.stdout;
void process.stderr;

for (const name of DENIED_MODULES) {
  let exported: unknown;
  try {
    exported = require(name);
  } catch {
    continue; // Already refused by the permission model.
  }
  if (typeof exported === "object" && exported !== null) denyFunctions(exported as Record<string, unknown>);
}
for (const name of DENIED_GLOBALS) {
  Object.defineProperty(globalThis, name, { value: denied, writable: false, configurable: false, enumerable: false });
}
for (const name of ["binding", "_linkedBinding", "dlopen"] as const) {
  Object.defineProperty(process, name, { value: denied, writable: false, configurable: false });
}
// Named ESM imports of the builtins (import { connect } from "node:net") see the replacements too.
syncBuiltinESMExports();
