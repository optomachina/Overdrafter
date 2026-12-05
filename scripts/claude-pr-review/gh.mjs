/**
 * gh argv builders and a PATH-free runner for Claude PR QA scripts.
 * `gh api` has no --repo flag (the owner/repo belongs in the endpoint).
 * `gh pr view` and `gh pr comment` do take --repo as a separate flag.
 * The binary is always an absolute path (GH_BIN or a fixed-directory lookup).
 */
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants as fsConstants,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute } from "node:path";
import { resolveFixedBinary } from "../lib/fixed-binaries.mjs";

const SAFE_BIN_DIRS = ["/usr/bin", "/bin", "/usr/local/bin"];

export function resolveBinary(name, options = {}) {
  return resolveFixedBinary(name, { dirs: SAFE_BIN_DIRS, ...options });
}

/**
 * Absolute gh path. Empty GH_BIN uses the fixed-directory lookup. A set
 * GH_BIN must be an absolute, regular, executable file owned by the current
 * user or root and not group- or world-writable; a bad override does not
 * fall back to the lookup.
 */
export function resolveGhBin(env = process.env, { lookup = resolveBinary } = {}) {
  const override = env.GH_BIN;
  if (override === undefined || override === "") return lookup("gh");
  const fail = (reason) => new Error(`GH_BIN ${reason} (got ${JSON.stringify(override)})`);
  if (!isAbsolute(override)) throw fail("must be an absolute path");
  let target;
  try {
    target = realpathSync(override);
  } catch {
    throw fail("does not exist");
  }
  const stat = statSync(target);
  if (!stat.isFile()) throw fail("is not a regular file");
  if (stat.uid !== 0 && stat.uid !== process.getuid?.()) throw fail("must be owned by the current user or root");
  if ((stat.mode & 0o022) !== 0) throw fail("is group- or world-writable");
  try {
    accessSync(target, fsConstants.X_OK);
  } catch {
    throw fail("is not executable");
  }
  return target;
}

const REPO = /^[\w.-]+\/[\w.-]+$/;
const API_ENDPOINT = /^repos\/[\w.-]+\/[\w.-]+\//;
const API_FLAGS_NO_VALUE = new Set(["--paginate"]);
const API_FLAGS_WITH_VALUE = new Set(["--jq", "-q"]);

function isRepoFlag(arg) {
  return arg === "--repo" || arg === "-R" || String(arg).startsWith("--repo=") || String(arg).startsWith("-R=");
}

/** Reject flags `gh api` does not accept, and any write-oriented api flags. */
export function assertGhApiArgs(args) {
  if (!Array.isArray(args) || args[0] !== "api") throw new Error("expected gh api argv");
  if (args.some(isRepoFlag)) {
    throw new Error("gh api does not accept --repo; put the owner/repo in the endpoint path");
  }
  const rest = args.slice(1);
  let endpoint = null;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (API_FLAGS_NO_VALUE.has(arg)) continue;
    if (API_FLAGS_WITH_VALUE.has(arg)) {
      if (!rest[i + 1]) throw new Error(`gh api ${arg} requires a value`);
      i += 1;
      continue;
    }
    if (String(arg).startsWith("-")) throw new Error(`unsupported gh api flag: ${arg}`);
    if (endpoint) throw new Error("gh api argv has more than one endpoint");
    endpoint = arg;
  }
  if (!endpoint || !API_ENDPOINT.test(endpoint)) {
    throw new Error("gh api endpoint must be a repos/<owner>/<repo>/... path");
  }
}

export function assertGhPrArgs(args) {
  if (!Array.isArray(args) || args[0] !== "pr") throw new Error("expected gh pr argv");
  const sub = args[1];
  if (sub !== "view" && sub !== "comment") throw new Error(`unsupported gh pr subcommand: ${sub}`);
  const repoIndex = args.indexOf("--repo");
  if (repoIndex === -1 || args.some((arg) => arg !== "--repo" && isRepoFlag(arg))) {
    throw new Error("gh pr argv must pass --repo as a separate flag");
  }
  if (!REPO.test(args[repoIndex + 1] ?? "")) throw new Error("gh pr --repo must be owner/repo");
  if (sub === "view") {
    if (!args.includes("--json")) throw new Error("gh pr view must request --json fields");
  } else if (!args.includes("--body-file")) {
    throw new Error("gh pr comment must use --body-file, not --body");
  }
}

export function assertGhArgs(args) {
  if (!Array.isArray(args) || typeof args[0] !== "string") throw new Error("gh argv must be a non-empty string array");
  if (args[0] === "api") assertGhApiArgs(args);
  else if (args[0] === "pr") assertGhPrArgs(args);
  else throw new Error(`unsupported gh subcommand: ${args[0]}`);
}

export function ghApiArgs(endpoint, { paginate = false, jq } = {}) {
  const args = ["api"];
  if (paginate) args.push("--paginate");
  args.push(endpoint);
  if (jq != null) args.push("--jq", jq);
  assertGhApiArgs(args);
  return args;
}

export function ghPrViewHeadArgs(pr, repo) {
  const args = ["pr", "view", String(pr), "--repo", repo, "--json", "headRefOid"];
  assertGhPrArgs(args);
  return args;
}

export function ghPrCommentArgs(pr, repo, bodyFile) {
  const args = ["pr", "comment", String(pr), "--repo", repo, "--body-file", bodyFile];
  assertGhPrArgs(args);
  return args;
}

/** Parse stdout from gh api, joining paginated array chunks the same way prepare already did. */
export function parseGhJson(stdout, { paginate = false } = {}) {
  const text = typeof stdout === "string" ? stdout.trim() : "";
  if (!text) return paginate ? [] : null;
  if (!paginate) return JSON.parse(text);
  const chunks = text.replace(/\]\s*\[/g, ",");
  const data = JSON.parse(chunks.startsWith("[") ? chunks : `[${chunks}]`);
  return (Array.isArray(data) ? data : []).flat();
}

export function runGh(token, args, { env = process.env, exec = execFileSync, resolve = resolveGhBin } = {}) {
  assertGhArgs(args);
  const bin = resolve(env);
  if (typeof bin !== "string" || !isAbsolute(bin)) throw new Error("gh binary must be an absolute path");
  return exec(bin, args, {
    encoding: "utf8",
    env: { ...env, GH_TOKEN: token, GH_PROMPT: "never" },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function runGhJson(token, args, { paginate = false, ...rest } = {}) {
  return parseGhJson(runGh(token, args, rest), { paginate });
}
