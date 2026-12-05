import { mkdtempSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  evaluateClaAgreement,
  isExemptAuthor,
  parseArgs,
  prBodyAgreesToCla,
} from "./check-cla.mjs";

const script = join(process.cwd(), "scripts/check-cla.mjs");

const agreedBody = `## Summary

A change.

## Contributor License Agreement

- [x] I have read and agree to the Individual Contributor License Agreement.
`;

const unsignedBody = `## Summary

A change.

## Contributor License Agreement

- [ ] I have read and agree to the Individual Contributor License Agreement.
`;

describe("isExemptAuthor", () => {
  it("exempts the repository owner, case-insensitively", () => {
    expect(isExemptAuthor({ login: "OptoMachina", type: "User" }, "optomachina")).toBe(true);
  });

  it("exempts GitHub bot authors by type or login", () => {
    expect(isExemptAuthor({ login: "dependabot[bot]", type: "Bot" }, "optomachina")).toBe(true);
    expect(isExemptAuthor({ login: "overdrafter-verifier[bot]", type: "User" }, "optomachina")).toBe(
      true,
    );
  });

  it("does not exempt other human authors", () => {
    expect(isExemptAuthor({ login: "alice", type: "User" }, "optomachina")).toBe(false);
    expect(isExemptAuthor({ login: "Hexseeker", type: "User" }, "optomachina")).toBe(false);
  });
});

describe("prBodyAgreesToCla", () => {
  it("accepts a checked CLA checkbox and a Signed-off-CLA line", () => {
    expect(prBodyAgreesToCla(agreedBody)).toBe(true);
    expect(prBodyAgreesToCla("- [X] I have read and agree to the Contributor License Agreement")).toBe(true);
    expect(prBodyAgreesToCla("Signed-off-CLA: Alice Example")).toBe(true);
  });

  it("rejects an unchecked box, a commented box, or an unrelated checkbox", () => {
    expect(prBodyAgreesToCla(unsignedBody)).toBe(false);
    expect(
      prBodyAgreesToCla("<!--\n- [x] I have read and agree to the Individual Contributor License Agreement.\n-->"),
    ).toBe(false);
    expect(prBodyAgreesToCla("- [x] Docs updated")).toBe(false);
    expect(prBodyAgreesToCla("- [x] I do not agree to the CLA")).toBe(false);
    expect(prBodyAgreesToCla("- [x] I have not read the CLA")).toBe(false);
    expect(prBodyAgreesToCla("")).toBe(false);
  });
});

describe("evaluateClaAgreement", () => {
  it("passes exempt authors even without an agreement line", () => {
    const result = evaluateClaAgreement({ login: "optomachina", type: "User" }, "optomachina", "");
    expect(result.ok).toBe(true);
    expect(result.reason).toMatch(/repository owner/);
  });

  it("fails a non-exempt author with no agreement", () => {
    const result = evaluateClaAgreement({ login: "alice", type: "User" }, "optomachina", unsignedBody);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/alice/);
    expect(result.reason).not.toMatch(/I have read and agree/);
  });
});

describe("parseArgs and CLI", () => {
  it("requires the documented flags", () => {
    expect(() => parseArgs(["--author-login", "alice"])).toThrow(/--author-type is required/);
    expect(
      parseArgs(["--author-login", "alice", "--author-type", "User", "--owner", "optomachina", "--body-file", "x"]),
    ).toEqual({
      authorLogin: "alice",
      authorType: "User",
      owner: "optomachina",
      bodyFile: "x",
    });
  });

  it("exits 0 for an agreement and 1 without printing the body", () => {
    const dir = mkdtempSync(join(tmpdir(), "check-cla-"));
    const agreed = join(dir, "agreed.md");
    const unsigned = join(dir, "unsigned.md");
    writeFileSync(agreed, agreedBody);
    writeFileSync(unsigned, `${unsignedBody}\nSECRET_SHOULD_NOT_APPEAR=1\n`);

    const pass = spawnSync(process.execPath, [script, "--author-login", "alice", "--author-type", "User", "--owner", "optomachina", "--body-file", agreed], {
      encoding: "utf8",
    });
    expect(pass.status).toBe(0);
    expect(pass.stdout).toMatch(/CLA check passed/);

    const fail = spawnSync(process.execPath, [script, "--author-login", "alice", "--author-type", "User", "--owner", "optomachina", "--body-file", unsigned], {
      encoding: "utf8",
    });
    expect(fail.status).toBe(1);
    expect(`${fail.stdout}${fail.stderr}`).toMatch(/CLA check failed/);
    expect(`${fail.stdout}${fail.stderr}`).not.toMatch(/SECRET_SHOULD_NOT_APPEAR/);
  });
});
