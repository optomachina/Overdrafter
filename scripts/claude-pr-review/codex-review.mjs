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
 *
 * Threat model: the review reads untrusted PR content, so a prompt-injected
 * command could try to read the key (for example from /proc of the codex
 * process, which must hold it) and echo it into the review text that gets
 * posted publicly. The step is read-only and has no network egress beyond the
 * model API (sandbox read-only, web search off). codex-review.sh hands the key
 * to this script on a file descriptor, not in its environment, and this script
 * reads it once and deletes OPENAI_API_KEY / OPENAI_API_KEY_FD from its own
 * environment, so the key lives only in the codex child's environment. The
 * compensating control is the output scrub: if any string in the saved seat,
 * or the raw last message, holds the key (plain, reversed, hex, base64 or
 * base64url) or an sk-style token, the whole output is discarded and OUT keeps
 * {} (fail closed), with only a generic log line.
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

/**
 * `codex exec` arguments: read-only sandbox, no web search, ephemeral, prompt on stdin.
 * `project_doc_max_bytes=0` stops codex from loading the PR head's AGENTS.md or
 * AGENTS.override.md as standing instructions; the PR under review must not steer its reviewer.
 */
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
    "-c", "project_doc_max_bytes=0",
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

/**
 * Take the OpenAI key out of env: OPENAI_API_KEY, or else the file descriptor named by
 * OPENAI_API_KEY_FD (how codex-review.sh passes it). Both names are deleted from env, so
 * with env = process.env this Node process keeps no copy in its environment.
 */
export function takeApiKey(env, { readFd = (fd) => readFileSync(fd, "utf8") } = {}) {
  let key = typeof env.OPENAI_API_KEY === "string" ? env.OPENAI_API_KEY : "";
  const fd = env.OPENAI_API_KEY_FD;
  delete env.OPENAI_API_KEY;
  delete env.OPENAI_API_KEY_FD;
  if (!key && /^\d+$/.test(fd ?? "")) {
    try {
      key = readFd(Number(fd));
    } catch {
      key = "";
    }
  }
  return String(key).trim();
}

const SK_TOKEN = /(?:^|[^A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/;

/** Encoded forms of the key worth checking, each long enough not to match by chance. */
export function secretForms(key) {
  const value = String(key ?? "");
  if (value.length < 8) return value ? [value] : [];
  const forms = new Set([value, [...value].reverse().join(""), Buffer.from(value).toString("hex")]);
  // base64 of the key at each of the three alignments it can sit at inside a longer
  // string; the last group depends on what follows, so drop it.
  for (let offset = 0; offset < 3; offset += 1) {
    const b64 = Buffer.from(value.slice(offset)).toString("base64").replace(/=+$/, "");
    const core = b64.slice(0, Math.max(0, b64.length - 4));
    if (core.length >= 8) {
      forms.add(core);
      forms.add(core.replace(/\+/g, "-").replace(/\//g, "_"));
    }
  }
  return [...forms];
}

function* strings(value) {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const item of value) yield* strings(item);
  else if (isRecord(value)) for (const [name, item] of Object.entries(value)) {
    yield name;
    yield* strings(item);
  }
}

/** True when any string in value holds the key in a checked form, or an sk-style token. */
export function leaksSecret(value, key) {
  const forms = secretForms(key);
  for (const text of strings(value)) {
    if (SK_TOKEN.test(text)) return true;
    const lower = text.toLowerCase();
    for (const form of forms) {
      if (text.includes(form)) return true;
      if (/^[0-9a-f]+$/.test(form) && lower.includes(form)) return true;
    }
  }
  return false;
}

const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value)}\n`, { encoding: "utf8", mode: 0o600 });

/**
 * Run the seat. Returns { status, reason }; status is "saved" when OUT
 * holds a seat, otherwise "skipped" with a reason (OUT then holds {}).
 * spawn and readFd are the child-process and key-descriptor seams for tests.
 */
export function runCodexReview({ env = process.env, spawn = spawnSync, readFd } = {}) {
  const out = env.OUT || (env.RUNNER_TEMP ? join(env.RUNNER_TEMP, "review-codex.json") : null);
  if (!out) throw new Error("OUT or RUNNER_TEMP is required");
  writeJson(out, {});
  const skip = (reason) => ({ status: "skipped", reason });
  if (!env.OPENAI_API_KEY && !env.OPENAI_API_KEY_FD) return skip("OPENAI_API_KEY is not set; the Codex seat is dormant");
  // Read the key once and drop it from this process's environment before any child runs.
  const apiKey = takeApiKey(env, { readFd });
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
    // Codex output never reaches the job log: only the scrubbed last message is kept.
    stdio: ["pipe", "ignore", "ignore"],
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
  // Fail closed: a seat that could carry the key into a public comment is never saved.
  if (leaksSecret([text, seat], apiKey)) return skip("codex output was discarded by the secret scrub");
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
