// @vitest-environment node
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { buildStepText } from "../../test-support/stepBuilder.js";
import { stepSandboxEntry } from "../../test-support/stepSandboxEntry.js";
import { analyzeStepAssembly, resolveStepReadLimits } from "./step-assembly.js";
import { parseStepSandboxChildOptions, splitStep, splitStepInSandbox, StepSandboxStartError } from "./step-sandbox.js";

const fixture = (name: string) => new Uint8Array(fs.readFileSync(path.resolve(__dirname, "fixtures", name)));
const timestamp = "2026-01-01T00:00:00";

describe("the sandbox child in the worker build", () => {
  // In production the default entry is dist/cad-import/step-sandbox-child.js next to the
  // compiled step-sandbox.js; the tests above use a bundled copy, so check the build emits it.
  it("is part of the tsc build that produces dist/", () => {
    const configPath = path.resolve(__dirname, "../../tsconfig.json");
    const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
    expect(error).toBeUndefined();
    const parsed = ts.parseJsonConfigFileContent(config, ts.sys, path.dirname(configPath));
    const files = parsed.fileNames.map((file) => path.resolve(file));
    expect(files).toContain(path.resolve(__dirname, "step-sandbox-child.ts"));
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
    fs.writeFileSync(file, `import net from "node:net";\nconst reply = (text, code = 0) => { const out = new net.Socket({ fd: 3, readable: false }); out.end(text, () => process.exit(code)); };\n${body}\n`);
    return file;
  };
  const afterInput = (body: string) => `process.stdin.resume();\nprocess.stdin.on("end", () => { ${body} });`;

  it("turns a crash into resource_limit, and a child that cannot start into an error", async () => {
    const input = fixture("frame-assembly.step");
    const crash = script("crash", afterInput("throw new Error('boom');"));
    expect(await splitStepInSandbox(input, { entry: crash })).toMatchObject({ status: "unsupported", reason: "resource_limit" });
    const silent = script("silent", "process.exit(3);");
    expect(await splitStepInSandbox(input, { entry: silent })).toMatchObject({ status: "unsupported", reason: "resource_limit" });
    const quiet = script("quiet", afterInput("process.exit(0);"));
    expect(await splitStepInSandbox(input, { entry: quiet })).toMatchObject({ status: "unsupported", reason: "resource_limit" });
    // A complete answer from a child that then fails is not trusted.
    const failedAfter = script("failed-after", afterInput("reply(JSON.stringify({ status: 'unsupported', reason: 'corrupt', message: 'x' }), 4);"));
    expect(await splitStepInSandbox(input, { entry: failedAfter })).toMatchObject({ status: "unsupported", reason: "resource_limit" });
    // A missing entry makes node exit at once: the file is not to blame, but the import still fails closed.
    // A missing entry is a deployment fault, reported as one and never blamed on the file.
    await expect(splitStepInSandbox(input, { entry: path.join(path.dirname(crash), "missing.mjs") })).rejects.toBeInstanceOf(StepSandboxStartError);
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
      afterInput("const out = new net.Socket({ fd: 3, readable: false }); const block = 'x'.repeat(1 << 20); let n = 0; const pump = () => { while (n < 8) { n += 1; if (!out.write(block)) return out.once('drain', pump); } out.end(() => process.exit(0)); }; pump();"),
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
        `const text = ${JSON.stringify(JSON.stringify(real))}; const out = new net.Socket({ fd: 3, readable: false }); let at = 0; const step = () => { if (at >= text.length) return out.end(() => process.exit(0)); out.write(text.slice(at, at + 65536)); at += 65536; setTimeout(step, 2); }; step();`,
      ),
    );
    expect(await splitStepInSandbox(input, { entry: slow, extractParts: true })).toEqual(real);
  }, 60_000);

  it("streams the file to the child and gives it no environment", async () => {
    const input = fixture("frame-assembly.step");
    const probe = script(
      "probe",
      "const parts = []; process.stdin.on('data', (c) => parts.push(c)); process.stdin.on('end', () => reply(JSON.stringify({ status: 'unsupported', reason: 'corrupt', message: `${Object.keys(process.env).length}:${Buffer.concat(parts).length}` })));",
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
