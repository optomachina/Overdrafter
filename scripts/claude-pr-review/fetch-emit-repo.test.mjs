import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "fetch-emit-repo.sh");
const SCRIPT_TEXT = readFileSync(SCRIPT, "utf8");
const DUMMY = "test-token-not-a-secret";

function sh(args, { cwd, env, input } = {}) {
  return execFileSync("bash", ["-lc", args], {
    cwd,
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });
}

function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function runScript(env, { allowFail = false } = {}) {
  try {
    const stdout = execFileSync("bash", [SCRIPT], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...env },
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    if (!allowFail) throw error;
    return { status: error.status, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
  }
}

describe("fetch-emit-repo.sh source", () => {
  it("never enables xtrace and unsets git/curl credential traces", () => {
    expect(SCRIPT_TEXT).toMatch(/^#!/);
    expect(SCRIPT_TEXT).toMatch(/set \+x/);
    expect(SCRIPT_TEXT).not.toMatch(/(^|\n)\s*set -[^\n]*x/);
    expect(SCRIPT_TEXT).toMatch(/unset[\s\S]*GIT_TRACE_CURL/);
    expect(SCRIPT_TEXT).toMatch(/unset[\s\S]*GIT_CURL_VERBOSE/);
    expect(SCRIPT_TEXT).toMatch(/AUTHORIZATION: basic /);
    expect(SCRIPT_TEXT).toMatch(/x-access-token:/);
    expect(SCRIPT_TEXT).not.toMatch(/AUTHORIZATION:\s*bearer/i);
    expect(SCRIPT_TEXT).not.toMatch(/x-access-token:\$\{GITHUB_TOKEN\}@/);
    expect(SCRIPT_TEXT).not.toMatch(/https:\/\/\$\{GITHUB_TOKEN\}/);
  });
});

describe("fetch-emit-repo.sh arguments", () => {
  it("fails closed when the token is empty, without printing a token value", () => {
    const result = runScript({ GITHUB_TOKEN: "", REPOSITORY: "optomachina/Overdrafter", BASE_SHA: "a".repeat(40), SHA: "b".repeat(40), DEST: join(tmpdir(), "no") }, { allowFail: true });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/GITHUB_TOKEN is required/);
    expect(result.stderr).not.toMatch(/gho_|ghs_|github_pat|AUTHORIZATION|test-token/);
  });

  it("rejects a non-local FETCH_EMIT_ORIGIN and a bad SHA", () => {
    const dest = mkdtempSync(join(tmpdir(), "fetch-emit-bad-"));
    const missing = runScript({
      GITHUB_TOKEN: DUMMY,
      REPOSITORY: "optomachina/Overdrafter",
      BASE_SHA: "not-a-sha",
      SHA: "b".repeat(40),
      DEST: dest,
    }, { allowFail: true });
    expect(missing.stderr).toMatch(/BASE_SHA must be a 40-character lowercase commit SHA/);
    const remote = runScript({
      GITHUB_TOKEN: DUMMY,
      REPOSITORY: "optomachina/Overdrafter",
      BASE_SHA: "a".repeat(40),
      SHA: "b".repeat(40),
      DEST: dest,
      FETCH_EMIT_ORIGIN: "https://example.com/evil.git",
    }, { allowFail: true });
    expect(remote.stderr).toMatch(/FETCH_EMIT_ORIGIN must be a local path/);
  });
});

describe("fetch-emit-repo.sh fetch", () => {
  it("fetches enough history for base...head, keeps the token out of remotes and leftover config", () => {
    const root = mkdtempSync(join(tmpdir(), "fetch-emit-src-"));
    const bare = join(root, "bare.git");
    const work = join(root, "work");
    const dest = join(root, "dest");
    sh(`git init -q "${work}" && git -C "${work}" config user.email t@t && git -C "${work}" config user.name t && echo one > "${work}/f" && git -C "${work}" add f && git -C "${work}" commit -qm base && echo two >> "${work}/f" && git -C "${work}" commit -qam mid && echo three >> "${work}/f" && git -C "${work}" commit -qam head && git clone -q --bare "${work}" "${bare}"`);
    const base = git(work, "rev-parse", "HEAD~2");
    const head = git(work, "rev-parse", "HEAD");
    expect(base).toMatch(/^[0-9a-f]{40}$/);
    expect(head).not.toBe(base);

    const result = runScript({
      GITHUB_TOKEN: DUMMY,
      REPOSITORY: "optomachina/Overdrafter",
      BASE_SHA: base,
      SHA: head,
      DEST: dest,
      FETCH_EMIT_ORIGIN: bare,
    });
    expect(result.status).toBe(0);

    const mergeBase = git(dest, "merge-base", base, head);
    expect(mergeBase).toBe(base);
    git(dest, "cat-file", "-e", `${base}^{commit}`);
    git(dest, "cat-file", "-e", `${head}^{commit}`);
    // emit-verdict uses the three-dot range; it must work after this fetch.
    execFileSync("git", ["-C", dest, "diff", "--raw", "-z", "--end-of-options", `${base}...${head}`, "--"], { stdio: ["ignore", "pipe", "pipe"] });

    const remotes = git(dest, "remote", "-v");
    expect(remotes).toContain(bare);
    expect(remotes).not.toContain(DUMMY);
    expect(remotes).not.toMatch(/x-access-token|AUTHORIZATION|@/);

    const listed = sh("git -C \"$DEST\" config --local --list", { env: { DEST: dest } });
    expect(listed).not.toMatch(/extraheader/);
    expect(listed).not.toContain(DUMMY);
  });
});
