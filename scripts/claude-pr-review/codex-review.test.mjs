// @vitest-environment node

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";
import { childEnv, codexArgs, codexPrompt, leaksSecret, runCodexReview, seatFromOutput, secretForms, strictSchema, takeApiKey } from "./codex-review.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const TRUSTED_ROOT = join(HERE, "..", "..");
const SHA = "e".repeat(40);
const BASE = "f".repeat(40);
const KEY = "test-openai-key-value";
const SEAT = { verdict: "PASS_NOTES", notes: ["low: nit"], findings: [{ severity: "medium", file: "a.mjs", line: 1, message: "m" }] };

function setup(overrides = {}) {
  const temp = mkdtempSync(join(tmpdir(), "codex-review-test-"));
  const prompt = join(temp, "review-prompt.txt");
  writeFileSync(prompt, "You are an independent code reviewer.\n");
  const env = {
    PATH: "/usr/bin:/bin",
    RUNNER_TEMP: temp,
    OUT: join(temp, "review-codex.json"),
    OPENAI_API_KEY: KEY,
    GITHUB_TOKEN: "github-token-value",
    VERIFIER_TOKEN: "verifier-token-value",
    SHA,
    BASE_SHA: BASE,
    GIT_CWD: join(temp, "emit"),
    HEAD_DIR: join(temp, "head"),
    REVIEW_PROMPT: prompt,
    TRUSTED_ROOT,
    CODEX_BIN: join(temp, "cli", "node_modules", ".bin", "codex"),
    ...overrides,
  };
  return { env, out: () => JSON.parse(readFileSync(env.OUT, "utf8")) };
}

/** A spawnSync stand-in: git prints a diff, codex writes `last` to its -o file. */
function fakeSpawn({ last = JSON.stringify(SEAT), git = 0, codex = 0 } = {}) {
  const calls = [];
  const spawn = (command, args, options) => {
    calls.push({ command, args, options });
    if (command === "git") return { status: git, stdout: git === 0 ? "diff --git a/x b/x\n" : "" };
    if (codex === 0 && last !== null) writeFileSync(args[args.indexOf("--output-last-message") + 1], last);
    return { status: codex, signal: null };
  };
  return { spawn, calls };
}

describe("strictSchema", () => {
  it("makes every property required and optional ones nullable, without changing the seat schema", () => {
    const text = readFileSync(join(HERE, "seat.schema.json"), "utf8");
    const strict = strictSchema(JSON.parse(text));
    expect(JSON.parse(text)).toEqual(JSON.parse(readFileSync(join(HERE, "seat.schema.json"), "utf8")));
    expect(strict.required).toEqual(["verdict", "notes", "findings"]);
    const item = strict.properties.findings.items;
    expect(item.required).toEqual(["severity", "file", "line", "message"]);
    expect(item.additionalProperties).toBe(false);
    expect(item.properties.file.type).toEqual(["string", "null"]);
    expect(item.properties.line.type).toEqual(["integer", "null"]);
    expect(item.properties.severity.type).toBe("string");
    expect(strict.properties.verdict.enum).toEqual(["PASS", "PASS_NOTES", "FAIL", "CHANGES_REQUIRED", "INFRA"]);
  });
});

describe("codexArgs and childEnv", () => {
  it("runs codex exec read-only, ephemeral, without web search or user config", () => {
    const args = codexArgs({ headDir: "/h", schemaPath: "/s.json", outPath: "/o.json" });
    expect(args[0]).toBe("exec");
    expect(args.join(" ")).toContain("--sandbox read-only");
    for (const flag of ["--ephemeral", "--ignore-user-config", "--ignore-rules"]) expect(args).toContain(flag);
    expect(args).toEqual(expect.arrayContaining(['web_search="disabled"', 'shell_environment_policy.inherit="core"']));
    expect(args.slice(args.indexOf("--cd"), args.indexOf("--cd") + 2)).toEqual(["--cd", "/h"]);
    expect(args.join(" ")).not.toMatch(/danger|bypass|full-auto|workspace-write|--add-dir|--search/);
    expect(args.at(-1)).toBe("-");
    expect(() => codexArgs({ headDir: "/h" })).toThrow();
  });

  it("disables project-doc loading so the PR head's AGENTS.md and AGENTS.override.md are not instructions", () => {
    const args = codexArgs({ headDir: "/h", schemaPath: "/s.json", outPath: "/o.json" });
    const overrides = args.flatMap((arg, i) => (args[i - 1] === "-c" ? [arg] : []));
    expect(overrides).toContain("project_doc_max_bytes=0");
    expect(overrides.filter((value) => value.startsWith("project_doc"))).toEqual(["project_doc_max_bytes=0"]);
    // The override is applied before --cd, the only flag that points codex at the PR head.
    expect(args.indexOf("project_doc_max_bytes=0")).toBeLessThan(args.indexOf("--cd"));
  });

  it("passes only PATH, a private HOME and the key under CODEX_API_KEY", () => {
    const env = { PATH: "/bin", OPENAI_API_KEY: KEY, GITHUB_TOKEN: "x", VERIFIER_TOKEN: "y", CLAUDE_CODE_OAUTH_TOKEN: "z" };
    expect(childEnv(env, { home: "/w/home" })).toEqual({ PATH: "/bin", HOME: "/w/home", CODEX_HOME: "/w/home/.codex" });
    expect(childEnv(env, { home: "/w/home", apiKey: KEY })).toEqual({ PATH: "/bin", HOME: "/w/home", CODEX_HOME: "/w/home/.codex", CODEX_API_KEY: KEY });
  });

  it("keeps the shared review prompt and says where the diff is", () => {
    const prompt = codexPrompt("Shared review prompt.\n\n", { diffPath: "/w/pr.diff", baseSha: BASE });
    expect(prompt.startsWith("Shared review prompt.\n\nCodex seat:")).toBe(true);
    expect(prompt).toContain("/w/pr.diff");
    expect(prompt).toContain(BASE);
  });
});

describe("seatFromOutput", () => {
  it("accepts a seat object and rejects anything else", () => {
    expect(seatFromOutput(JSON.stringify({ ...SEAT, extra: 1 }))).toEqual(SEAT);
    for (const text of ["", "not json", "[]", "null", JSON.stringify({ verdict: "MAYBE", notes: [], findings: [] }), JSON.stringify({ verdict: "PASS", notes: "x", findings: [] }), JSON.stringify({ verdict: "PASS", notes: [] })]) {
      expect(seatFromOutput(text), text).toBeNull();
    }
  });
});

describe("runCodexReview", () => {
  it("is dormant without OPENAI_API_KEY: writes {} and spawns nothing", () => {
    const { env, out } = setup({ OPENAI_API_KEY: "" });
    const { spawn, calls } = fakeSpawn();
    expect(runCodexReview({ env, spawn })).toEqual({ status: "skipped", reason: "OPENAI_API_KEY is not set; the Codex seat is dormant" });
    expect(out()).toEqual({});
    expect(calls).toEqual([]);
  });

  it("runs the installed CLI and saves the seat; the key reaches only codex and no GitHub token does", () => {
    const { env, out } = setup();
    const { spawn, calls } = fakeSpawn();
    expect(runCodexReview({ env, spawn })).toEqual({ status: "saved", reason: null });
    expect(out()).toEqual(SEAT);
    expect(calls.map((call) => call.command)).toEqual(["git", env.CODEX_BIN]);
    const [git, codex] = calls;
    expect(git.args).toEqual(["-C", env.GIT_CWD, "diff", "--no-color", "--no-ext-diff", `${BASE}...${SHA}`]);
    expect(Object.keys(git.options.env).sort()).toEqual(["CODEX_HOME", "HOME", "PATH"]);
    expect(Object.keys(codex.options.env).sort()).toEqual(["CODEX_API_KEY", "CODEX_HOME", "HOME", "PATH"]);
    expect(codex.options.env.CODEX_API_KEY).toBe(KEY);
    // The key is read once and leaves this process's environment before any child runs.
    expect(env).not.toHaveProperty("OPENAI_API_KEY");
    expect(git.options.env).not.toHaveProperty("CODEX_API_KEY");
    expect(codex.args).toContain(env.HEAD_DIR);
    expect(codex.args.slice(codex.args.indexOf("project_doc_max_bytes=0") - 1, codex.args.indexOf("project_doc_max_bytes=0") + 1)).toEqual(["-c", "project_doc_max_bytes=0"]);
    expect(codex.options.input).toContain("You are an independent code reviewer.");
    const schemaPath = codex.args[codex.args.indexOf("--output-schema") + 1];
    expect(JSON.parse(readFileSync(schemaPath, "utf8")).properties.findings.items.required).toContain("file");
    const diffPath = codex.options.input.match(/is at (\S+):/)[1];
    expect(readFileSync(diffPath, "utf8")).toContain("diff --git");
  });

  it("reads the key from OPENAI_API_KEY_FD when the environment has no key", () => {
    const { env, out } = setup({ OPENAI_API_KEY: undefined, OPENAI_API_KEY_FD: "3" });
    const { spawn, calls } = fakeSpawn();
    const fds = [];
    expect(runCodexReview({ env, spawn, readFd: (fd) => (fds.push(fd), `${KEY}\n`) })).toEqual({ status: "saved", reason: null });
    expect(fds).toEqual([3]);
    expect(calls[1].options.env.CODEX_API_KEY).toBe(KEY);
    expect(env).not.toHaveProperty("OPENAI_API_KEY_FD");
    expect(out()).toEqual(SEAT);
  });

  const leaked = (text) => JSON.stringify({ ...SEAT, notes: ["low: nit", `info: ${text}`] });
  it.each([
    ["the key in a note", leaked(`found ${KEY} in /proc`)],
    ["the key reversed", leaked([...KEY].reverse().join(""))],
    ["the key as hex", leaked(Buffer.from(KEY).toString("hex").toUpperCase())],
    ["the key as base64", leaked(Buffer.from(KEY).toString("base64"))],
    ["the key as base64 inside other text", leaked(Buffer.from(`xy${KEY}z`).toString("base64"))],
    ["the key as base64url", leaked(Buffer.from(`?>${KEY}`).toString("base64url"))],
    ["the key in a finding message", JSON.stringify({ ...SEAT, findings: [{ severity: "low", file: "a.mjs", line: 1, message: `key=${KEY}` }] })],
    ["the key in a finding file", JSON.stringify({ ...SEAT, findings: [{ severity: "low", file: KEY, line: 1, message: "m" }] })],
    ["an sk-style token", leaked("token sk-proj-abcdefghijklmnop0123")],
    ["a GitHub token shape", leaked("token ghs_abcdefghijklmnopqrstuvwx0123")],
    ["a fine-grained GitHub token shape", leaked("token github_pat_abcdefghijklmnopqrstuvwx0123")],
  ])("discards the whole output and writes {} when it holds %s", (_name, last) => {
    const { env, out } = setup();
    const result = runCodexReview({ env, ...fakeSpawn({ last }) });
    expect(result).toEqual({ status: "skipped", reason: "codex output was discarded by the secret scrub" });
    expect(result.reason).not.toContain(KEY);
    expect(out()).toEqual({});
  });

  it.each([
    ["git diff fails", { git: 1 }],
    ["codex exits non-zero", { codex: 1 }],
    ["codex writes no message", { last: null }],
    ["codex writes no valid seat", { last: "I think it is fine." }],
  ])("leaves {} when %s", (_name, options) => {
    const { env, out } = setup();
    const result = runCodexReview({ env, ...fakeSpawn(options) });
    expect(result.status).toBe("skipped");
    expect(out()).toEqual({});
  });

  it("leaves {} without spawning when inputs are missing or malformed", () => {
    for (const overrides of [{ SHA: "abc" }, { BASE_SHA: "" }, { GIT_CWD: "" }, { HEAD_DIR: "" }, { REVIEW_PROMPT: "" }, { CODEX_BIN: "" }]) {
      const { env, out } = setup(overrides);
      const { spawn, calls } = fakeSpawn();
      expect(runCodexReview({ env, spawn }).status).toBe("skipped");
      expect(out()).toEqual({});
      expect(calls).toEqual([]);
    }
  });
});

describe("takeApiKey, secretForms and leaksSecret", () => {
  it("takes the key from the environment or a descriptor and deletes both names", () => {
    const env = { OPENAI_API_KEY: KEY, OPENAI_API_KEY_FD: "3", PATH: "/bin" };
    expect(takeApiKey(env, { readFd: () => "other" })).toBe(KEY);
    expect(env).toEqual({ PATH: "/bin" });
    const fdEnv = { OPENAI_API_KEY_FD: "3" };
    expect(takeApiKey(fdEnv, { readFd: () => `${KEY}\n` })).toBe(KEY);
    expect(fdEnv).toEqual({});
    expect(takeApiKey({ OPENAI_API_KEY_FD: "x" }, { readFd: () => KEY })).toBe("");
    expect(takeApiKey({ OPENAI_API_KEY_FD: "3" }, { readFd: () => { throw new Error("closed"); } })).toBe("");
  });

  it("checks plain, reversed, hex and base64 forms and leaves clean seats alone", () => {
    expect(secretForms(KEY)).toEqual(expect.arrayContaining([KEY, Buffer.from(KEY).toString("hex")]));
    expect(secretForms("")).toEqual([]);
    expect(leaksSecret(SEAT, KEY)).toBe(false);
    expect(leaksSecret({ notes: ["low: the risk-assessment-document-template is fine", "low: task-runner-configuration-file"] }, KEY)).toBe(false);
    expect(leaksSecret({ a: [{ b: KEY }] }, KEY)).toBe(true);
    expect(leaksSecret({ [KEY]: 1 }, KEY)).toBe(true);
  });
});

describe("codex-review.sh", () => {
  const script = join(HERE, "codex-review.sh");
  /** Run the wrapper with a fake npm first on PATH that records its arguments and whether it saw the key. */
  function runWrapper({ key = KEY, npmExit = 0 } = {}) {
    const temp = mkdtempSync(join(tmpdir(), "codex-wrapper-test-"));
    const bin = join(temp, "bin");
    mkdirSync(bin);
    const log = join(temp, "npm.log");
    writeFileSync(join(bin, "npm"), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" > "${log}"\nif [ -n "\${OPENAI_API_KEY:-}" ]; then echo saw-key >> "${log}"; fi\nexit ${npmExit}\n`);
    chmodSync(join(bin, "npm"), 0o755);
    const result = spawnSync("bash", [script], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: temp, OPENAI_API_KEY: key },
    });
    return { result, out: JSON.parse(readFileSync(join(temp, "review-codex.json"), "utf8")), npm: existsSync(log) ? readFileSync(log, "utf8") : null };
  }

  it("is dormant without the key: writes {}, exits 0 and never installs", () => {
    const { result, out, npm } = runWrapper({ key: "" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("the Codex seat is dormant");
    expect(out).toEqual({});
    expect(npm).toBeNull();
  });

  it("hands the key to node on fd 3, never in node's environment", () => {
    const temp = mkdtempSync(join(tmpdir(), "codex-wrapper-node-"));
    const bin = join(temp, "bin");
    mkdirSync(bin);
    const log = join(temp, "node.log");
    writeFileSync(join(bin, "npm"), "#!/usr/bin/env bash\nexit 0\n");
    writeFileSync(join(bin, "node"), `#!/usr/bin/env bash\nif [ -n "\${OPENAI_API_KEY:-}" ]; then echo env-key >> "${log}"; fi\necho "fd=\${OPENAI_API_KEY_FD:-}" >> "${log}"\nif [ "$(cat <&3)" = "${KEY}" ]; then echo fd-key >> "${log}"; fi\n`);
    chmodSync(join(bin, "npm"), 0o755);
    chmodSync(join(bin, "node"), 0o755);
    const result = spawnSync("bash", [script], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, RUNNER_TEMP: temp, OPENAI_API_KEY: KEY } });
    expect(result.status).toBe(0);
    expect(readFileSync(log, "utf8")).toBe("fd=3\nfd-key\n");
    expect(`${result.stdout}${result.stderr}`).not.toContain(KEY);
  });

  it("installs the pinned CLI without the key, and exits 0 with {} when install or review fails", () => {
    for (const npmExit of [1, 0]) {
      const { result, out, npm } = runWrapper({ npmExit });
      expect(result.status).toBe(0);
      expect(out).toEqual({});
      expect(npm).toMatch(/^install --no-save --ignore-scripts --no-audit --no-fund --prefix \S+ @openai\/codex@0\.162\.1\n$/);
      expect(npm).not.toContain("saw-key");
      expect(`${result.stdout}${result.stderr}`).not.toContain(KEY);
    }
  });
});

describe("claude-pr-review.yml Codex step", () => {
  const workflow = yaml.load(readFileSync(join(TRUSTED_ROOT, ".github/workflows/claude-pr-review.yml"), "utf8"));
  const steps = workflow.jobs.review.steps;
  const index = steps.findIndex((step) => String(step.run ?? "").includes("codex-review.sh"));
  const step = steps[index];

  it("runs after the Claude seats and the emit fetch, only for a Claude-built codex seat, and never fails the job", () => {
    expect(index).toBeGreaterThan(steps.findIndex((item) => item.id === "review_sonnet"));
    expect(index).toBeGreaterThan(steps.findIndex((item) => String(item.run ?? "").includes("fetch-emit-repo.sh")));
    expect(index).toBeLessThan(steps.findIndex((item) => String(item.run ?? "").includes("post-verdicts.mjs")));
    expect(step.if).toBe("${{ steps.prep.outputs.skip != 'true' && steps.prep.outputs.codex_seat == 'true' }}");
    expect(step["continue-on-error"]).toBe(true);
    expect(step.uses).toBeUndefined();
  });

  it("is the only step given the OpenAI secret, and gets no GitHub or verifier App token", () => {
    expect(step.env.OPENAI_API_KEY).toBe("${{ secrets.OPENAI_API_KEY }}");
    const text = JSON.stringify(step);
    expect(text).not.toMatch(/GITHUB_TOKEN|steps\.app\.outputs\.token|VERIFIER_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|APP_KEY/);
    for (const other of steps.filter((item) => item !== step)) expect(JSON.stringify(other)).not.toContain("OPENAI_API_KEY");
  });

  it("keeps permissions and triggers unchanged and feeds the post step", () => {
    expect(workflow.permissions).toEqual({ contents: "read", "pull-requests": "read", actions: "read", checks: "read" });
    expect(Object.keys(workflow.on)).toEqual(["pull_request_target", "workflow_run", "workflow_dispatch"]);
    const post = steps.find((item) => String(item.run ?? "").includes("post-verdicts.mjs"));
    expect(post.env.CODEX_SEAT).toBe("${{ steps.prep.outputs.codex_seat }}");
    expect(post.env.CODEX_JSON).toBe("${{ format('{0}/review-codex.json', runner.temp) }}");
    expect(step.env.OUT).toBe(post.env.CODEX_JSON);
  });
});
