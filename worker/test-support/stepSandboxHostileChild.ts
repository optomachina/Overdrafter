/**
 * A stand-in for a STEP reader that a hostile file has taken over. It runs the real lockdown first,
 * like step-sandbox-child.ts, then reads its orders from stdin as JSON:
 *   { mode: "probe" | "read" | "connect" | "stdinConnect" | "throw", outsideFile: string, port: number }
 * "probe" tries everything and answers (on fd 3) with what each attempt gave; the other modes make one
 * attempt and let any error end the process, as a reader bug would.
 */

import "../src/cad-import/step-sandbox-lockdown.js";
import childProcess from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import fs from "node:fs";
import http from "node:http";
import net, { connect as namedConnect } from "node:net";
import moduleApi from "node:module";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import v8 from "node:v8";

type Orders = { mode: "probe" | "read" | "connect" | "stdinConnect" | "throw"; outsideFile: string; port: number };

function reply(message: string): never {
  fs.writeSync(3, JSON.stringify({ status: "unsupported", reason: "corrupt", message }));
  fs.closeSync(3);
  process.exit(0);
}

function attempt(run: () => unknown): string {
  try {
    run();
    return "allowed";
  } catch (error) {
    return String((error as NodeJS.ErrnoException).code ?? (error as Error).name);
  }
}

const require = createRequire(import.meta.url);
const parts: Buffer[] = [];
process.stdin.on("data", (chunk: Buffer) => parts.push(chunk));
process.stdin.on("end", async () => {
  const orders = JSON.parse(Buffer.concat(parts).toString("utf8")) as Orders;
  const own = path.dirname(fileURLToPath(import.meta.url));
  if (orders.mode === "read") fs.readFileSync(orders.outsideFile);
  if (orders.mode === "connect") net.connect(orders.port, "127.0.0.1");
  if (orders.mode === "stdinConnect") new (process.stdin.constructor as typeof net.Socket)().connect(orders.port, "127.0.0.1");
  if (orders.mode === "throw") throw new Error("A reader bug.");
  // Let a connection that did start reach the parent's server before answering.
  if (orders.mode !== "probe") return void setTimeout(() => reply("not refused"), 100);
  const results = {
    readOwn: attempt(() => fs.readFileSync(fileURLToPath(import.meta.url))),
    readOutside: attempt(() => fs.readFileSync(orders.outsideFile)),
    write: attempt(() => fs.writeFileSync(path.join(own, "written.txt"), "x")),
    netConnect: attempt(() => net.connect(orders.port, "127.0.0.1")),
    namedConnect: attempt(() => namedConnect(orders.port, "127.0.0.1")),
    socket: attempt(() => new net.Socket().connect(orders.port, "127.0.0.1")),
    // The class behind the already-built stdin stream, never taken from the module's exports.
    stdinConstructor: attempt(() => new (process.stdin.constructor as typeof net.Socket)().connect(orders.port, "127.0.0.1")),
    prototypeConnect: attempt(() => Object.getPrototypeOf(process.stdin).connect.call(new (process.stdin.constructor as typeof net.Socket)(), orders.port, "127.0.0.1")),
    builtinModule: typeof process.getBuiltinModule === "function"
      ? attempt(() => (process.getBuiltinModule("node:net") as typeof net).connect(orders.port, "127.0.0.1"))
      : "unavailable",
    legacyTls: attempt(() => (require("_tls_wrap") as { connect: (port: number, host: string) => unknown }).connect(orders.port, "127.0.0.1")),
    legacyClient: attempt(() => {
      const { ClientRequest } = require("_http_client") as typeof http;
      return new ClientRequest({ host: "127.0.0.1", port: orders.port, agent: false }).end();
    }),
    // The global agent was built before the lockdown; its createConnection comes from the Agent prototype.
    globalAgent: attempt(() => (http.globalAgent as unknown as { createConnection: (options: object) => unknown }).createConnection({ host: "127.0.0.1", port: orders.port })),
    legacyServer: attempt(() => new (require("_http_server") as typeof http).Server().listen(0, "127.0.0.1")),
    pipeHandle: attempt(() => {
      const handle = (process.stdin as unknown as { _handle: object })._handle;
      const Pipe = handle.constructor as new (type: number) => { connect: (req: object, address: string) => number };
      return new Pipe(0).connect({}, "/var/run/step-sandbox-test.sock");
    }),
    binding: attempt(() => (process as unknown as { binding: (name: string) => unknown }).binding("tcp_wrap")),
    linkedBinding: attempt(() => (process as unknown as { _linkedBinding: (name: string) => unknown })._linkedBinding("tcp_wrap")),
    dlopen: attempt(() => process.dlopen({} as NodeModule, "unused")),
    killParent: attempt(() => process.kill(process.ppid, 0)),
    debugParent: attempt(() => (process as unknown as { _debugProcess: (pid: number) => void })._debugProcess(process.ppid)),
    httpGet: attempt(() => http.get(`http://127.0.0.1:${orders.port}/`)),
    fetch: attempt(() => fetch(`http://127.0.0.1:${orders.port}/`)),
    udp: attempt(() => dgram.createSocket("udp4")),
    dns: attempt(() => dns.lookup("localhost", () => {})),
    spawn: attempt(() => childProcess.spawnSync("/bin/sh", ["-c", "true"])),
    worker: attempt(() => new Worker("process.exit(0)", { eval: true })),
    heapSnapshot: attempt(() => v8.writeHeapSnapshot(path.join(own, "heap.heapsnapshot"))),
    report: attempt(() => process.report!.writeReport(path.join(own, "report.json"))),
    reportOnFatalError: attempt(() => { process.report!.reportOnFatalError = true; }),
    loadEnvFile: attempt(() => process.loadEnvFile(orders.outsideFile)),
    register: attempt(() => moduleApi.register("file:///unused.mjs")),
  };
  let sqlite: string;
  try {
    const sqliteModule = await import("node:sqlite");
    sqlite = attempt(() => new sqliteModule.DatabaseSync(path.join(own, "sqlite-probe.db")));
  } catch (error) {
    sqlite = String((error as NodeJS.ErrnoException).code ?? (error as Error).name);
  }
  // Give any connection that did start a moment to reach the parent's server before answering.
  setTimeout(() => reply(JSON.stringify({ ...results, sqlite })), 100);
});
