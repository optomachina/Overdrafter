// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildStepText } from "../../test-support/stepBuilder.js";
import { stepSandboxEntry } from "../../test-support/stepSandboxEntry.js";
import { analyzeStepAssembly } from "./step-assembly.js";
import { splitStep, splitStepInSandbox, StepSandboxStartError } from "./step-sandbox.js";

const fixture = (name: string) => new Uint8Array(fs.readFileSync(path.resolve(__dirname, "fixtures", name)));
const timestamp = "2026-01-01T00:00:00";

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
    expect((await splitStepInSandbox(input, { entry })).status).toBe("ok");
  }, 60_000);

  it("turns a timeout into a clean resource_limit failure and kills the child", async () => {
    const products = Array.from({ length: 2000 }, (_, i) => ({ name: `P${i}`, boxes: [{ size: [1 + i, 2, 3] as [number, number, number] }] }));
    const input = new TextEncoder().encode(buildStepText({ products }));
    const result = await splitStepInSandbox(input, { entry, timeoutMs: 1, extractParts: true });
    expect(result).toMatchObject({ status: "unsupported", reason: "resource_limit" });
    expect(result.status === "unsupported" && result.message).toContain("longer than");
  }, 60_000);

  it("turns a crash into resource_limit, and a child that cannot start into an error", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "step-sandbox-crash-"));
    const crash = path.join(dir, "crash.mjs");
    fs.writeFileSync(crash, "process.once('message', () => { throw new Error('boom'); });\n");
    expect(await splitStepInSandbox(fixture("frame-assembly.step"), { entry: crash })).toMatchObject({ status: "unsupported", reason: "resource_limit" });
    const silent = path.join(dir, "silent.mjs");
    fs.writeFileSync(silent, "process.exit(3);\n");
    expect(await splitStepInSandbox(fixture("frame-assembly.step"), { entry: silent })).toMatchObject({ status: "unsupported", reason: "resource_limit" });
    const garbled = path.join(dir, "garbled.mjs");
    fs.writeFileSync(garbled, "process.once('message', () => process.send({ status: 'ok' }, () => process.exit(0)));\n");
    expect(await splitStepInSandbox(fixture("frame-assembly.step"), { entry: garbled })).toMatchObject({ status: "unsupported", reason: "corrupt" });
    // A missing entry makes node exit at once: the file is not to blame, but the import still fails closed.
    const missing = await splitStepInSandbox(fixture("frame-assembly.step"), { entry: path.join(dir, "missing.mjs") }).catch((error: unknown) => error);
    expect(missing instanceof StepSandboxStartError || (missing as { reason?: string }).reason === "resource_limit").toBe(true);
  }, 60_000);

  it("gives the child no environment", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "step-sandbox-env-"));
    const probe = path.join(dir, "probe.mjs");
    fs.writeFileSync(
      probe,
      "process.once('message', () => process.send({ status: 'unsupported', reason: 'corrupt', message: String(Object.keys(process.env).length) }, () => process.exit(0)));\n",
    );
    expect(await splitStepInSandbox(fixture("frame-assembly.step"), { entry: probe })).toMatchObject({ message: "0" });
  }, 60_000);
});
