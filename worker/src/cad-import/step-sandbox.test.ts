// @vitest-environment node
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { buildStepText } from "../../test-support/stepBuilder.js";
import net from "node:net";
import { stepSandboxEntry, stepSandboxHostileEntry } from "../../test-support/stepSandboxEntry.js";
import { analyzeStepAssembly, resolveStepReadLimits } from "./step-assembly.js";
import {
  classifyStepSandboxExit,
  parseStepSandboxChildOptions,
  splitStep,
  splitStepInSandbox,
  STEP_READER_ERROR_EXIT_CODE,
  removeStepSandboxSourceEntry,
  StepSandboxStartError,
  stepSandboxPermissionFlags,
  stepSandboxSourceEntry,
} from "./step-sandbox.js";

const fixture = (name: string) => new Uint8Array(fs.readFileSync(path.resolve(__dirname, "fixtures", name)));
const timestamp = "2026-01-01T00:00:00";

describe("the sandbox child in the worker build", () => {
  // The production bundle and compiled parent both depend on these source files.
  it("is part of the tsc build that produces dist/", () => {
    const configPath = path.resolve(__dirname, "../../tsconfig.json");
    const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
    expect(error).toBeUndefined();
    const parsed = ts.parseJsonConfigFileContent(config, ts.sys, path.dirname(configPath));
    const files = parsed.fileNames.map((file) => path.resolve(file));
    expect(files).toContain(path.resolve(__dirname, "step-sandbox-child.ts"));
    expect(files).toContain(path.resolve(__dirname, "step-sandbox-lockdown.ts"));
    expect(files).toContain(path.resolve(__dirname, "step-sandbox.ts"));
    expect(parsed.options.noEmit).toBeFalsy();
  });
});

describe("splitStepInSandbox", () => {
  let entry: string;
  beforeAll(async () => {
    entry = await stepSandboxEntry();
  }, 60_000);

  it("returns the same analysis and part files as the in-process reader", async () => {
    const input = fixture("frame-assembly.step");
    const sandboxed = await splitStepInSandbox(input, { entry, extractParts: true, timestamp });
    const local = splitStep({ input, extractParts: true, timestamp });
    expect(sandboxed.status).toBe("ok");
    expect(sandboxed).toEqual(local);
    if (sandboxed.status !== "ok") return;
    expect(sandboxed.files).toHaveLength(6);
    for (const file of sandboxed.files) {
      const again = analyzeStepAssembly(file.step);
      expect(again.status).toBe("ok");
      const part = sandboxed.structure.parts.find((candidate) => candidate.key === file.partKey)!;
      expect(again.status === "ok" && again.structure.parts[0]!.geometrySignature).toBe(part.geometrySignature);
    }
  }, 60_000);

  it("passes unsupported results through and refuses oversize input without starting a child", async () => {
    expect(await splitStepInSandbox(new TextEncoder().encode("not a step file"), { entry })).toMatchObject({ status: "unsupported", reason: "not_step" });
    expect(await splitStepInSandbox(new Uint8Array(), { entry })).toMatchObject({ status: "unsupported", reason: "empty" });
    expect(await splitStepInSandbox(fixture("frame-assembly.step"), { entry: "/nonexistent/never-run.mjs", limits: { maxChars: 10 } })).toMatchObject({
      status: "unsupported",
      reason: "too_large",
    });
  }, 60_000);

  it("turns a heap-limit breach into a clean resource_limit failure", async () => {
    // Many small products: the index and parsed entities need far more than a 16 MiB heap.
    const products = Array.from({ length: 4000 }, (_, i) => ({ name: `P${i}`, boxes: [{ size: [1 + i, 2, 3] as [number, number, number] }] }));
    const input = new TextEncoder().encode(buildStepText({ products }));
    const started = Date.now();
    const result = await splitStepInSandbox(input, { entry, memoryMb: 16, extractParts: true });
    expect(result).toMatchObject({ status: "unsupported", reason: "resource_limit" });
    expect(Date.now() - started).toBeLessThan(30_000);
    // The same file reads with the default limit: the heap limit, not the file, caused the failure.
    expect((await splitStepInSandbox(input, { entry, extractParts: true })).status).toBe("ok");
  }, 60_000);

  it("turns a timeout into a clean resource_limit failure and kills the child", async () => {
    const products = Array.from({ length: 2000 }, (_, i) => ({ name: `P${i}`, boxes: [{ size: [1 + i, 2, 3] as [number, number, number] }] }));
    const input = new TextEncoder().encode(buildStepText({ products }));
    const result = await splitStepInSandbox(input, { entry, timeoutMs: 1, extractParts: true });
    expect(result).toMatchObject({ status: "unsupported", reason: "resource_limit" });
    expect(result.status === "unsupported" && result.message).toContain("longer than");
  }, 60_000);

  // Scripts that stand in for the child: they speak its protocol (bytes on stdin, one answer on fd 3).
  const script = (name: string, body: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "step-sandbox-script-"));
    const file = path.join(dir, `${name}.mjs`);
    // fd 3 is written with fs.writeSync, as the real child does: Node 25+ refuses net.Socket on it under --permission.
    // Like the real child, writeAll writes bytes, advances by what each write took and waits out EAGAIN.
    const prelude = [
      `import fs from "node:fs";`,
      `const pause = new Int32Array(new SharedArrayBuffer(4));`,
      `const writeAll = (bytes, from = 0, to = bytes.length) => { let at = from; while (at < to) { try { at += fs.writeSync(3, bytes, at, to - at); } catch (error) { if (error.code !== "EAGAIN") throw error; Atomics.wait(pause, 0, 0, 5); } } };`,
      `const reply = (text, code = 0) => { writeAll(Buffer.from(text, "utf8")); fs.closeSync(3); process.exit(code); };`,
    ].join("\n");
    fs.writeFileSync(file, `${prelude}\n${body}\n`);
    return file;
  };
  const afterInput = (body: string) => `process.stdin.resume();\nprocess.stdin.on("end", () => { ${body} });`;

  it("reports a reader that fails on its own as corrupt, never as resource_limit, and a child that cannot start as an error", async () => {
    const input = fixture("frame-assembly.step");
    const readerError = { status: "unsupported", reason: "corrupt" };
    const crash = script("crash", afterInput("throw new Error('boom');"));
    const crashed = await splitStepInSandbox(input, { entry: crash });
    expect(crashed).toMatchObject(readerError);
    expect(crashed.status === "unsupported" && crashed.message).toContain("exit code 1");
    const own = script("own-code", afterInput(`process.exit(${STEP_READER_ERROR_EXIT_CODE});`));
    expect(await splitStepInSandbox(input, { entry: own })).toMatchObject({ ...readerError, message: expect.stringContaining(`exit code ${STEP_READER_ERROR_EXIT_CODE}`) });
    const silent = script("silent", "process.exit(3);");
    expect(await splitStepInSandbox(input, { entry: silent })).toMatchObject(readerError);
    const quiet = script("quiet", afterInput("process.exit(0);"));
    expect(await splitStepInSandbox(input, { entry: quiet })).toMatchObject(readerError);
    // A complete, valid answer from a child that then fails is not trusted; the same answer with exit 0 is.
    const frame = { status: "unsupported", reason: "not_step", message: "A valid answer." };
    const answered = (code: number) => script(`answered-${code}`, afterInput(`reply(${JSON.stringify(JSON.stringify(frame))}, ${code});`));
    expect(await splitStepInSandbox(input, { entry: answered(0) })).toEqual(frame);
    expect(await splitStepInSandbox(input, { entry: answered(4) })).toMatchObject({ ...readerError, message: expect.stringContaining("exit code 4") });
    // A missing entry is a deployment fault, reported as one and never blamed on the file.
    await expect(splitStepInSandbox(input, { entry: path.join(path.dirname(crash), "missing.mjs") })).rejects.toBeInstanceOf(StepSandboxStartError);
    // TypeScript would need a loader the sandbox cannot allow; it is refused rather than run unconfined.
    await expect(splitStepInSandbox(input, { entry: path.resolve(__dirname, "step-sandbox-child.ts") })).rejects.toBeInstanceOf(StepSandboxStartError);
  }, 60_000);

  it("distinguishes a SIGKILL from an abort without heap exhaustion", async () => {
    const input = fixture("frame-assembly.step");
    const killed = script("killed", afterInput("process.kill(process.pid, 'SIGKILL');"));
    const result = await splitStepInSandbox(input, { entry: killed });
    expect(result).toMatchObject({ status: "unsupported", reason: "resource_limit" });
    expect(result.status === "unsupported" && result.message).toContain("signal SIGKILL");
    const aborted = script("aborted", afterInput("process.abort();"));
    expect(await splitStepInSandbox(input, { entry: aborted })).toMatchObject({ status: "unsupported", reason: "corrupt" });
  }, 60_000);

  it("validates every field of the answer and refuses anything inconsistent", async () => {
    const input = fixture("frame-assembly.step");
    const real = splitStep({ input, extractParts: true, timestamp });
    expect(real.status).toBe("ok");
    if (real.status !== "ok") return;
    const answers: unknown[] = [
      "not json",
      { status: "ok" },
      { status: "unsupported", reason: "made_up", message: "x" },
      { ...real, files: [...real.files, { ...real.files[0]!, partKey: "unknown-part" }] },
      { ...real, files: real.files.slice(1) },
      { ...real, files: [...real.files, real.files[0]] },
      { ...real, files: real.files.map((file, i) => (i === 0 ? { ...file, step: 42 } : file)) },
      { ...real, structure: { ...real.structure, rootKeys: ["nowhere"] } },
      { ...real, structure: { ...real.structure, parts: real.structure.parts.map((part, i) => (i === 0 ? { ...part, quantity: -1 } : part)) } },
      { ...real, structure: { ...real.structure, bom: [{ ...real.structure.bom[0]!, key: "nowhere" }] } },
      { ...real, structure: { ...real.structure, stats: { ...real.structure.stats, bodies: "13" } } },
      // A BOM that leaves out a part, or lists one twice.
      { ...real, structure: { ...real.structure, bom: [] } },
      { ...real, structure: { ...real.structure, bom: real.structure.bom.slice(1) } },
      { ...real, structure: { ...real.structure, bom: [...real.structure.bom, real.structure.bom[0]!] } },
      // A BOM line whose quantity disagrees with its part.
      { ...real, structure: { ...real.structure, bom: real.structure.bom.map((line, i) => (i === 0 ? { ...line, quantity: line.quantity + 1 } : line)) } },
      // A cycle: the root assembly lists itself as a child.
      {
        ...real,
        structure: {
          ...real.structure,
          assemblies: real.structure.assemblies.map((assembly) =>
            assembly.key === real.structure.rootKeys[0] ? { ...assembly, children: [...assembly.children, { key: assembly.key, kind: "assembly", quantity: 1 }] } : assembly,
          ),
        },
      },
    ];
    for (const answer of answers) {
      const text = typeof answer === "string" ? answer : JSON.stringify(answer);
      const entry = script("answer", afterInput(`reply(${JSON.stringify(text)});`));
      expect(await splitStepInSandbox(input, { entry, extractParts: true }), text.slice(0, 80)).toMatchObject({ status: "unsupported", reason: "corrupt" });
    }
    // The real answer, sent by a stand-in, passes the same checks.
    const good = script("good", afterInput(`reply(${JSON.stringify(JSON.stringify(real))});`));
    expect(await splitStepInSandbox(input, { entry: good, extractParts: true })).toEqual(real);
  }, 60_000);

  it("honors a small result cap and keeps an over-long timeout within Node's timer range", async () => {
    const input = fixture("frame-assembly.step");
    const small = await splitStepInSandbox(input, { entry, extractParts: true, maxResultBytes: 512 });
    expect(small).toMatchObject({ status: "unsupported", reason: "resource_limit" });
    // 2^31 ms would fire after 1 ms if passed through; clamped, the file reads normally.
    expect((await splitStepInSandbox(input, { entry, timeoutMs: 2 ** 31 })).status).toBe("ok");
    expect((await splitStepInSandbox(input, { entry, timeoutMs: Number.NaN, maxResultBytes: Number.NaN })).status).toBe("ok");
  }, 60_000);

  it("stops reading an answer at maxResultBytes and fails the file", async () => {
    // 8 MiB of answer against a 1 MiB cap: the parent keeps none of it and kills the child.
    const flood = script(
      "flood",
      afterInput("const block = Buffer.alloc(1 << 20, 120); for (let n = 0; n < 8; n += 1) writeAll(block); process.exit(0);"),
    );
    const result = await splitStepInSandbox(fixture("frame-assembly.step"), { entry: flood, maxResultBytes: 1 << 20 });
    expect(result).toMatchObject({ status: "unsupported", reason: "resource_limit" });
    expect(result.status === "unsupported" && result.message).toContain("larger than");
  }, 60_000);

  it("reads a large, slowly written answer to the end before judging it", async () => {
    const input = fixture("frame-assembly.step");
    const real = splitStep({ input, extractParts: true, timestamp });
    // The answer arrives in small pieces with pauses, then the child exits at once: nothing may be cut off.
    const slow = script(
      "slow",
      afterInput(
        `const bytes = Buffer.from(${JSON.stringify(JSON.stringify(real))}, "utf8"); let at = 0; const step = () => { if (at >= bytes.length) { fs.closeSync(3); return process.exit(0); } const to = Math.min(at + 65536, bytes.length); writeAll(bytes, at, to); at = to; setTimeout(step, 2); }; step();`,
      ),
    );
    expect(await splitStepInSandbox(input, { entry: slow, extractParts: true })).toEqual(real);
  }, 60_000);

  it("streams the file to the child and gives it no environment", async () => {
    const input = fixture("frame-assembly.step");
    const probe = script(
      "probe",
      "const parts = []; process.stdin.on('data', (c) => parts.push(c)); process.stdin.on('end', () => reply(JSON.stringify({ status: 'unsupported', reason: 'corrupt', message: `${Object.keys(process.env).filter(k => !(process.platform === 'darwin' && k === '__CF_USER_TEXT_ENCODING')).length}:${Buffer.concat(parts).length}` })));",
    );
    expect(await splitStepInSandbox(input, { entry: probe })).toMatchObject({ message: `0:${input.length}` });
  }, 60_000);

  it("parses the child options defensively, and the child applies its own read limit", async () => {
    expect(parseStepSandboxChildOptions(JSON.stringify({ limits: { maxChars: 10 } })).limits.maxChars).toBe(10);
    expect(parseStepSandboxChildOptions("{not json").limits.maxChars).toBe(resolveStepReadLimits(undefined).maxChars);
    expect(parseStepSandboxChildOptions(JSON.stringify({ extractParts: "yes" })).extractParts).toBe(false);
    // Run the real child directly with a 10-character limit and a whole file on stdin.
    const child = spawn(process.execPath, [entry, JSON.stringify({ limits: { maxChars: 10 } })], { env: {}, stdio: ["pipe", "ignore", "ignore", "pipe"] });
    const parts: Buffer[] = [];
    (child.stdio[3] as NodeJS.ReadableStream).on("data", (chunk: Buffer) => parts.push(chunk));
    child.stdin!.on("error", () => {});
    child.stdin!.end(fixture("frame-assembly.step"));
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    expect(code).toBe(0);
    expect(JSON.parse(Buffer.concat(parts).toString("utf8"))).toMatchObject({ status: "unsupported", reason: "too_large" });
  }, 60_000);
});

describe("the sandbox's confinement", () => {
  let hostile: string;
  let server: net.Server;
  let port: number;
  let connections = 0;
  // Outside the child's own directory: the worker's package.json.
  const outsideFile = fs.realpathSync(path.resolve(__dirname, "../../package.json"));
  const input = fixture("frame-assembly.step");
  const orders = (mode: string) => new TextEncoder().encode(JSON.stringify({ mode, outsideFile, port }));

  beforeAll(async () => {
    hostile = await stepSandboxHostileEntry();
    server = net.createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as net.AddressInfo).port;
    return () => new Promise<void>((resolve) => server.close(() => resolve()));
  }, 60_000);

  it("refuses reads outside the child's directory, writes, the network, processes and workers", async () => {
    let signals = 0;
    const onSignal = () => { signals += 1; };
    process.on("SIGUSR1", onSignal);
    try {
      const result = await splitStepInSandbox(orders("probe"), { entry: hostile });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(result.status).toBe("unsupported");
      const seen = JSON.parse(result.status === "unsupported" ? result.message : "{}") as Record<string, string>;
      const denied = "ERR_STEP_READER_DENIED";
      expect(seen).toEqual({
        readOwn: "allowed",
        readOutside: "ERR_ACCESS_DENIED",
        write: "ERR_ACCESS_DENIED",
        netConnect: denied,
        namedConnect: denied,
        socket: denied,
        // Classes and functions reached without the module exports.
        stdinConstructor: denied,
        prototypeConnect: denied,
        builtinModule: denied,
        legacyTls: denied,
        legacyClient: denied,
        globalAgent: denied,
        legacyServer: denied,
        pipeHandle: denied,
        binding: denied,
        linkedBinding: denied,
        dlopen: denied,
        killParent: denied,
        debugParent: denied,
        httpGet: denied,
        fetch: denied,
        udp: denied,
        dns: denied,
        spawn: denied,
        worker: denied,
        sqlite: expect.stringMatching(/^(ERR_STEP_READER_DENIED|ERR_UNKNOWN_BUILTIN_MODULE)$/),
        heapSnapshot: denied,
        report: denied,
        reportOnFatalError: denied,
        loadEnvFile: denied,
        register: denied,
      });
      for (const name of ["sqlite-probe.db", "heap.heapsnapshot", "report.json"]) {
        expect(fs.existsSync(path.join(path.dirname(hostile), name))).toBe(false);
      }
      expect(connections).toBe(0);
      expect(signals).toBe(0);
    } finally {
      process.off("SIGUSR1", onSignal);
    }
  }, 60_000);

  it("turns a refused read or connection, or a thrown error, into a clean unsupported result", async () => {
    for (const mode of ["read", "connect", "stdinConnect", "throw"]) {
      expect(await splitStepInSandbox(orders(mode), { entry: hostile }), mode).toMatchObject({ status: "unsupported", reason: "corrupt" });
    }
    expect(connections).toBe(0);
  }, 60_000);

  it("denies reads outside the directory by the permission model alone, without the lockdown", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "step-sandbox-plain-"));
    const entry = path.join(dir, "plain.mjs");
    fs.writeFileSync(
      entry,
      `import fs from "node:fs";\nlet code = "allowed";\ntry { fs.readFileSync(${JSON.stringify(outsideFile)}); } catch (error) { code = error.code; }\nfs.writeSync(3, JSON.stringify({ status: "unsupported", reason: "corrupt", message: code }));\nprocess.exit(0);\n`,
    );
    expect(await splitStepInSandbox(input, { entry })).toMatchObject({ message: "ERR_ACCESS_DENIED" });
  }, 60_000);

  it("chooses the permission flag this Node has, grants only reads of the child's directory, and refuses a Node without one", () => {
    expect(stepSandboxPermissionFlags("/app/dist/cad-import", new Set(["--permission", "--allow-fs-read"]))).toEqual([
      "--permission",
      "--allow-fs-read=/app/dist/cad-import",
      "--no-addons",
    ]);
    expect(stepSandboxPermissionFlags("/x", new Set(["--experimental-permission", "--allow-fs-read"]))?.[0]).toBe("--experimental-permission");
    expect(stepSandboxPermissionFlags("/x", new Set(["--permission", "--allow-fs-read", "--disable-sigusr1"]))).toContain("--disable-sigusr1");
    expect(stepSandboxPermissionFlags("/x", new Set(["--permission", "--allow-fs-read", "--no-experimental-sqlite"]))).toContain("--no-experimental-sqlite");
    expect(stepSandboxPermissionFlags("/x", new Set(["--permission", "--allow-fs-read"]))).not.toContain("--no-experimental-sqlite");
    expect(stepSandboxPermissionFlags("/x", new Set(["--permission", "--allow-fs-read"]))).not.toContain("--disable-sigusr1");
    expect(stepSandboxPermissionFlags("/x", new Set())).toBeNull();
    const current = stepSandboxPermissionFlags("/x");
    expect(current).not.toBeNull();
    expect(current!.filter((flag) => flag.startsWith("--allow-"))).toEqual(["--allow-fs-read=/x"]);
  });

  it("classifies resource limits separately from crash signals", () => {
    const end = { code: 0, signal: null, timedOut: false, overflow: false, received: 10 };
    expect(classifyStepSandboxExit(end)).toBe("answer");
    expect(classifyStepSandboxExit({ ...end, code: null, signal: "SIGKILL", timedOut: true })).toBe("timeout");
    expect(classifyStepSandboxExit({ ...end, code: null, signal: "SIGKILL", overflow: true })).toBe("answer_too_large");
    expect(classifyStepSandboxExit({ ...end, code: null, signal: "SIGKILL" })).toBe("killed");
    for (const signal of ["SIGSEGV", "SIGBUS", "SIGILL", "SIGFPE", "SIGABRT"] as const) {
      expect(classifyStepSandboxExit({ ...end, code: null, signal }), signal).toBe("reader_error");
    }
    expect(classifyStepSandboxExit({ ...end, code: 134 })).toBe("reader_error");
    expect(classifyStepSandboxExit({ ...end, code: null, signal: "SIGABRT", heapOutOfMemory: true })).toBe("killed");
    expect(classifyStepSandboxExit({ ...end, code: 134, heapOutOfMemory: true })).toBe("killed");
    expect(classifyStepSandboxExit({ ...end, code: 1 })).toBe("reader_error");
    expect(classifyStepSandboxExit({ ...end, code: STEP_READER_ERROR_EXIT_CODE })).toBe("reader_error");
    expect(classifyStepSandboxExit({ ...end, received: 0 })).toBe("reader_error");
  });
});

describe("the compiled sandbox child", () => {
  it("runs the production build and denies reads of sibling worker modules", async () => {
    const worker = path.resolve(__dirname, "../..");
    // Keep Node's package and dependency resolution identical to worker/dist, without sharing its files.
    const outDir = fs.mkdtempSync(path.join(worker, ".step-sandbox-build-"));
    try {
      execFileSync(path.join(worker, "node_modules/.bin/tsc"), ["-p", "tsconfig.json", "--outDir", outDir], { cwd: worker, stdio: "pipe" });
      execFileSync(path.join(worker, "node_modules/.bin/esbuild"), [
        "src/cad-import/step-sandbox-child.ts", "--bundle", "--platform=node", "--format=esm", "--target=node20",
        `--outfile=${path.join(outDir, "step-sandbox-child/step-sandbox-child.mjs")}`,
      ], { cwd: worker, stdio: "pipe" });
      const compiled = path.join(outDir, "cad-import", "step-sandbox.js");
      const childDir = path.join(outDir, "step-sandbox-child");
      const childEntry = path.join(childDir, "step-sandbox-child.mjs");
      const sibling = path.join(outDir, "cad-import", "package-import.js");
      expect(fs.readdirSync(childDir)).toEqual(["step-sandbox-child.mjs"]);
      expect(fs.readFileSync(childEntry, "utf8")).toContain("ERR_STEP_READER_DENIED");
      expect(fs.existsSync(sibling)).toBe(true);

      const fixturePath = path.resolve(__dirname, "fixtures", "frame-assembly.step");
      const run = `const { splitStepInSandbox } = await import(${JSON.stringify(pathToFileURL(compiled).href)});
  const fs = await import("node:fs");
  const result = await splitStepInSandbox(new Uint8Array(fs.readFileSync(${JSON.stringify(fixturePath)})), { extractParts: true, timestamp: ${JSON.stringify(timestamp)} });
  process.stdout.write(JSON.stringify(result));`;
      const child = spawn(process.execPath, ["--input-type=module", "-e", run], { cwd: outDir, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout!.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
      child.stderr!.on("data", (chunk: Buffer) => (err += chunk.toString("utf8")));
      const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
      expect(code, err).toBe(0);
      expect(JSON.parse(out)).toEqual(splitStep({ input: fixture("frame-assembly.step"), extractParts: true, timestamp }));

      // Exercise the default production entry itself with an attempted sibling read.
      const bundle = fs.readFileSync(childEntry, "utf8");
      try {
        fs.writeFileSync(childEntry, `import fsProbe from "node:fs"; fsProbe.readFileSync(${JSON.stringify(sibling)});\n${bundle}`);
        const hostileRun = `const { splitStepInSandbox } = await import(${JSON.stringify(pathToFileURL(compiled).href)});
  const result = await splitStepInSandbox(new Uint8Array([1]));
  process.stdout.write(JSON.stringify(result));`;
        const result = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", hostileRun], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
        expect(result).toMatchObject({ status: "unsupported", reason: "corrupt", message: expect.stringContaining("exit code") });
      } finally {
        fs.writeFileSync(childEntry, bundle);
      }

      // A stand-in in the exact production entry directory receives the same permission grant.
      const probe = path.join(childDir, "read-probe.mjs");
      try {
        fs.writeFileSync(probe, `import fs from "node:fs"; let message = "allowed"; try { fs.readFileSync(${JSON.stringify(sibling)}); } catch (error) { message = error.code; } fs.writeSync(3, JSON.stringify({ status: "unsupported", reason: "corrupt", message }));`);
        const probeRun = `const { splitStepInSandbox } = await import(${JSON.stringify(pathToFileURL(compiled).href)});
  const result = await splitStepInSandbox(new Uint8Array([1]), { entry: ${JSON.stringify(probe)} });
  process.stdout.write(JSON.stringify(result));`;
        const result = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", probeRun], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
        expect(result).toEqual({ status: "unsupported", reason: "corrupt", message: "ERR_ACCESS_DENIED" });
      } finally {
        fs.unlinkSync(probe);
      }
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("the sandbox child run from source", () => {
  // `npm run dev` and `npm start` run the worker through tsx, so this module's own URL ends in .ts, as
  // it does under vitest. The default child must still be plain JavaScript and still be confined.
  it("bundles the default child to plain JavaScript alone in a private directory, once per process", async () => {
    const entry = await stepSandboxSourceEntry();
    expect(path.basename(entry)).toBe("step-sandbox-child.mjs");
    expect(fs.readdirSync(path.dirname(entry))).toEqual(["step-sandbox-child.mjs"]);
    expect(fs.statSync(path.dirname(entry)).mode & 0o077).toBe(0);
    // The lockdown is part of the bundle.
    expect(fs.readFileSync(entry, "utf8")).toContain("ERR_STEP_READER_DENIED");
    expect(await stepSandboxSourceEntry()).toBe(entry);
  }, 60_000);

  it("removes its temporary directory in the exit cleanup, and the next call builds a new bundle", async () => {
    const entry = await stepSandboxSourceEntry();
    expect(process.listeners("exit")).toContain(removeStepSandboxSourceEntry);
    removeStepSandboxSourceEntry();
    expect(fs.existsSync(path.dirname(entry))).toBe(false);
    const again = await stepSandboxSourceEntry();
    expect(again).not.toBe(entry);
    expect(fs.existsSync(again)).toBe(true);
  }, 60_000);

  it("rebuilds the bundle when its file has gone, sharing one build between concurrent callers", async () => {
    const entry = await stepSandboxSourceEntry();
    fs.rmSync(entry);
    const [first, second] = [stepSandboxSourceEntry(), stepSandboxSourceEntry()];
    expect(first).toBe(second);
    const rebuilt = await first;
    expect(rebuilt).not.toBe(entry);
    expect(fs.existsSync(rebuilt)).toBe(true);
    expect(fs.existsSync(path.dirname(entry))).toBe(false);
    expect(await splitStepInSandbox(new TextEncoder().encode("not a step file"))).toMatchObject({ status: "unsupported", reason: "not_step" });
  }, 60_000);

  it("reads a STEP file with no entry given, as the worker does from source", async () => {
    const input = fixture("frame-assembly.step");
    expect(await splitStepInSandbox(input, { extractParts: true, timestamp })).toEqual(splitStep({ input, extractParts: true, timestamp }));
  }, 60_000);

  it("reads a STEP file through tsx, exactly as `npm start` runs the worker", async () => {
    const worker = path.resolve(__dirname, "../..");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "step-sandbox-tsx-"));
    const script = path.join(dir, "run.mts");
    const fixturePath = path.resolve(__dirname, "fixtures", "frame-assembly.step");
    fs.writeFileSync(
      script,
      `import fs from "node:fs";
import { splitStepInSandbox } from ${JSON.stringify(pathToFileURL(path.resolve(__dirname, "step-sandbox.ts")).href)};
const result = await splitStepInSandbox(new Uint8Array(fs.readFileSync(${JSON.stringify(fixturePath)})), { extractParts: true, timestamp: ${JSON.stringify(timestamp)} });
process.stdout.write(JSON.stringify(result));
`,
    );
    const tsx = path.join(worker, "node_modules", "tsx", "dist", "cli.mjs");
    const child = spawn(process.execPath, [tsx, script], { cwd: worker, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout!.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    child.stderr!.on("data", (chunk: Buffer) => (err += chunk.toString("utf8")));
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    expect(code, err).toBe(0);
    expect(JSON.parse(out)).toEqual(splitStep({ input: fixture("frame-assembly.step"), extractParts: true, timestamp }));
  }, 120_000);
});
