#!/usr/bin/env node
/**
 * Advisory CLA check for pull requests.
 *
 * The repository owner and bot authors are exempt. Everyone else must include
 * a checked CLA checkbox or a Signed-off-CLA line in the pull request body.
 * This script is not a required GitHub status check and must not be added to
 * branch protection without an owner decision.
 *
 * Usage:
 *   node scripts/check-cla.mjs --author-login LOGIN --author-type TYPE \
 *     --owner OWNER --body-file PATH
 *
 * Exit 0 on pass, 1 when agreement is missing, 2 on usage errors.
 * The pull request body is never printed.
 */
import { readFileSync } from "node:fs";
import process from "node:process";

import { isEntryPoint } from "./lib/entry-point.mjs";

// Match the PR template sentence, not a checked line that merely mentions "CLA".
export const CHECKBOX_AGREEMENT =
  /^\s*[-*+]\s*\[x\]\s+I have read and agree to the (Individual )?Contributor License Agreement\b/im;
export const SIGNATURE_AGREEMENT =
  /^\s*Signed-off-CLA\s*:/im;

/**
 * @param {{ login?: string | null, type?: string | null }} author
 * @param {string | null | undefined} repositoryOwner
 * @returns {boolean}
 */
export function isExemptAuthor(author, repositoryOwner) {
  const login = String(author?.login ?? "").trim();
  const type = String(author?.type ?? "").trim();
  const owner = String(repositoryOwner ?? "").trim();
  if (type.toLowerCase() === "bot") return true;
  if (login.endsWith("[bot]")) return true;
  if (login && owner && login.toLowerCase() === owner.toLowerCase()) return true;
  return false;
}

/**
 * @param {string | null | undefined} body
 * @returns {boolean}
 */
export function prBodyAgreesToCla(body) {
  const text = String(body ?? "").replace(/\r\n?/g, "\n");
  if (!text.trim()) return false;
  const withoutComments = text.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const lines = withoutComments.split("\n");
  return lines.some((line) => CHECKBOX_AGREEMENT.test(line) || SIGNATURE_AGREEMENT.test(line));
}

/**
 * @param {{ login?: string | null, type?: string | null }} author
 * @param {string | null | undefined} repositoryOwner
 * @param {string | null | undefined} body
 * @returns {{ ok: boolean, reason: string }}
 */
export function evaluateClaAgreement(author, repositoryOwner, body) {
  const login = String(author?.login ?? "").trim() || "unknown";
  if (isExemptAuthor(author, repositoryOwner)) {
    const type = String(author?.type ?? "").trim();
    const why =
      type.toLowerCase() === "bot" || login.endsWith("[bot]")
        ? "is a bot"
        : "is the repository owner";
    return { ok: true, reason: `CLA check passed: author ${login} ${why}` };
  }
  if (prBodyAgreesToCla(body)) {
    return {
      ok: true,
      reason: `CLA check passed: pull request body includes a CLA agreement from ${login}`,
    };
  }
  return {
    ok: false,
    reason:
      `CLA check failed: author ${login} is not the repository owner or a bot, ` +
      "and the pull request body does not contain a checked CLA agreement " +
      "checkbox or a Signed-off-CLA line. See CLA.md and CONTRIBUTING.md.",
  };
}

/**
 * @param {string[]} argv
 * @returns {{ authorLogin: string, authorType: string, owner: string, bodyFile: string }}
 */
export function parseArgs(argv) {
  const flags = {
    "--author-login": "authorLogin",
    "--author-type": "authorType",
    "--owner": "owner",
    "--body-file": "bodyFile",
  };
  /** @type {Record<string, string>} */
  const values = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const key = flags[flag];
    if (!key) {
      throw new Error(`unknown argument: ${flag}`);
    }
    const value = argv[i + 1];
    if (typeof value !== "string" || value.startsWith("--")) {
      throw new Error(`${flag} requires a value`);
    }
    values[key] = value;
    i += 1;
  }
  for (const flag of Object.keys(flags)) {
    const key = flags[flag];
    if (typeof values[key] !== "string" || values[key] === "") {
      throw new Error(`${flag} is required`);
    }
  }
  return {
    authorLogin: values.authorLogin,
    authorType: values.authorType,
    owner: values.owner,
    bodyFile: values.bodyFile,
  };
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `Usage: node scripts/check-cla.mjs --author-login LOGIN --author-type TYPE --owner OWNER --body-file PATH\n${message}\n`,
    );
    process.exitCode = 2;
    return;
  }

  let body;
  try {
    body = readFileSync(options.bodyFile, "utf8");
  } catch {
    process.stderr.write(`CLA check failed: could not read body file\n`);
    process.exitCode = 1;
    return;
  }

  const result = evaluateClaAgreement(
    { login: options.authorLogin, type: options.authorType },
    options.owner,
    body,
  );
  const stream = result.ok ? process.stdout : process.stderr;
  stream.write(`${result.reason}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

if (isEntryPoint(import.meta.url)) {
  main(process.argv.slice(2));
}
