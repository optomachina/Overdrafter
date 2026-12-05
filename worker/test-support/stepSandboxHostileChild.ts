/**
 * A stand-in for a STEP reader that a hostile file has taken over. It runs the real lockdown first,
 * like step-sandbox-child.ts, then reads its orders from stdin as JSON:
 *   { mode: "probe" | "read" | "connect" | "throw", outsideFile: string, port: number }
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
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

type Orders = { mode: "probe" | "read" | "connect" | "throw"; outsideFile: string; port: number };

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

const parts: Buffer[] = [];
process.stdin.on("data", (chunk: Buffer) => parts.push(chunk));
process.stdin.on("end", () => {
  const orders = JSON.parse(Buffer.concat(parts).toString("utf8")) as Orders;
  const own = path.dirname(fileURLToPath(import.meta.url));
  if (orders.mode === "read") fs.readFileSync(orders.outsideFile);
  if (orders.mode === "connect") net.connect(orders.port, "127.0.0.1");
  if (orders.mode === "throw") throw new Error("A reader bug.");
  if (orders.mode !== "probe") reply("not refused");
  const results = {
    readOwn: attempt(() => fs.readFileSync(fileURLToPath(import.meta.url))),
    readOutside: attempt(() => fs.readFileSync(orders.outsideFile)),
    write: attempt(() => fs.writeFileSync(path.join(own, "written.txt"), "x")),
    netConnect: attempt(() => net.connect(orders.port, "127.0.0.1")),
    namedConnect: attempt(() => namedConnect(orders.port, "127.0.0.1")),
    socket: attempt(() => new net.Socket().connect(orders.port, "127.0.0.1")),
    httpGet: attempt(() => http.get(`http://127.0.0.1:${orders.port}/`)),
    fetch: attempt(() => fetch(`http://127.0.0.1:${orders.port}/`)),
    udp: attempt(() => dgram.createSocket("udp4")),
    dns: attempt(() => dns.lookup("localhost", () => {})),
    spawn: attempt(() => childProcess.spawnSync("/bin/sh", ["-c", "true"])),
    worker: attempt(() => new Worker("process.exit(0)", { eval: true })),
  };
  // Give any connection that did start a moment to reach the parent's server before answering.
  setTimeout(() => reply(JSON.stringify(results)), 100);
});
