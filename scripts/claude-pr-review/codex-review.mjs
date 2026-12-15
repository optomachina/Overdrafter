#!/usr/bin/env node
/**
 * Cross-family Codex review seat of the hosted PR review (claude-pr-review.yml),
 * run only on a Claude-built PR (prepare.mjs codex_seat). Dormant until the repo
 * secret OPENAI_API_KEY exists: without it this writes {} and exits 0, as the
 * Claude seats skip without CLAUDE_CODE_OAUTH_TOKEN.
 *
 * codex-review.sh installs the pinned @openai/codex (CODEX_BIN) and starts this
 * script, which runs `codex exec` read-only (sandbox read-only, no web search,
 * ephemeral, no user config or rules) in the PR head checkout, with the same review prompt as the Claude seats plus a short note on
 * where the diff is, and the seat schema (seat.schema.json, made strict for the
 * OpenAI structured-output API). The diff comes from the local base/head repo
 * fetched for emit-verdict, so this step needs no GitHub token.
 *
 * The OpenAI key reaches only the codex process (as CODEX_API_KEY, the name
 * `codex exec` reads), never git, and is never printed. Shell commands
 * Codex runs inherit only the core variables (PATH, HOME, ...). Every failure
 * leaves {} in OUT and exits 0; the post step then posts no Codex verdict.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isEntryPoint } from "../lib/entry-point.mjs";

export const CODEX_TIMEOUT_MS = 12 * 60_000;
const HEX40 = /^[0-9a-f]{40}$/;
const SEAT_VERDICTS = Object.freeze(["PASS", "PASS_NOTES", "FAIL", "CHANGES_REQUIRED", "INFRA"]);

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * The seat schema in the strict form the OpenAI structured-output API needs:
 * every object lists all its properties as required, and a property that was
 * optional becomes nullable instead. Pure; the input is not changed.
 */
export function strictSchema(schema) {
  if (Array.isArray(schema)) return schema.map(strictSchema);
  if (!isRecord(schema)) return schema;
  const out = Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, strictSchema(value)]));
  if (isRecord(out.properties)) {
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    for (const [name, property] of Object.entries(out.properties)) {
      if (required.has(name) || !isRecord(property) || property.type === undefined) continue;
      const types = Array.isArray(property.type) ? property.type : [property.type];
      out.properties[name] = { ...property, type: types.includes("null") ? types : [...types, "null"] };
    }
    out.required = Object.keys(out.properties);
    out.additionalProperties = false;
  }
  return out;
}

/** `codex exec` arguments: read-only sandbox, no web search, ephemeral, prompt on stdin. */
export function codexArgs({ headDir, schemaPath, outPath }) {
  if (!headDir || !schemaPath || !outPath) throw new Error("headDir, schemaPath and outPath are required");
  return [
    "exec",
    "--sandbox", "read-only",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "--skip-git-repo-check",
    "--color", "never",
    "-c", 'web_search="disabled"',
    "-c", 'shell_environment_policy.inherit="core"',
    "--cd", headDir,
    "--output-schema", schemaPath,
    "--output-last-message", outPath,
    "-",
  ];
}

/** A minimal child environment: PATH and a private HOME, plus the key only when given. */
export function childEnv(env, { home, apiKey = null }) {
  const out = { PATH: env.PATH ?? "/usr/bin:/bin", HOME: home, CODEX_HOME: join(home, ".codex") };
  if (apiKey) out.CODEX_API_KEY = apiKey;
  return out;
}

/** The shared review prompt plus what differs for this seat (no network, the diff on disk). */
export function codexPrompt(reviewPrompt, { diffPath, baseSha }) {
  return `${String(reviewPrompt ?? "").replace(/\s+$/, "")}

Codex seat: you run in a read-only sandbox with no network, so gh and any other network command fail; the gh and Bash allow-list rules above are for the other seats. The PR diff against base ${baseSha} is at ${diffPath}: read it instead of running gh pr diff. The PR description is not available here. Read files with read-only shell commands (rg, sed, cat, ls, git log). Return only the structured output.
`;
}

/** The seat from Codex's last message, or null unless it is a JSON object with a known verdict and arrays. */
export function seatFromOutput(text) {
  let seat;
  try {
    seat = JSON.parse(String(text ?? ""));
  } catch {
    return null;
  }
  if (!isRecord(seat) || !SEAT_VERDICTS.includes(seat.verdict)) return null;
  if (!Array.isArray(seat.notes) || !Array.isArray(seat.findings)) return null;
  return { verdict: seat.verdict, notes: seat.notes, findings: seat.findings };
}

const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value)}\n`, { encoding: "utf8", mode: 0o600 });

/**
 * Run the seat. Returns { status, reason }; status is "saved" when OUT
 * holds a seat, otherwise "skipped" with a reason (OUT then holds {}).
 * spawn is the child-process seam for tests.
 */
export function runCodexReview({ env = process.env, spawn = spawnSync } = {}) {
  const out = env.OUT || (env.RUNNER_TEMP ? join(env.RUNNER_TEMP, "review-codex.json") : null);
  if (!out) throw new Error("OUT or RUNNER_TEMP is required");
  writeJson(out, {});
  const skip = (reason) => ({ status: "skipped", reason });
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) return skip("OPENAI_API_KEY is not set; the Codex seat is dormant");
  const { SHA: sha, BASE_SHA: baseSha, GIT_CWD: gitCwd, HEAD_DIR: headDir, REVIEW_PROMPT: promptPath, TRUSTED_ROOT: trustedRoot, CODEX_BIN: codexBin } = env;
  if (!HEX40.test(sha ?? "") || !HEX40.test(baseSha ?? "") || !gitCwd || !headDir || !promptPath || !trustedRoot || !codexBin) {
    return skip("SHA, BASE_SHA, GIT_CWD, HEAD_DIR, REVIEW_PROMPT, TRUSTED_ROOT and CODEX_BIN are required");
  }
  const work = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), "codex-review-"));
  const home = join(work, "home");
  mkdirSync(join(home, ".codex"), { recursive: true });
  const quiet = childEnv(env, { home });

  const diff = spawn("git", ["-C", gitCwd, "diff", "--no-color", "--no-ext-diff", `${baseSha}...${sha}`], { encoding: "utf8", env: quiet, maxBuffer: 64 * 1024 * 1024 });
  if (diff.status !== 0 || typeof diff.stdout !== "string") return skip("could not diff the base and head commits");
  const diffPath = join(work, "pr.diff");
  writeFileSync(diffPath, diff.stdout, { mode: 0o600 });

  const schemaText = readFileSync(join(trustedRoot, "scripts/claude-pr-review/seat.schema.json"), "utf8");
  const schemaPath = join(work, "seat.strict.json");
  writeJson(schemaPath, strictSchema(JSON.parse(schemaText)));

  const last = join(work, "last-message.json");
  const prompt = codexPrompt(readFileSync(promptPath, "utf8"), { diffPath, baseSha });
  const run = spawn(codexBin, codexArgs({ headDir, schemaPath, outPath: last }), {
    input: prompt,
    stdio: ["pipe", "inherit", "inherit"],
    env: childEnv(env, { home, apiKey }),
    timeout: CODEX_TIMEOUT_MS,
  });
  if (run.status !== 0) return skip(`codex exec did not finish (status ${run.status ?? "none"}${run.signal ? `, ${run.signal}` : ""})`);
  let text = "";
  try {
    text = readFileSync(last, "utf8");
  } catch {
    return skip("codex exec wrote no last message");
  }
  const seat = seatFromOutput(text);
  if (!seat) return skip("codex output is not a valid seat");
  writeJson(out, seat);
  return { status: "saved", reason: null };
}

if (isEntryPoint(import.meta.url)) {
  let result;
  try {
    result = runCodexReview();
  } catch (error) {
    result = { status: "skipped", reason: `error: ${error.message}` };
  }
  const line = result.status === "saved" ? "Codex seat output saved" : `Codex seat skipped: ${result.reason}`;
  process.stdout.write(`claude-pr-review/codex-review: ${line}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `### Codex review seat\n\n- ${line}\n\n`, { flag: "a" });
}
