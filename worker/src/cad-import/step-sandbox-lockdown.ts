/**
 * Imported first by the STEP reader child (step-sandbox-child.ts), before the reader is evaluated.
 *
 * The parent starts the child under Node's permission model, which denies file writes, reads outside
 * the child's own directory, child processes and workers. Node only governs the network under that
 * model from v25 (`--allow-net`); on 20 to 24 a socket can still be opened. As defence in depth on
 * every version, this module, before any other code in the child runs:
 * - replaces every exported function of the modules that can reach the network, start a process or
 *   a worker, attach a debugger or change V8 flags, including the legacy `_http_*` / `_tls_*` aliases;
 * - replaces the prototype methods that open a connection or a listener (net.Socket#connect,
 *   net.Server#listen/_listen2, dgram.Socket#bind/connect/send, http(s).Agent#createConnection) and
 *   the native Pipe and UDP handle methods behind them, so classes reached without the module
 *   exports (`process.stdin.constructor`, an internal Agent) are refused too;
 * - removes the network globals and process.binding / _linkedBinding / dlopen / _debugProcess;
 * - lets the child signal only itself (the worker is its parent and shares its process group).
 * The child reads its input from the already-built stdin pipe and writes its answer with
 * fs.writeSync on fd 3, so it needs none of them.
 *
 * This is a JavaScript-level guard: it stops a reader bug or hostile input that runs JavaScript in
 * the child, not a memory-corruption exploit in Node or V8 itself. On Node 20 to 24 the network is
 * guarded by this module alone; an independent container network policy is needed for a hard boundary.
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
  "inspector/promises",
  "v8",
  "vm",
  "wasi",
  "repl",
  "trace_events",
  "node:sqlite",
  "node:ffi",
  "node:sea",
  "node:test",
  "node:test/reporters",
  // Deprecated public aliases of the internal HTTP and TLS modules: separate export objects.
  "_http_agent",
  "_http_client",
  "_http_common",
  "_http_incoming",
  "_http_outgoing",
  "_http_server",
  "_tls_common",
  "_tls_wrap",
] as const;

const DENIED_GLOBALS = ["fetch", "WebSocket", "EventSource"] as const;

function denied(): never {
  throw Object.assign(new Error("Network, process and worker access is disabled in the STEP reader."), {
    code: "ERR_STEP_READER_DENIED",
  });
}

function deny(target: object, key: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "function") return;
  if (descriptor.configurable) Object.defineProperty(target, key, { ...descriptor, value: denied });
  else if (descriptor.writable) (target as Record<string, unknown>)[key] = denied;
}

function denyFunctions(target: Record<string, unknown>): void {
  for (const key of Object.getOwnPropertyNames(target)) deny(target, key);
}

type Net = typeof import("node:net");
type Dgram = typeof import("node:dgram");
type Http = typeof import("node:http");

/**
 * Denies the methods that open a connection or a listener on the classes themselves, so an instance
 * built from a class reached some other way than the module exports is refused as well. Runs before
 * the exports are replaced, while the classes are still reachable.
 */
function denyPrototypes(): void {
  const net = require("node:net") as Net;
  const dgram = require("node:dgram") as Dgram;
  deny(net.Socket.prototype, "connect");
  for (const key of ["listen", "_listen2"]) deny(net.Server.prototype, key);
  for (const key of ["bind", "bindSync", "connect", "connectSync", "send", "sendto"]) deny(dgram.Socket.prototype, key);
  for (const name of ["node:http", "node:https"]) deny((require(name) as Http).Agent.prototype, "createConnection");

  // The native handles: stdin is a Pipe handle whose class can connect to or listen on a socket path.
  const stdinHandle = (process.stdin as unknown as { _handle?: object | null })._handle;
  if (stdinHandle) {
    const pipe = Object.getPrototypeOf(stdinHandle) as object;
    for (const key of ["bind", "listen", "connect", "open", "fchmod"]) deny(pipe, key);
  }
  try {
    const socket = dgram.createSocket("udp4");
    const state = Object.getOwnPropertySymbols(socket)
      .map((symbol) => (socket as unknown as Record<symbol, unknown>)[symbol])
      .find((value): value is { handle: object } => typeof value === "object" && value !== null && "handle" in value);
    const handle = state?.handle;
    socket.close();
    if (handle) {
      const udp = Object.getPrototypeOf(handle) as object;
      for (const key of ["open", "bind", "bind6", "connect", "connect6", "send", "send6"]) deny(udp, key);
    }
  } catch {
    // The permission model already refuses UDP sockets here.
  }
}

/** The worker is the child's parent and in its process group: the child may signal only itself. */
function denyForeignSignals(): void {
  const target = process as unknown as { _kill?: (pid: number, signal: number) => number };
  const rawKill = target._kill;
  if (typeof rawKill !== "function") {
    Object.defineProperty(process, "kill", { value: denied, writable: false, configurable: false });
    return;
  }
  const ownPid = process.pid;
  Object.defineProperty(process, "_kill", {
    value: (pid: number, signal: number) => (pid === ownPid ? rawKill.call(process, pid, signal) : denied()),
    writable: false,
    configurable: false,
  });
}

// The stdio streams are built lazily on first use, some of them on top of net.Socket: build them now.
void process.stdin;
void process.stdout;
void process.stderr;

denyPrototypes();
denyForeignSignals();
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
for (const name of ["binding", "_linkedBinding", "dlopen", "_debugProcess", "_debugEnd", "getBuiltinModule", "loadEnvFile", "execve", "chdir", "setSourceMapsEnabled", "initgroups", "setgroups", "setuid", "seteuid", "setgid", "setegid"] as const) {
  Object.defineProperty(process, name, { value: denied, writable: false, configurable: false });
}
if (process.report) {
  deny(process.report, "writeReport");
  for (const key of ["reportOnFatalError", "reportOnSignal", "reportOnUncaughtException"]) {
    Object.defineProperty(process.report, key, { get: () => false, set: denied, configurable: false });
  }
}
deny(require("node:crypto") as object, "setEngine");
const moduleExports = require("node:module") as Record<string, unknown>;
for (const name of ["register", "registerHooks"]) deny(moduleExports, name);
// Named ESM imports of the builtins (import { connect } from "node:net") see the replacements too.
syncBuiltinESMExports();
